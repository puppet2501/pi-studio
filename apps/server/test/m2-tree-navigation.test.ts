import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { ClientCommand, ServerPacket } from "@pi-studio/shared";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { projectAndLayoutSessionTree } from "../../web/src/components/tree/tree-layout.ts";
import { createStudioServer, type StudioServerInstance } from "../src/server.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

async function createWsHelper(port: number) {
	const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
	const packets: ServerPacket[] = [];
	const waiters = new Set<(packet: ServerPacket) => void>();

	ws.on("message", (raw) => {
		const parsed = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8")) as ServerPacket;
		packets.push(parsed);
		for (const w of waiters) w(parsed);
	});

	await new Promise<void>((res, rej) => {
		ws.once("open", () => res());
		ws.once("error", rej);
	});

	function waitForNextPacket<T extends ServerPacket["type"]>(
		fromIndex: number,
		type: T,
		predicate?: (packet: Extract<ServerPacket, { type: T }>) => boolean,
		timeoutMs = 10_000,
	): Promise<Extract<ServerPacket, { type: T }>> {
		for (let i = fromIndex; i < packets.length; i++) {
			const p = packets[i];
			if (p.type === type && (!predicate || predicate(p as Extract<ServerPacket, { type: T }>))) {
				return Promise.resolve(p as Extract<ServerPacket, { type: T }>);
			}
		}
		return new Promise((res, rej) => {
			const timer = setTimeout(() => {
				waiters.delete(fn);
				rej(new Error(`Timeout waiting for ${type}`));
			}, timeoutMs);
			const fn = (p: ServerPacket) => {
				if (p.type !== type) return;
				const typed = p as Extract<ServerPacket, { type: T }>;
				if (predicate && !predicate(typed)) return;
				clearTimeout(timer);
				waiters.delete(fn);
				res(typed);
			};
			waiters.add(fn);
		});
	}

	async function sendCommand(command: ClientCommand): Promise<void> {
		const ackPromise = new Promise<void>((res, rej) => {
			const fn = (p: ServerPacket) => {
				if (p.type === "command_ack" && p.id === command.id) {
					waiters.delete(fn);
					res();
				} else if (p.type === "command_error" && p.id === command.id) {
					waiters.delete(fn);
					rej(new Error(p.error));
				}
			};
			waiters.add(fn);
		});
		ws.send(JSON.stringify(command));
		await ackPromise;
	}

	async function close(): Promise<void> {
		if (ws.readyState === WebSocket.CLOSED) return;
		await new Promise<void>((res) => {
			ws.once("close", () => res());
			ws.close();
		});
	}

	return { packets, waitForNextPacket, sendCommand, close };
}

describe("M2 DAG Session Tree Navigation, Branch Summary & Fork", () => {
	const tempDirs: string[] = [];
	const servers: StudioServerInstance[] = [];

	afterEach(async () => {
		while (servers.length > 0) await servers.pop()!.close();
		while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
	});

	it("supports navigate_tree with summarize, user-node editor_prefill, fork_session, and session restore", async () => {
		const sessionDir = mkdtempSync(join(tmpdir(), "pi-studio-m2-"));
		tempDirs.push(sessionDir);

		const faux = fauxProvider({
			provider: "m2-faux",
			tokensPerSecond: 500,
		});
		faux.setResponses([
			fauxAssistantMessage("Turn 1 起点回复：准备评估状态同步方案。"),
			fauxAssistantMessage("Turn 2A 回复：轮询方案延迟较高且浪费带宽。"),
			fauxAssistantMessage("废弃分支摘要：已排除短轮询方案（高延迟、高开销）。"),
			fauxAssistantMessage("Turn 2B 回复：采用 WebSocket 全双工快照 + 增量流方案。"),
			fauxAssistantMessage("Fork 会话中的新回复：测试 SSE 单向流备选方案。"),
		]);

		const server = await createStudioServer({
			cwd: REPO_ROOT,
			sessionDir,
			port: 0,
			forceDemo: true,
			customFaux: faux,
		});
		servers.push(server);

		const client = await createWsHelper(server.port);
		const initSnap = await client.waitForNextPacket(0, "snapshot");
		const session1Id = initSnap.data.sessionId;

		// 1. Turn 1: create checkpoint
		let cursor = client.packets.length;
		await client.sendCommand({ id: "t1", type: "prompt", text: "建立架构探索起点" });
		await client.waitForNextPacket(
			cursor,
			"session_event",
			(p) => p.event.type === "agent_settled",
		);

		const checkpointLeafId = server.host.getSnapshot().leafId;
		expect(checkpointLeafId).toBeTruthy();

		// 2. Turn 2A: explore Branch A
		cursor = client.packets.length;
		await client.sendCommand({ id: "t2a", type: "prompt", text: "评估短轮询方案" });
		await client.waitForNextPacket(
			cursor,
			"session_event",
			(p) => p.event.type === "agent_settled",
		);

		// 3. Navigate back to Turn 1 checkpoint WITH branch summary (`summarize: true`)
		cursor = client.packets.length;
		await client.sendCommand({
			id: "nav_sum",
			type: "navigate_tree",
			entryId: checkpointLeafId!,
			summarize: true,
		});
		const branchedSnap = await client.waitForNextPacket(cursor, "snapshot");
		expect(branchedSnap.data.messages.some((m) => m.role === "branchSummary")).toBe(true);

		// 4. Turn 2B: continue on Branch B
		cursor = client.packets.length;
		await client.sendCommand({ id: "t2b", type: "prompt", text: "评估 WebSocket 全双工方案" });
		await client.waitForNextPacket(
			cursor,
			"session_event",
			(p) => p.event.type === "agent_settled",
		);

		const dualBranchSnap = server.host.getSnapshot();
		const session1File = dualBranchSnap.sessionFile;
		expect(session1File).toBeTruthy();

		// Verify DAG projection has both branches and highlights Branch B with branch_summary
		const projected = projectAndLayoutSessionTree(
			dualBranchSnap.tree,
			dualBranchSnap.leafId,
		);
		const branchSummaryNode = projected.nodes.find((n) => n.data.kind === "branch_summary");
		expect(branchSummaryNode).toBeDefined();
		expect(branchSummaryNode?.data.isOnActiveBranch).toBe(true);

		const inactiveNodes = projected.nodes.filter((n) => !n.data.isOnActiveBranch);
		expect(inactiveNodes.length).toBeGreaterThanOrEqual(2); // Turn 2A user + assistant

		// 5. Test Fork from checkpointLeafId into an independent JSONL session
		cursor = client.packets.length;
		await client.sendCommand({
			id: "fork_1",
			type: "fork_session",
			entryId: checkpointLeafId!,
		});
		const forkedSnap = await client.waitForNextPacket(
			cursor,
			"snapshot",
			(p) => p.data.sessionId !== session1Id,
		);
		const forkedSessionsList = await client.waitForNextPacket(
			cursor,
			"sessions_list",
			(p) => p.sessions.length >= 2,
		);
		const forkedInfo = forkedSessionsList.sessions.find(
			(s) => s.id === forkedSnap.data.sessionId,
		);
		expect(forkedInfo?.parentSessionPath).toBe(session1File);

		// Send a turn in the forked session
		cursor = client.packets.length;
		await client.sendCommand({ id: "tfork", type: "prompt", text: "测试 SSE 方案" });
		await client.waitForNextPacket(
			cursor,
			"session_event",
			(p) => p.event.type === "agent_settled",
		);

		// 6. Switch back to original Session 1 and verify full dual-branch tree & active leaf are intact!
		cursor = client.packets.length;
		await client.sendCommand({
			id: "restore_s1",
			type: "switch_session",
			sessionPath: session1File!,
		});
		const restoredS1 = await client.waitForNextPacket(
			cursor,
			"snapshot",
			(p) => p.data.sessionId === session1Id,
		);
		expect(restoredS1.data.leafId).toBe(dualBranchSnap.leafId);

		// 7. Navigate to a `user` node without summary -> verify `editor_prefill` packet is returned
		const firstUserNode = projected.nodes.find((n) => n.data.kind === "user");
		expect(firstUserNode).toBeDefined();
		cursor = client.packets.length;
		await client.sendCommand({
			id: "nav_user",
			type: "navigate_tree",
			entryId: firstUserNode!.data.navigationEntryId,
			summarize: false,
		});
		const prefillPacket = await client.waitForNextPacket(cursor, "editor_prefill");
		expect(prefillPacket.text).toBe("建立架构探索起点");

		await client.close();
	});
});
