import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	contentText,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxThinking,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ClientCommand, ServerPacket, StudioSnapshot } from "@pi-studio/shared";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createStudioServer, type StudioServerInstance } from "../src/server.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

interface TestWSClient {
	ws: WebSocket;
	packets: ServerPacket[];
	waitForPacket: <T extends ServerPacket["type"]>(
		type: T,
		predicate?: (packet: Extract<ServerPacket, { type: T }>) => boolean,
		timeoutMs?: number,
	) => Promise<Extract<ServerPacket, { type: T }>>;
	sendCommand: (command: ClientCommand) => Promise<void>;
	close: () => Promise<void>;
}

async function connectTestClient(port: number): Promise<TestWSClient> {
	const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
	const packets: ServerPacket[] = [];
	const waiters = new Set<(packet: ServerPacket) => void>();

	ws.on("message", (raw) => {
		const text = typeof raw === "string" ? raw : raw.toString("utf8");
		const parsed = JSON.parse(text) as ServerPacket;
		packets.push(parsed);
		for (const waiter of waiters) {
			waiter(parsed);
		}
	});

	await new Promise<void>((resolveOpen, rejectOpen) => {
		ws.once("open", () => resolveOpen());
		ws.once("error", (err) => rejectOpen(err));
	});

	function waitForPacket<T extends ServerPacket["type"]>(
		type: T,
		predicate?: (packet: Extract<ServerPacket, { type: T }>) => boolean,
		timeoutMs = 10_000,
	): Promise<Extract<ServerPacket, { type: T }>> {
		const existing = packets.find(
			(p): p is Extract<ServerPacket, { type: T }> =>
				p.type === type && (!predicate || predicate(p as Extract<ServerPacket, { type: T }>)),
		);
		if (existing) {
			return Promise.resolve(existing);
		}

		return new Promise((resolvePacket, rejectPacket) => {
			const timer = setTimeout(() => {
				waiters.delete(listener);
				rejectPacket(new Error(`Timed out waiting for packet type="${type}"`));
			}, timeoutMs);

			const listener = (packet: ServerPacket) => {
				if (packet.type !== type) return;
				const typed = packet as Extract<ServerPacket, { type: T }>;
				if (predicate && !predicate(typed)) return;
				clearTimeout(timer);
				waiters.delete(listener);
				resolvePacket(typed);
			};

			waiters.add(listener);
		});
	}

	async function sendCommand(command: ClientCommand): Promise<void> {
		const responsePromise = new Promise<void>((resolveCmd, rejectCmd) => {
			const listener = (packet: ServerPacket) => {
				if (packet.type === "command_ack" && packet.id === command.id) {
					waiters.delete(listener);
					resolveCmd();
				} else if (packet.type === "command_error" && packet.id === command.id) {
					waiters.delete(listener);
					rejectCmd(new Error(packet.error));
				}
			};
			waiters.add(listener);
		});

		ws.send(JSON.stringify(command));
		await responsePromise;
	}

	async function close(): Promise<void> {
		if (ws.readyState === WebSocket.CLOSED) return;
		await new Promise<void>((resolveClose) => {
			ws.once("close", () => resolveClose());
			ws.close();
		});
	}

	return { ws, packets, waitForPacket, sendCommand, close };
}

describe("M1 StudioSessionHost & WebSocket Gateway", () => {
	const tempDirs: string[] = [];
	const activeServers: StudioServerInstance[] = [];

	afterEach(async () => {
		while (activeServers.length > 0) {
			const srv = activeServers.pop();
			if (srv) await srv.close();
		}
		while (tempDirs.length > 0) {
			const dir = tempDirs.pop();
			if (dir) rmSync(dir, { recursive: true, force: true });
		}
	});

	function createTempSessionDir(): string {
		const dir = mkdtempSync(join(tmpdir(), "pi-studio-m1-"));
		tempDirs.push(dir);
		return dir;
	}

	it("serves /api/health, streams thinking + real read tool call, and updates tree/stats", async () => {
		const sessionDir = createTempSessionDir();
		const faux = fauxProvider({
			provider: "test-faux",
			tokensPerSecond: 400,
			models: [
				{ id: "faux-alpha", name: "Faux Alpha", reasoning: true, contextWindow: 128_000 },
				{ id: "faux-beta", name: "Faux Beta", reasoning: true, contextWindow: 64_000 },
			],
		});

		faux.setResponses([
			fauxAssistantMessage(
				[
					fauxThinking("先读取根级 package.json 确认工作区名称。"),
					fauxToolCall("read", { path: "package.json" }, { id: "call_read_root" }),
				],
				{ stopReason: "toolUse" },
			),
			(ctx) => {
				const toolResult = ctx.messages.findLast((m) => m.role === "toolResult");
				const text = toolResult ? contentText(toolResult.content) : "";
				return fauxAssistantMessage([
					fauxThinking("已获取 package.json 内容。"),
					fauxText(`读取完毕：包含 ${text.includes("pi-studio") ? "pi-studio" : "unknown"}`),
				]);
			},
		]);

		const server = await createStudioServer({
			cwd: REPO_ROOT,
			sessionDir,
			port: 0,
			forceDemo: true,
			customFaux: faux,
		});
		activeServers.push(server);

		// 1. Check HTTP /api/health
		const healthRes = await fetch(`http://127.0.0.1:${server.port}/api/health`);
		expect(healthRes.status).toBe(200);
		const healthJson = (await healthRes.json()) as {
			ok: boolean;
			runtimeMode: string;
			cwd: string;
		};
		expect(healthJson.ok).toBe(true);
		expect(healthJson.runtimeMode).toBe("demo");
		expect(healthJson.cwd).toBe(REPO_ROOT);

		// 2. Connect WS and assert initial snapshot
		const client = await connectTestClient(server.port);
		const initSnap = await client.waitForPacket("snapshot");
		expect(initSnap.data.runtimeMode).toBe("demo");
		expect(initSnap.data.availableModels).toHaveLength(2);
		expect(initSnap.data.model?.id).toBe("faux-alpha");

		// 3. Switch model & thinking level before prompting
		await client.sendCommand({
			id: "set_m",
			type: "set_model",
			provider: "test-faux",
			modelId: "faux-beta",
		});
		const modelSnap = await client.waitForPacket(
			"snapshot",
			(p) => p.data.model?.id === "faux-beta",
		);
		expect(modelSnap.data.model?.name).toBe("Faux Beta");

		// 4. Send prompt and wait for agent_settled
		await client.sendCommand({
			id: "p1",
			type: "prompt",
			text: "读取 package.json",
		});

		await client.waitForPacket(
			"session_event",
			(p) => p.event.type === "agent_settled" && p.event.aborted === false,
		);

		// Verify streaming deltas & tool execution events arrived
		const eventTypes = client.packets
			.filter((p): p is Extract<ServerPacket, { type: "session_event" }> => p.type === "session_event")
			.map((p) => p.event.type);

		expect(eventTypes).toContain("turn_start");
		expect(eventTypes).toContain("message_update");
		expect(eventTypes).toContain("tool_execution_start");
		expect(eventTypes).toContain("tool_execution_end");
		expect(eventTypes).toContain("agent_settled");

		// Verify tree_updated and stats_updated were pushed
		const statsUpdated = await client.waitForPacket(
			"stats_updated",
			(p) => p.stats.toolCalls >= 1 && p.stats.assistantMessages >= 2,
		);
		expect(statsUpdated.stats.userMessages).toBe(1);
		expect(statsUpdated.stats.toolCalls).toBe(1);

		const treeUpdated = await client.waitForPacket(
			"tree_updated",
			(p) => p.tree.length > 0 && p.leafId !== null,
		);
		expect(treeUpdated.leafId).toBeTruthy();

		await client.close();
	});

	it("recovers mid-stream state losslessly on browser refresh (snapshot while streaming)", async () => {
		const sessionDir = createTempSessionDir();
		const longReply =
			"这是一段用于验证流式吐字中途刷新浏览器无损恢复能力的完整响应文本，包含多个连续分块以模拟真实网络流式传输过程。".repeat(
				4,
			);

		const faux = fauxProvider({
			provider: "slow-faux",
			tokensPerSecond: 25,
		});
		faux.setResponses([
			fauxAssistantMessage([
				fauxThinking("正在进行流式断点恢复测试推理..."),
				fauxText(longReply),
			]),
			fauxAssistantMessage("Session 2 独立会话响应。"),
		]);

		const server = await createStudioServer({
			cwd: REPO_ROOT,
			sessionDir,
			port: 0,
			forceDemo: true,
			customFaux: faux,
		});
		activeServers.push(server);

		const clientA = await connectTestClient(server.port);
		const snapA = await clientA.waitForPacket("snapshot");
		const session1FilePromise = snapA.data.sessionId;
		expect(session1FilePromise).toBeTruthy();

		await clientA.sendCommand({
			id: "slow_prompt",
			type: "prompt",
			text: "开始流式传输并在中途模拟按 F5 重连",
		});

		// Wait until at least one text_delta has arrived while still streaming
		await clientA.waitForPacket(
			"session_event",
			(p) =>
				p.event.type === "message_update" &&
				p.event.assistantMessageEvent.type === "text_delta",
		);

		// Simulate F5 refresh: open Client B while streaming is actively running!
		const clientB = await connectTestClient(server.port);
		const midStreamSnapPacket = await clientB.waitForPacket("snapshot");
		const midSnap: StudioSnapshot = midStreamSnapPacket.data;

		expect(midSnap.isStreaming).toBe(true);
		expect(midSnap.streamingMessage?.role).toBe("assistant");

		// Wait for run to finish on Client B
		await clientB.waitForPacket(
			"session_event",
			(p) => p.event.type === "agent_settled",
		);

		// Verify final host snapshot has complete assistant text & isStreaming=false
		const finalHostSnap = server.host.getSnapshot();
		expect(finalHostSnap.isStreaming).toBe(false);
		expect(finalHostSnap.streamingMessage).toBeUndefined();
		const lastAssistant = finalHostSnap.messages.findLast((m) => m.role === "assistant");
		expect(lastAssistant?.role).toBe("assistant");
		if (lastAssistant?.role === "assistant") {
			const textBlock = lastAssistant.content.find((b) => b.type === "text");
			expect(textBlock?.type === "text" ? textBlock.text : "").toBe(longReply);
		}

		// Also verify new_session + switch_session rebind cleanly!
		const session1Path = finalHostSnap.sessionFile;
		expect(session1Path).toBeTruthy();

		await clientB.sendCommand({ id: "new_s", type: "new_session" });
		const newSessionSnap = await clientB.waitForPacket(
			"snapshot",
			(p) => p.data.sessionId !== finalHostSnap.sessionId,
		);
		expect(newSessionSnap.data.messages.filter((m) => m.role === "user")).toHaveLength(0);

		if (session1Path) {
			const packetCountBeforeSwitch = clientB.packets.length;
			await clientB.sendCommand({
				id: "switch_back",
				type: "switch_session",
				sessionPath: session1Path,
			});
			const restoredSnap = await clientB.waitForPacket(
				"snapshot",
				(p) =>
					clientB.packets.indexOf(p) >= packetCountBeforeSwitch &&
					p.data.sessionId === finalHostSnap.sessionId,
			);
			expect(restoredSnap.data.messages.some((m) => m.role === "assistant")).toBe(true);
		}

		await clientA.close();
		await clientB.close();
	});
});
