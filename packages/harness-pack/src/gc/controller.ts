import type { CacheRetention } from "@earendil-works/pi-ai";
import type {
	ContextEditEntryDraft,
	CustomEntryDraft,
	ExtensionAPI,
	ExtensionContext,
	SessionBoundaryDraft,
} from "@earendil-works/pi-coding-agent";
import { loadHarnessConfig } from "../config.ts";
import {
	CUSTOM_TYPES,
	type GcAuditData,
	type GcTriggerReason,
	type HarnessConfigInput,
} from "../types.ts";
import {
	analyzeSessionContext,
	applyCandidatesToMessages,
	type GcEditCandidate,
} from "./analyzer.ts";
import { evaluateCacheClock } from "./cache-clock.ts";
import { evaluateGcEconomics } from "./economics.ts";

interface PendingGcBatch {
	trigger: GcTriggerReason;
	idleMs?: number;
	ttlMs?: number;
	candidates: GcEditCandidate[];
	reclaimedTokens: number;
	dirtySuffixTokens: number;
	estimatedNetSavingsUsd: number;
	appliedToContext: boolean;
}

export interface RegisterGcControllerOptions {
	configOverrides?: HarnessConfigInput;
	now: () => number;
	cacheRetention?: CacheRetention;
}

function formatDurationMs(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)}ms`;
	const totalSeconds = Math.round(ms / 1000);
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	if (minutes === 0) return `${seconds}s`;
	return `${minutes}m ${seconds}s`;
}

function buildBoundaryDraftsFromBatch(
	ctx: ExtensionContext,
	batch: PendingGcBatch,
	timestamp: number,
): SessionBoundaryDraft[] {
	const branchIds = new Set(ctx.sessionManager.getBranch().map((entry) => entry.id));
	const validCandidates = batch.candidates.filter((c) => branchIds.has(c.targetId));
	if (validCandidates.length === 0) {
		return [];
	}

	const drafts: SessionBoundaryDraft[] = validCandidates.map(
		(candidate): ContextEditEntryDraft => ({
			type: "context_edit",
			targetId: candidate.targetId,
			replacement: candidate.replacement,
		}),
	);

	const auditData: GcAuditData = {
		trigger: batch.trigger,
		...(batch.idleMs !== undefined ? { idleMs: batch.idleMs } : {}),
		...(batch.ttlMs !== undefined ? { ttlMs: batch.ttlMs } : {}),
		editedEntryIds: validCandidates.map((c) => c.targetId),
		reclaimedTokens: validCandidates.reduce((sum, c) => sum + c.reclaimedTokens, 0),
		dirtySuffixTokens: batch.dirtySuffixTokens,
		estimatedNetSavingsUsd: batch.estimatedNetSavingsUsd,
		timestamp,
	};

	const auditDraft: CustomEntryDraft = {
		type: "custom",
		customType: CUSTOM_TYPES.GC_AUDIT,
		data: auditData,
	};
	drafts.push(auditDraft);

	return drafts;
}

export function registerGcController(
	pi: ExtensionAPI,
	options: RegisterGcControllerOptions,
): void {
	let pendingBatch: PendingGcBatch | null = null;
	let forceManualOnNextTurn = false;

	const getConfig = (cwd: string) => loadHarnessConfig(cwd, options.configOverrides).config;

	// Phase 1: Pre-request in-memory projection pruning on cold cache / manual force
	pi.on("context", (event, ctx) => {
		const { gc } = getConfig(ctx.cwd);
		if (!gc.enabled) {
			return undefined;
		}

		// Re-apply an already-locked pendingBatch if context fires again before turn_end (e.g. retry)
		if (pendingBatch) {
			pendingBatch.appliedToContext = true;
			return {
				messages: applyCandidatesToMessages(event.messages, pendingBatch.candidates),
			};
		}

		const branch = ctx.sessionManager.getBranch();
		const projection = ctx.sessionManager.buildSessionProjection();

		if (forceManualOnNextTurn) {
			forceManualOnNextTurn = false;
			const analysis = analyzeSessionContext({
				projection,
				branch,
				cwd: ctx.cwd,
				config: gc,
			});
			const economics = evaluateGcEconomics({
				trigger: "manual",
				analysis,
				model: ctx.model,
				config: gc,
			});
			if (!economics.shouldExecute) {
				return undefined;
			}
			pendingBatch = {
				trigger: "manual",
				candidates: analysis.candidates,
				reclaimedTokens: economics.reclaimedTokens,
				dirtySuffixTokens: economics.dirtySuffixTokens,
				estimatedNetSavingsUsd: economics.estimatedNetSavingsUsd,
				appliedToContext: true,
			};
			return {
				messages: applyCandidatesToMessages(event.messages, pendingBatch.candidates),
			};
		}

		const clock = evaluateCacheClock({
			model: ctx.model,
			branch,
			now: options.now(),
			config: gc,
			cacheRetention: options.cacheRetention,
		});

		if (clock.state !== "cold") {
			return undefined;
		}

		const analysis = analyzeSessionContext({
			projection,
			branch,
			cwd: ctx.cwd,
			config: gc,
		});
		const economics = evaluateGcEconomics({
			trigger: clock.reason,
			analysis,
			model: ctx.model,
			config: gc,
		});

		if (!economics.shouldExecute) {
			return undefined;
		}

		pendingBatch = {
			trigger: clock.reason,
			idleMs: clock.reason === "ttl_piggyback" ? clock.idleMs : undefined,
			ttlMs: clock.ttlMs,
			candidates: analysis.candidates,
			reclaimedTokens: economics.reclaimedTokens,
			dirtySuffixTokens: economics.dirtySuffixTokens,
			estimatedNetSavingsUsd: economics.estimatedNetSavingsUsd,
			appliedToContext: true,
		};

		return {
			messages: applyCandidatesToMessages(event.messages, pendingBatch.candidates),
		};
	});

	// Phase 2: Commit locked pendingBatch at turn_end, or evaluate hot_break_even
	pi.on("turn_end", (event, ctx) => {
		const { gc } = getConfig(ctx.cwd);
		if (!gc.enabled) {
			pendingBatch = null;
			return undefined;
		}

		if (pendingBatch) {
			const batch = pendingBatch;
			pendingBatch = null;

			// If aborted before any request actually ran, skip persisting the edit
			const msg = event.message;
			const sentPromptTokens =
				msg.role === "assistant"
					? (msg.usage?.input ?? 0) +
						(msg.usage?.cacheRead ?? 0) +
						(msg.usage?.cacheWrite ?? 0)
					: 0;
			if (!batch.appliedToContext || (event.outcome === "aborted" && sentPromptTokens === 0)) {
				return undefined;
			}

			const drafts = buildBoundaryDraftsFromBatch(ctx, batch, options.now());
			if (drafts.length === 0) {
				return undefined;
			}
			return { entries: drafts };
		}

		// No pendingBatch -> this turn ran under a hot cache; check hot break-even for next turn
		if (event.outcome !== "completed") {
			return undefined;
		}

		const branch = ctx.sessionManager.getBranch();
		const projection = ctx.sessionManager.buildSessionProjection();
		const analysis = analyzeSessionContext({
			projection,
			branch,
			cwd: ctx.cwd,
			config: gc,
		});
		const economics = evaluateGcEconomics({
			trigger: "hot_break_even",
			analysis,
			model: ctx.model,
			config: gc,
		});

		if (!economics.shouldExecute) {
			return undefined;
		}

		const hotBatch: PendingGcBatch = {
			trigger: "hot_break_even",
			candidates: analysis.candidates,
			reclaimedTokens: economics.reclaimedTokens,
			dirtySuffixTokens: economics.dirtySuffixTokens,
			estimatedNetSavingsUsd: economics.estimatedNetSavingsUsd,
			appliedToContext: false,
		};

		const drafts = buildBoundaryDraftsFromBatch(ctx, hotBatch, options.now());
		if (drafts.length === 0) {
			return undefined;
		}
		return { entries: drafts };
	});

	// Stop idle cache warming when context redundancy is high so next turn gets free TTL piggyback GC
	pi.on("cache_warming_decision", (_event, ctx) => {
		const { gc } = getConfig(ctx.cwd);
		if (!gc.enabled || !ctx.isIdle()) {
			return undefined;
		}

		const branch = ctx.sessionManager.getBranch();
		const projection = ctx.sessionManager.buildSessionProjection();
		const analysis = analyzeSessionContext({
			projection,
			branch,
			cwd: ctx.cwd,
			config: gc,
		});

		if (
			analysis.reclaimableTokens >= gc.minColdReclaimTokens &&
			analysis.redundancyRatio > gc.stopIdleWarmingRedundancyRatio
		) {
			return { action: "stop" };
		}

		return undefined;
	});

	// Branch/session isolation
	pi.on("session_start", () => {
		pendingBatch = null;
		forceManualOnNextTurn = false;
	});

	pi.on("session_tree", () => {
		pendingBatch = null;
		forceManualOnNextTurn = false;
	});

	pi.on("agent_settled", () => {
		pendingBatch = null;
	});

	// Register /gc command
	pi.registerCommand("gc", {
		description: "Inspect prompt-cache TTL and reclaimable context redundancy (--force to schedule immediate GC on next turn)",
		handler: async (args, ctx) => {
			const { gc } = getConfig(ctx.cwd);
			const branch = ctx.sessionManager.getBranch();
			const projection = ctx.sessionManager.buildSessionProjection();
			const clock = evaluateCacheClock({
				model: ctx.model,
				branch,
				now: options.now(),
				config: gc,
				cacheRetention: options.cacheRetention,
			});
			const analysis = analyzeSessionContext({
				projection,
				branch,
				cwd: ctx.cwd,
				config: gc,
			});

			const trimmed = args.trim();
			if (trimmed.split(/\s+/).includes("--force")) {
				if (analysis.candidates.length === 0) {
					ctx.ui.notify(
						"Context GC: no reclaimable candidates found on current branch.",
						"info",
					);
					return;
				}
				forceManualOnNextTurn = true;
				ctx.ui.notify(
					`Context GC armed (--force): ${analysis.candidates.length} entries (~${analysis.reclaimableTokens} tokens) will be pruned on the next turn.`,
					"info",
				);
				return;
			}

			const cacheStatus =
				clock.state === "hot"
					? `HOT (remaining ${formatDurationMs(clock.remainingMs)} / TTL ${formatDurationMs(clock.ttlMs)})`
					: clock.reason === "ttl_piggyback"
						? `COLD (ttl_piggyback: idle ${formatDurationMs(clock.idleMs)} >= TTL ${formatDurationMs(clock.ttlMs)})`
						: `COLD (cold_cache, TTL ${formatDurationMs(clock.ttlMs)})`;

			const pct = (analysis.redundancyRatio * 100).toFixed(1);
			ctx.ui.notify(
				`Context GC [${gc.enabled ? "enabled" : "disabled"}] | Cache: ${cacheStatus} | Reclaimable: ~${analysis.reclaimableTokens} tokens (${analysis.candidates.length} entries, ${pct}% of ~${analysis.totalContextTokens} tokens). Run "/gc --force" to prune next turn.`,
				"info",
			);
		},
	});
}
