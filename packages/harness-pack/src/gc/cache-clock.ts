import {
	type Api,
	type CacheRetention,
	getPromptCacheTtlMs,
	type Model,
} from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { HarnessGcConfig } from "../types.ts";

export interface CacheClockEvaluationInput {
	model: Model<Api> | undefined;
	branch: readonly SessionEntry[];
	now: number;
	config: HarnessGcConfig;
	cacheRetention?: CacheRetention;
}

export type CacheClockState =
	| {
			state: "cold";
			reason: "cold_cache";
			ttlMs: number;
			lastTouchAt?: number;
	  }
	| {
			state: "cold";
			reason: "ttl_piggyback";
			ttlMs: number;
			idleMs: number;
			lastTouchAt: number;
	  }
	| {
			state: "hot";
			ttlMs: number;
			idleMs: number;
			remainingMs: number;
			lastTouchAt: number;
	  };

const LONG_RETENTION_OPENAI_RESPONSES_TTL_MS = 12 * 60 * 60_000;

/**
 * Resolve effective prompt cache TTL in three tiers:
 * 1. Explicit cache off (`cacheRetention === "none"`) -> 0
 * 2. Catalog-declared `model.promptCache` via `getPromptCacheTtlMs` -> explicit ms
 * 3. Discounted cache pricing without `promptCache` (e.g. OpenAI / DeepSeek / Gemini)
 *    -> conservative per-API fallback TTL; otherwise 0 (no cache burden).
 */
export function resolveEffectivePromptCacheTtlMs(
	model: Model<Api> | undefined,
	config: HarnessGcConfig,
	cacheRetentionOverride?: CacheRetention,
): number {
	if (!model) return 0;

	const retention = resolveCacheRetention(config, cacheRetentionOverride);
	if (retention === "none") {
		return 0;
	}

	const catalogTtlMs = getPromptCacheTtlMs(model, { cacheRetention: retention });
	if (catalogTtlMs !== undefined && catalogTtlMs > 0) {
		return catalogTtlMs;
	}

	const hasCacheDiscount = model.cost.cacheRead < model.cost.input;
	const hasCacheWriteCost = model.cost.cacheWrite > 0;
	if (!hasCacheDiscount && !hasCacheWriteCost) {
		return 0;
	}

	const configuredApiTtl = config.fallbackTtlMsByApi[model.api];
	if (
		model.api === "openai-responses" &&
		retention === "long" &&
		configuredApiTtl === undefined
	) {
		return LONG_RETENTION_OPENAI_RESPONSES_TTL_MS;
	}

	return configuredApiTtl ?? config.defaultFallbackTtlMs;
}

function resolveCacheRetention(
	config: HarnessGcConfig,
	override?: CacheRetention,
): CacheRetention | undefined {
	if (override !== undefined) return override;
	if (config.cacheRetention !== undefined) return config.cacheRetention;
	const envValue = process.env.PI_CACHE_RETENTION;
	if (envValue === "none" || envValue === "short" || envValue === "long") {
		return envValue;
	}
	return undefined;
}

interface BranchTouchInfo {
	lastAnyModel?: { provider: string; modelId: string };
	lastMatchingTouchAt?: number;
}

/**
 * Scan the active branch in reverse to find:
 * - The latest real model response (to detect model switching)
 * - The latest cache touch timestamp for the current `(provider, model.id)`,
 *   accounting for both prefill timestamps (`message.timestamp`) and `cache_warm` usage entries.
 */
function inspectBranchCacheTouches(
	branch: readonly SessionEntry[],
	targetProvider: string,
	targetModelId: string,
): BranchTouchInfo {
	let lastAnyModel: { provider: string; modelId: string } | undefined;
	let lastMatchingTouchAt: number | undefined;

	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];

		if (entry.type === "message" && entry.message.role === "assistant") {
			const msg = entry.message;
			const usage = msg.usage;
			const promptTokens =
				(usage?.input ?? 0) + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0);
			if (promptTokens <= 0) {
				continue;
			}

			if (!lastAnyModel) {
				lastAnyModel = { provider: msg.provider, modelId: msg.model };
			}

			if (msg.provider === targetProvider && msg.model === targetModelId) {
				const touchTs = resolveAssistantPrefillTimestamp(msg.timestamp, entry.timestamp);
				if (touchTs !== undefined) {
					lastMatchingTouchAt =
						lastMatchingTouchAt === undefined
							? touchTs
							: Math.max(lastMatchingTouchAt, touchTs);
				}
			}
			continue;
		}

		if (entry.type === "usage" && entry.kind === "cache_warm") {
			if (entry.provider === targetProvider && entry.model === targetModelId) {
				const parsed = Date.parse(entry.timestamp);
				if (Number.isFinite(parsed)) {
					lastMatchingTouchAt =
						lastMatchingTouchAt === undefined
							? parsed
							: Math.max(lastMatchingTouchAt, parsed);
				}
			}
		}
	}

	return { lastAnyModel, lastMatchingTouchAt };
}

function resolveAssistantPrefillTimestamp(
	messageTimestamp: number | undefined,
	entryIsoTimestamp: string,
): number | undefined {
	if (typeof messageTimestamp === "number" && Number.isFinite(messageTimestamp) && messageTimestamp > 0) {
		return messageTimestamp;
	}
	const parsed = Date.parse(entryIsoTimestamp);
	return Number.isFinite(parsed) ? parsed : undefined;
}

export function evaluateCacheClock(input: CacheClockEvaluationInput): CacheClockState {
	const { model, branch, now, config, cacheRetention } = input;
	const ttlMs = resolveEffectivePromptCacheTtlMs(model, config, cacheRetention);

	if (!model || ttlMs <= 0) {
		return {
			state: "cold",
			reason: "cold_cache",
			ttlMs: 0,
		};
	}

	const { lastAnyModel, lastMatchingTouchAt } = inspectBranchCacheTouches(
		branch,
		model.provider,
		model.id,
	);

	if (
		!lastAnyModel ||
		lastAnyModel.provider !== model.provider ||
		lastAnyModel.modelId !== model.id ||
		lastMatchingTouchAt === undefined
	) {
		return {
			state: "cold",
			reason: "cold_cache",
			ttlMs,
			lastTouchAt: lastMatchingTouchAt,
		};
	}

	const idleMs = Math.max(0, now - lastMatchingTouchAt);
	if (idleMs >= ttlMs + config.ttlSafetyMarginMs) {
		return {
			state: "cold",
			reason: "ttl_piggyback",
			ttlMs,
			idleMs,
			lastTouchAt: lastMatchingTouchAt,
		};
	}

	return {
		state: "hot",
		ttlMs,
		idleMs,
		remainingMs: Math.max(0, ttlMs - idleMs),
		lastTouchAt: lastMatchingTouchAt,
	};
}
