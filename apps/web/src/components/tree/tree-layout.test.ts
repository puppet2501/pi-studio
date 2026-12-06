import type { SessionEntry, SessionTreeNode } from "@pi-studio/shared";
import { describe, expect, it } from "vitest";
import { projectAndLayoutSessionTree } from "./tree-layout.ts";

function makeNode(entry: SessionEntry, children: SessionTreeNode[] = []): SessionTreeNode {
	return { entry, children };
}

const DUMMY_USAGE = {
	input: 10,
	output: 5,
	cacheRead: 0,
	cacheWrite: 10,
	totalTokens: 15,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

describe("projectAndLayoutSessionTree", () => {
	it("folds metadata & linear toolResult entries, centers parent over branches, and marks active path", () => {
		const tree: SessionTreeNode[] = [
			makeNode(
				{
					type: "message",
					id: "sys_0",
					parentId: null,
					timestamp: "2026-12-05T10:00:00Z",
					message: { role: "system", content: "You are Pi.", timestamp: 1 },
				},
				[
					makeNode(
						{
							type: "model_change",
							id: "mc_0",
							parentId: "sys_0",
							timestamp: "2026-12-05T10:00:01Z",
							provider: "pi-demo",
							modelId: "pi-demo-sonnet",
						},
						[
							makeNode(
								{
									type: "message",
									id: "u_1",
									parentId: "mc_0",
									timestamp: "2026-12-05T10:00:02Z",
									message: { role: "user", content: "分析项目结构", timestamp: 2 },
								},
								[
									makeNode(
										{
											type: "message",
											id: "a_1",
											parentId: "u_1",
											timestamp: "2026-12-05T10:00:03Z",
											message: {
												role: "assistant",
												content: [
													{
														type: "toolCall",
														id: "call_ls",
														name: "ls",
														arguments: { path: "." },
													},
												],
												api: "faux",
												provider: "pi-demo",
												model: "pi-demo-sonnet",
												usage: DUMMY_USAGE,
												stopReason: "toolUse",
												timestamp: 3,
											},
										},
										[
											makeNode(
												{
													type: "message",
													id: "tr_1",
													parentId: "a_1",
													timestamp: "2026-12-05T10:00:04Z",
													message: {
														role: "toolResult",
														toolCallId: "call_ls",
														toolName: "ls",
														content: [{ type: "text", text: "apps/\npackages/" }],
														isError: false,
														timestamp: 4,
													},
												},
												[
													// Branch A (abandoned)
													makeNode({
														type: "message",
														id: "u_2a",
														parentId: "tr_1",
														timestamp: "2026-12-05T10:00:05Z",
														message: { role: "user", content: "试试方案 A", timestamp: 5 },
													}),
													// Branch B (active, with branch_summary + compaction + trailing thinking_level_change)
													makeNode(
														{
															type: "branch_summary",
															id: "bs_2b",
															parentId: "tr_1",
															timestamp: "2026-12-05T10:00:06Z",
															fromId: "u_2a",
															summary: "已排除方案 A。",
														},
														[
															makeNode(
																{
																	type: "compaction",
																	id: "cmp_2b",
																	parentId: "bs_2b",
																	timestamp: "2026-12-05T10:00:07Z",
																	summary: "保留核心目录信息。",
																	firstKeptEntryId: "u_1",
																	tokensBefore: 4096,
																},
																[
																	makeNode({
																		type: "thinking_level_change",
																		id: "tl_trailing",
																		parentId: "cmp_2b",
																		timestamp: "2026-12-05T10:00:08Z",
																		thinkingLevel: "high",
																	}),
																],
															),
														],
													),
												],
											),
										],
									),
								],
							),
						],
					),
				],
			),
		];

		// Active leaf is the trailing thinking_level_change metadata node!
		const layout = projectAndLayoutSessionTree(tree, "tl_trailing");

		// Visible nodes should be exactly: u_1, a_1, u_2a, bs_2b, cmp_2b (5 nodes)
		expect(layout.nodes.map((n) => n.id)).toEqual([
			"u_1",
			"a_1",
			"u_2a",
			"bs_2b",
			"cmp_2b",
		]);
		expect(layout.foldedEntriesCount).toBe(4); // sys_0, mc_0, tr_1, tl_trailing

		// a_1 absorbed tr_1 so navigating to a_1 targets tr_1 (after toolResult)
		const nodeA1 = layout.nodes.find((n) => n.id === "a_1");
		expect(nodeA1?.data.navigationEntryId).toBe("tr_1");
		expect(nodeA1?.data.toolCallCount).toBe(1);

		// Deepest active visual node should be cmp_2b even though raw leaf is tl_trailing
		expect(layout.activeVisualLeafId).toBe("cmp_2b");
		const nodeCmp = layout.nodes.find((n) => n.id === "cmp_2b");
		expect(nodeCmp?.data.isCurrentLeaf).toBe(true);
		expect(nodeCmp?.data.tokensBefore).toBe(4096);

		// Branch A node u_2a must be inactive, while Branch B bs_2b is active
		const nodeU2a = layout.nodes.find((n) => n.id === "u_2a");
		const nodeBs2b = layout.nodes.find((n) => n.id === "bs_2b");
		expect(nodeU2a?.data.isOnActiveBranch).toBe(false);
		expect(nodeBs2b?.data.isOnActiveBranch).toBe(true);

		// Layout geometry: Branch A is strictly to the left of Branch B, and parent a_1 is centered between them
		expect(nodeU2a!.position.x).toBeLessThan(nodeBs2b!.position.x);
		const midpointX = Math.round((nodeU2a!.position.x + nodeBs2b!.position.x) / 2);
		expect(nodeA1!.position.x).toBe(midpointX);

		// Edge active flags
		const edgeToA = layout.edges.find((e) => e.source === "a_1" && e.target === "u_2a");
		const edgeToB = layout.edges.find((e) => e.source === "a_1" && e.target === "bs_2b");
		expect(edgeToA?.isActive).toBe(false);
		expect(edgeToB?.isActive).toBe(true);
	});
});
