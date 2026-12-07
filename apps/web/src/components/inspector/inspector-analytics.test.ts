import type { AgentMessage, SessionStats, SessionTreeNode } from "@pi-studio/shared";
import { describe, expect, it } from "vitest";
import {
	analyzeSystemMessages,
	computePrefixCacheAnalytics,
	extractCompactionHistory,
} from "./inspector-analytics.ts";

describe("inspector-analytics", () => {
	it("computes per-turn stacked token breakdown and exact Prefix Cache hit rate", () => {
		const messages: AgentMessage[] = [
			{
				role: "user",
				content: "Turn 1",
				timestamp: 100,
			},
			{
				role: "assistant",
				content: [{ type: "text", text: "Reply 1" }],
				api: "anthropic-messages",
				provider: "anthropic",
				model: "claude-sonnet-4-5",
				stopReason: "stop",
				timestamp: 110,
				usage: {
					input: 200,
					cacheWrite: 1800,
					cacheRead: 0,
					output: 120,
					totalTokens: 2120,
					cost: { input: 0.001, cacheWrite: 0.006, cacheRead: 0, output: 0.002, total: 0.009 },
				},
			},
			{
				role: "user",
				content: "Turn 2",
				timestamp: 200,
			},
			{
				role: "assistant",
				content: [{ type: "text", text: "Reply 2" }],
				api: "anthropic-messages",
				provider: "anthropic",
				model: "claude-sonnet-4-5",
				stopReason: "stop",
				timestamp: 210,
				usage: {
					input: 100,
					cacheWrite: 200,
					cacheRead: 1800,
					output: 150,
					totalTokens: 2250,
					cost: { input: 0.0005, cacheWrite: 0.0008, cacheRead: 0.0005, output: 0.0022, total: 0.004 },
				},
			},
		];

		const stats: SessionStats = {
			sessionFile: undefined,
			sessionId: "s1",
			userMessages: 2,
			assistantMessages: 2,
			toolCalls: 0,
			toolResults: 0,
			totalMessages: 4,
			tokens: {
				input: 300,
				cacheWrite: 2000,
				cacheRead: 1800,
				output: 270,
				total: 4370,
			},
			cost: 0.013,
		};

		const analytics = computePrefixCacheAnalytics(messages, stats);
		expect(analytics.turns).toHaveLength(2);
		expect(analytics.turns[0].cacheHitPercent).toBeCloseTo(0, 1);
		// Turn 2: 1800 / (100 + 200 + 1800) = 1800 / 2100 = 85.714%
		expect(analytics.turns[1].cacheHitPercent).toBeCloseTo(85.71, 1);
		// Overall session: 1800 / (300 + 2000 + 1800) = 1800 / 4100 = 43.902%
		expect(analytics.sessionCacheHitPercent).toBeCloseTo(43.9, 1);
		expect(analytics.totalSessionCost).toBeCloseTo(0.013, 4);
	});

	it("diffs baseline and incremental SystemMessage sections and tool declarations", () => {
		const messages: AgentMessage[] = [
			{
				role: "system",
				content: "You are Pi coding agent.",
				sections: {
					cwd: "<cwd>/repo</cwd>",
					guidelines: "Keep edits minimal.",
				},
				toolsAdded: [
					{ name: "read", description: "Read file", parameters: {} },
					{ name: "bash", description: "Run shell", parameters: {} },
				],
				timestamp: 1000,
			},
			{
				role: "system",
				content: "Extra runtime policy.",
				sections: {
					guidelines: "Keep edits minimal and tested.",
					cwd: null,
					skills: "<skills>vitest</skills>",
				},
				toolsAdded: [{ name: "edit", description: "Edit file", parameters: {} }],
				toolsRemoved: [{ name: "bash" }],
				timestamp: 2000,
			},
		];

		const nodes = analyzeSystemMessages(messages);
		expect(nodes).toHaveLength(2);

		expect(nodes[0].isBaseline).toBe(true);
		expect(nodes[0].activeToolNamesAfter).toEqual(["read", "bash"]);
		expect(nodes[0].sectionChanges.map((s) => `${s.name}:${s.changeType}`)).toEqual([
			"cwd:added",
			"guidelines:added",
		]);

		expect(nodes[1].isBaseline).toBe(false);
		expect(nodes[1].activeToolNamesAfter).toEqual(["read", "edit"]);
		expect(nodes[1].toolsRemoved).toEqual(["bash"]);
		expect(nodes[1].sectionChanges.map((s) => `${s.name}:${s.changeType}`)).toEqual([
			"guidelines:updated",
			"cwd:removed",
			"skills:added",
		]);
	});

	it("extracts compaction reduction metrics from session tree and latest result", () => {
		const tree: SessionTreeNode[] = [
			{
				entry: {
					type: "compaction",
					id: "cmp_1",
					parentId: null,
					timestamp: "2026-12-06T12:00:00Z",
					tokensBefore: 12_000,
					firstKeptEntryId: "u_3",
					summary: "Compacted summary text",
				},
				children: [],
			},
		];

		const records = extractCompactionHistory(tree, "cmp_1", 1_800, {
			tokensBefore: 12_000,
			estimatedTokensAfter: 1_800,
		});
		expect(records).toHaveLength(1);
		expect(records[0].isOnActiveBranch).toBe(true);
		expect(records[0].reductionPercent).toBeCloseTo(85, 1);
	});
});
