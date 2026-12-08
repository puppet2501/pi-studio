import type { Api, Model } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { DEFAULT_HARNESS_GC_CONFIG } from "../src/config.ts";
import {
	evaluateCacheClock,
	resolveEffectivePromptCacheTtlMs,
} from "../src/gc/cache-clock.ts";

function createTestModel(overrides: Partial<Model<Api>> = {}): Model<Api> {
	return {
		id: "claude-sonnet-4-20250514",
		name: "Claude Sonnet 4",
		api: "anthropic-messages",
		provider: "anthropic",
		baseUrl: "https://api.anthropic.com",
		reasoning: true,
		input: ["text"],
		cost: {
			input: 3,
			output: 15,
			cacheRead: 0.3,
			cacheWrite: 3.75,
		},
		promptCache: {
			short: 300,
			long: 3600,
		},
		contextWindow: 200_000,
		maxTokens: 16_384,
		...overrides,
	};
}

function assistantEntry(params: {
	id: string;
	parentId: string | null;
	provider?: string;
	model?: string;
	prefillMs: number;
	entryIsoMs?: number;
	input?: number;
	cacheRead?: number;
	cacheWrite?: number;
}): SessionEntry {
	return {
		type: "message",
		id: params.id,
		parentId: params.parentId,
		timestamp: new Date(params.entryIsoMs ?? params.prefillMs).toISOString(),
		message: {
			role: "assistant",
			content: [{ type: "text", text: "ok" }],
			api: "anthropic-messages",
			provider: params.provider ?? "anthropic",
			model: params.model ?? "claude-sonnet-4-20250514",
			usage: {
				input: params.input ?? 100,
				output: 20,
				cacheRead: params.cacheRead ?? 0,
				cacheWrite: params.cacheWrite ?? 500,
				totalTokens: 620,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: params.prefillMs,
		},
	};
}

function cacheWarmEntry(params: {
	id: string;
	parentId: string | null;
	provider?: string;
	model?: string;
	atMs: number;
}): SessionEntry {
	return {
		type: "usage",
		id: params.id,
		parentId: params.parentId,
		timestamp: new Date(params.atMs).toISOString(),
		kind: "cache_warm",
		provider: params.provider ?? "anthropic",
		model: params.model ?? "claude-sonnet-4-20250514",
		usage: {
			input: 0,
			output: 1,
			cacheRead: 500,
			cacheWrite: 0,
			totalTokens: 501,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
	};
}

describe("cache-clock", () => {
	const T0 = Date.parse("2026-06-01T10:00:00.000Z");
	const MIN = 60_000;

	it("returns hot before 5m TTL + safety margin and ttl_piggyback after exceeding it", () => {
		const model = createTestModel();
		const branch: SessionEntry[] = [
			assistantEntry({ id: "a1", parentId: null, prefillMs: T0 }),
		];

		// 4m55s -> still hot
		const hotResult = evaluateCacheClock({
			model,
			branch,
			now: T0 + 4 * MIN + 55_000,
			config: DEFAULT_HARNESS_GC_CONFIG,
		});
		expect(hotResult.state).toBe("hot");
		if (hotResult.state === "hot") {
			expect(hotResult.ttlMs).toBe(5 * MIN);
			expect(hotResult.remainingMs).toBe(5_000);
		}

		// 5m05s -> within 10s safety margin, still hot to prevent premature invalidation
		const marginResult = evaluateCacheClock({
			model,
			branch,
			now: T0 + 5 * MIN + 5_000,
			config: DEFAULT_HARNESS_GC_CONFIG,
		});
		expect(marginResult.state).toBe("hot");

		// 5m11s -> past 5m + 10s safety margin -> ttl_piggyback
		const coldResult = evaluateCacheClock({
			model,
			branch,
			now: T0 + 5 * MIN + 11_000,
			config: DEFAULT_HARNESS_GC_CONFIG,
		});
		expect(coldResult.state).toBe("cold");
		if (coldResult.state === "cold") {
			expect(coldResult.reason).toBe("ttl_piggyback");
			expect(coldResult.ttlMs).toBe(5 * MIN);
		}
	});

	it("respects cache_warm UsageEntry at minute 4: hot at minute 6, ttl_piggyback at minute 9.5", () => {
		const model = createTestModel();
		const branch: SessionEntry[] = [
			assistantEntry({ id: "a1", parentId: null, prefillMs: T0 }),
			cacheWarmEntry({ id: "w1", parentId: "a1", atMs: T0 + 4 * MIN }),
		];

		const at6Min = evaluateCacheClock({
			model,
			branch,
			now: T0 + 6 * MIN,
			config: DEFAULT_HARNESS_GC_CONFIG,
		});
		expect(at6Min.state).toBe("hot");
		if (at6Min.state === "hot") {
			expect(at6Min.lastTouchAt).toBe(T0 + 4 * MIN);
			expect(at6Min.remainingMs).toBe(3 * MIN);
		}

		const at9_5Min = evaluateCacheClock({
			model,
			branch,
			now: T0 + 9.5 * MIN,
			config: DEFAULT_HARNESS_GC_CONFIG,
		});
		expect(at9_5Min.state).toBe("cold");
		if (at9_5Min.state === "cold") {
			expect(at9_5Min.reason).toBe("ttl_piggyback");
			if (at9_5Min.reason === "ttl_piggyback") {
				expect(at9_5Min.idleMs).toBe(5.5 * MIN);
			}
		}
	});

	it("uses inner message.timestamp (prefill time) instead of outer entry.timestamp", () => {
		const model = createTestModel();
		// Prefill happened at T0, stream finished and persisted 90 seconds later
		const branch: SessionEntry[] = [
			assistantEntry({
				id: "a1",
				parentId: null,
				prefillMs: T0,
				entryIsoMs: T0 + 90_000,
			}),
		];

		const result = evaluateCacheClock({
			model,
			branch,
			now: T0 + 5 * MIN + 15_000,
			config: DEFAULT_HARNESS_GC_CONFIG,
		});
		expect(result.state).toBe("cold");
		if (result.state === "cold") {
			expect(result.reason).toBe("ttl_piggyback");
		}
	});

	it("returns cold_cache when model switches or cacheRetention is none", () => {
		const modelA = createTestModel({ id: "claude-sonnet-4-20250514" });
		const modelB = createTestModel({ id: "claude-opus-4-20250514" });
		const branch: SessionEntry[] = [
			assistantEntry({
				id: "a1",
				parentId: null,
				model: modelA.id,
				prefillMs: T0,
			}),
		];

		const switched = evaluateCacheClock({
			model: modelB,
			branch,
			now: T0 + 30_000,
			config: DEFAULT_HARNESS_GC_CONFIG,
		});
		expect(switched).toMatchObject({ state: "cold", reason: "cold_cache" });

		const retentionNone = evaluateCacheClock({
			model: modelA,
			branch,
			now: T0 + 30_000,
			config: DEFAULT_HARNESS_GC_CONFIG,
			cacheRetention: "none",
		});
		expect(retentionNone).toMatchObject({
			state: "cold",
			reason: "cold_cache",
			ttlMs: 0,
		});
	});

	it("falls back to conservative TTL for discounted models lacking promptCache metadata", () => {
		const openAiModel = createTestModel({
			id: "gpt-4.1",
			provider: "openai",
			api: "openai-responses",
			promptCache: undefined,
			cost: {
				input: 2,
				output: 8,
				cacheRead: 0.5,
				cacheWrite: 0,
			},
		});
		expect(resolveEffectivePromptCacheTtlMs(openAiModel, DEFAULT_HARNESS_GC_CONFIG)).toBe(
			30 * MIN,
		);

		const deepSeekModel = createTestModel({
			id: "deepseek-chat",
			provider: "deepseek",
			api: "openai-completions",
			promptCache: undefined,
			cost: {
				input: 0.27,
				output: 1.1,
				cacheRead: 0.07,
				cacheWrite: 0,
			},
		});
		expect(resolveEffectivePromptCacheTtlMs(deepSeekModel, DEFAULT_HARNESS_GC_CONFIG)).toBe(
			10 * MIN,
		);

		const noDiscountModel = createTestModel({
			id: "no-cache-model",
			provider: "custom",
			api: "openai-completions",
			promptCache: undefined,
			cost: {
				input: 1,
				output: 2,
				cacheRead: 1,
				cacheWrite: 0,
			},
		});
		expect(resolveEffectivePromptCacheTtlMs(noDiscountModel, DEFAULT_HARNESS_GC_CONFIG)).toBe(0);
	});
});
