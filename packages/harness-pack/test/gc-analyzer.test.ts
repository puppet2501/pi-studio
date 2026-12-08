import type { Api, JsonObject, Model } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { DEFAULT_HARNESS_GC_CONFIG } from "../src/config.ts";
import { analyzeSessionContext } from "../src/gc/analyzer.ts";
import { evaluateGcEconomics } from "../src/gc/economics.ts";
import { CUSTOM_TYPES, type VerifyFailureDetails, type VerifyStateData } from "../src/types.ts";

function makeAssistantToolCall(toolCallId: string, name: string, args: JsonObject, ts: number) {
	return {
		role: "assistant" as const,
		content: [
			{
				type: "toolCall" as const,
				id: toolCallId,
				name,
				arguments: args,
			},
		],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4",
		usage: {
			input: 100,
			output: 20,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 120,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "toolUse" as const,
		timestamp: ts,
	};
}

function makeAssistantText(text: string, ts: number) {
	return {
		role: "assistant" as const,
		content: [{ type: "text" as const, text }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4",
		usage: {
			input: 100,
			output: 20,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 120,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop" as const,
		timestamp: ts,
	};
}

describe("gc analyzer and economics", () => {
	it("detects superseded reads, stale command outputs, and resolved verify failures", () => {
		const cwd = process.cwd();
		const sm = SessionManager.inMemory(cwd);
		const bigFileText = Array.from({ length: 120 }, (_, i) => `export const line${i} = "payload_${i}_padding_text";`).join("\n");
		const bigBashError = Array.from({ length: 60 }, (_, i) => `Error stack line ${i}: some verbose compiler diagnostic output`).join("\n");

		// Turn 1: read src/app.ts + failing bash
		sm.appendMessage({ role: "user", content: "Inspect app.ts and run tests", timestamp: 1000 });
		sm.appendMessage(makeAssistantToolCall("tc_read_1", "read", { path: "src/app.ts" }, 1001));
		const read1Id = sm.appendMessage({
			role: "toolResult",
			toolCallId: "tc_read_1",
			toolName: "read",
			content: [{ type: "text", text: bigFileText }],
			isError: false,
			timestamp: 1002,
		});
		sm.appendMessage(makeAssistantToolCall("tc_bash_1", "bash", { command: "pnpm test" }, 1003));
		const bash1Id = sm.appendMessage({
			role: "toolResult",
			toolCallId: "tc_bash_1",
			toolName: "bash",
			content: [{ type: "text", text: bigBashError }],
			isError: true,
			timestamp: 1004,
		});
		sm.appendMessage(makeAssistantText("Found issues", 1005));

		// Injected Auto-Verify failure
		const verifyFailDetails: VerifyFailureDetails = {
			verifyId: "v-1",
			runSequence: 1,
			checkedFiles: ["src/app.ts"],
			failedChecks: [{ name: "tsc", exitCode: 2, errorCount: 1 }],
			timestamp: 1006,
		};
		const verifyFailId = sm.appendCustomMessageEntry(
			CUSTOM_TYPES.VERIFY_FAILURE_MSG,
			"Auto-Verify failed: TS2322 on src/app.ts:1:1",
			true,
			verifyFailDetails,
		);

		// Turn 2: edit src/app.ts + passing bash
		sm.appendMessage(makeAssistantToolCall("tc_edit_1", "edit", { path: "src/app.ts", edits: [] }, 2000));
		sm.appendMessage({
			role: "toolResult",
			toolCallId: "tc_edit_1",
			toolName: "edit",
			content: [{ type: "text", text: "Edited src/app.ts" }],
			isError: false,
			timestamp: 2001,
		});
		sm.appendMessage(makeAssistantToolCall("tc_bash_2", "bash", { command: "pnpm test" }, 2002));
		sm.appendMessage({
			role: "toolResult",
			toolCallId: "tc_bash_2",
			toolName: "bash",
			content: [{ type: "text", text: "All tests passed." }],
			isError: false,
			timestamp: 2003,
		});
		sm.appendMessage(makeAssistantText("Fixed!", 2004));

		// Verification now passed
		sm.appendCustomEntry(CUSTOM_TYPES.VERIFY_STATE, {
			runSequence: 2,
			passed: true,
			checkedFiles: ["src/app.ts"],
			failedChecks: [],
			durationMs: 420,
		} satisfies VerifyStateData);

		// Turn 3: new user prompt
		sm.appendMessage({ role: "user", content: "Next task", timestamp: 3000 });

		const analysis = analyzeSessionContext({
			projection: sm.buildSessionProjection(),
			branch: sm.getBranch(),
			cwd,
			config: DEFAULT_HARNESS_GC_CONFIG,
		});

		const byId = new Map(analysis.candidates.map((c) => [c.targetId, c]));
		expect(byId.get(read1Id)?.kind).toBe("superseded_read");
		expect(byId.get(bash1Id)?.kind).toBe("stale_command");
		expect(byId.get(verifyFailId)?.kind).toBe("resolved_verify_failure");
		expect(byId.get(verifyFailId)?.replacement).toBeNull();
		expect(analysis.reclaimableTokens).toBeGreaterThan(500);
	});

	it("approves cold piggyback unconditionally above threshold, and enforces hot break-even formula", () => {
		const model: Model<Api> = {
			id: "claude-sonnet-4",
			name: "Claude Sonnet 4",
			api: "anthropic-messages",
			provider: "anthropic",
			baseUrl: "https://api.anthropic.com",
			reasoning: false,
			input: ["text"],
			cost: {
				input: 3,
				output: 15,
				cacheRead: 0.3,
				cacheWrite: 3.75,
			},
			contextWindow: 200_000,
			maxTokens: 16_384,
		};

		// Small reclaimable set: approved on cold ttl_piggyback, rejected on hot_break_even
		const smallAnalysis = {
			candidates: [
				{
					targetId: "e1",
					kind: "superseded_read" as const,
					entryIndex: 2,
					replacement: { content: [{ type: "text" as const, text: "[GC]" }] },
					originalTokens: 800,
					replacementTokens: 20,
					reclaimedTokens: 780,
					reason: "stale read",
				},
			],
			totalContextTokens: 20_000,
			reclaimableTokens: 780,
			dirtySuffixTokens: 15_000,
			redundancyRatio: 780 / 20_000,
		};

		expect(
			evaluateGcEconomics({
				trigger: "ttl_piggyback",
				analysis: smallAnalysis,
				model,
				config: DEFAULT_HARNESS_GC_CONFIG,
			}).shouldExecute,
		).toBe(true);

		expect(
			evaluateGcEconomics({
				trigger: "hot_break_even",
				analysis: smallAnalysis,
				model,
				config: DEFAULT_HARNESS_GC_CONFIG,
			}).shouldExecute,
		).toBe(false);

		// Huge reclaimable set near end of prefix (small rewritten dirty suffix): approved on hot_break_even
		const hugeHighRatioAnalysis = {
			candidates: [
				{
					targetId: "e10",
					kind: "superseded_read" as const,
					entryIndex: 10,
					replacement: { content: [{ type: "text" as const, text: "[GC]" }] },
					originalTokens: 20_000,
					replacementTokens: 20,
					reclaimedTokens: 19_980,
					reason: "huge stale read",
				},
			],
			totalContextTokens: 25_000,
			reclaimableTokens: 19_980,
			dirtySuffixTokens: 21_000, // rewrittenTokens = 1020 -> tiny missCost, large 4-turn hitSavings
			redundancyRatio: 19_980 / 25_000,
		};

		const hotDecision = evaluateGcEconomics({
			trigger: "hot_break_even",
			analysis: hugeHighRatioAnalysis,
			model,
			config: DEFAULT_HARNESS_GC_CONFIG,
		});
		expect(hotDecision.shouldExecute).toBe(true);
		expect(hotDecision.estimatedNetSavingsUsd).toBeGreaterThan(0);
	});
});
