import { type Api, calculateCost, type Model, type Usage } from "@earendil-works/pi-ai";
import type { GcTriggerReason, HarnessGcConfig } from "../types.ts";
import type { GcAnalysisResult } from "./analyzer.ts";

export interface GcEconomicsInput {
	trigger: GcTriggerReason;
	analysis: GcAnalysisResult;
	model: Model<Api> | undefined;
	config: HarnessGcConfig;
}

export interface GcEconomicsDecision {
	shouldExecute: boolean;
	reason: string;
	reclaimedTokens: number;
	dirtySuffixTokens: number;
	missCostUsd: number;
	hitSavingsUsd: number;
	estimatedNetSavingsUsd: number;
}

function makeUsage(partial: {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
}): Usage {
	const input = partial.input ?? 0;
	const output = partial.output ?? 0;
	const cacheRead = partial.cacheRead ?? 0;
	const cacheWrite = partial.cacheWrite ?? 0;
	return {
		input,
		output,
		cacheRead,
		cacheWrite,
		totalTokens: input + output + cacheRead + cacheWrite,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

function hasPricingMetadata(model: Model<Api> | undefined): model is Model<Api> {
	if (!model) return false;
	return (
		model.cost.input > 0 ||
		model.cost.cacheRead > 0 ||
		model.cost.cacheWrite > 0
	);
}

export function evaluateGcEconomics(input: GcEconomicsInput): GcEconomicsDecision {
	const { trigger, analysis, model, config } = input;
	const { candidates, reclaimableTokens, dirtySuffixTokens } = analysis;

	if (candidates.length === 0 || reclaimableTokens <= 0) {
		return {
			shouldExecute: false,
			reason: "No reclaimable GC candidates",
			reclaimedTokens: 0,
			dirtySuffixTokens: 0,
			missCostUsd: 0,
			hitSavingsUsd: 0,
			estimatedNetSavingsUsd: 0,
		};
	}

	// Cold cache piggyback, cold cache, or manual force: zero extra cache invalidation penalty
	if (trigger === "ttl_piggyback" || trigger === "cold_cache" || trigger === "manual") {
		const minThreshold = trigger === "manual" ? 1 : config.minColdReclaimTokens;
		const shouldExecute = reclaimableTokens >= minThreshold;

		let hitSavingsUsd = 0;
		if (hasPricingMetadata(model)) {
			// On a cold rebuild, avoiding sending reclaimed tokens saves at least 1 write/input + (H - 1) cache reads
			const writeRateCost =
				model.cost.cacheWrite > 0
					? calculateCost(model, makeUsage({ cacheWrite: reclaimableTokens })).cacheWrite
					: calculateCost(model, makeUsage({ input: reclaimableTokens })).input;
			const readRateCost =
				model.cost.cacheRead > 0
					? calculateCost(model, makeUsage({ cacheRead: reclaimableTokens })).cacheRead
					: calculateCost(model, makeUsage({ input: reclaimableTokens })).input;
			const futureReads = Math.max(0, config.hotHorizonTurns - 1);
			hitSavingsUsd = writeRateCost + futureReads * readRateCost;
		}

		return {
			shouldExecute,
			reason: shouldExecute
				? `Approved (${trigger}): ${reclaimableTokens} tokens reclaimable with 0 cache-miss penalty`
				: `Skipped (${trigger}): ${reclaimableTokens} < minColdReclaimTokens (${minThreshold})`,
			reclaimedTokens: reclaimableTokens,
			dirtySuffixTokens,
			missCostUsd: 0,
			hitSavingsUsd,
			estimatedNetSavingsUsd: hitSavingsUsd,
		};
	}

	// Hot cache break-even model
	if (reclaimableTokens < config.minHotReclaimTokens) {
		return {
			shouldExecute: false,
			reason: `Skipped (hot_break_even): ${reclaimableTokens} < minHotReclaimTokens (${config.minHotReclaimTokens})`,
			reclaimedTokens: reclaimableTokens,
			dirtySuffixTokens,
			missCostUsd: 0,
			hitSavingsUsd: 0,
			estimatedNetSavingsUsd: 0,
		};
	}

	if (!hasPricingMetadata(model)) {
		const ratio = dirtySuffixTokens > 0 ? reclaimableTokens / dirtySuffixTokens : 0;
		const shouldExecute = ratio >= config.hotFallbackRatio;
		return {
			shouldExecute,
			reason: shouldExecute
				? `Approved (hot_break_even fallback): ratio ${(ratio * 100).toFixed(1)}% >= ${(config.hotFallbackRatio * 100).toFixed(0)}%`
				: `Skipped (hot_break_even fallback): ratio ${(ratio * 100).toFixed(1)}% < ${(config.hotFallbackRatio * 100).toFixed(0)}%`,
			reclaimedTokens: reclaimableTokens,
			dirtySuffixTokens,
			missCostUsd: 0,
			hitSavingsUsd: 0,
			estimatedNetSavingsUsd: 0,
		};
	}

	const rewrittenTokens = Math.max(0, dirtySuffixTokens - reclaimableTokens);
	const writeCost =
		model.cost.cacheWrite > 0
			? calculateCost(model, makeUsage({ cacheWrite: rewrittenTokens })).cacheWrite
			: calculateCost(model, makeUsage({ input: rewrittenTokens })).input;
	const readCostForRewritten = calculateCost(
		model,
		makeUsage({ cacheRead: rewrittenTokens }),
	).cacheRead;
	const missCostUsd = Math.max(0, writeCost - readCostForRewritten);

	const perTurnReadSavings = calculateCost(
		model,
		makeUsage({ cacheRead: reclaimableTokens }),
	).cacheRead;
	const hitSavingsUsd = config.hotHorizonTurns * perTurnReadSavings;
	const estimatedNetSavingsUsd = hitSavingsUsd - missCostUsd;

	const shouldExecute =
		hitSavingsUsd > config.hotBreakEvenSafetyMultiplier * missCostUsd;

	return {
		shouldExecute,
		reason: shouldExecute
			? `Approved (hot_break_even): hitSavings $${hitSavingsUsd.toFixed(5)} > ${config.hotBreakEvenSafetyMultiplier}x missCost $${missCostUsd.toFixed(5)}`
			: `Skipped (hot_break_even): hitSavings $${hitSavingsUsd.toFixed(5)} <= ${config.hotBreakEvenSafetyMultiplier}x missCost $${missCostUsd.toFixed(5)}`,
		reclaimedTokens: reclaimableTokens,
		dirtySuffixTokens,
		missCostUsd,
		hitSavingsUsd,
		estimatedNetSavingsUsd,
	};
}
