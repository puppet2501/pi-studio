import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	contentText,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxThinking,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ClientCommand, ServerPacket } from "@pi-studio/shared";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createStudioServer, type StudioServerInstance } from "../src/server.ts";

async function connectWsClient(port: number) {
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
				rej(new Error(`Timeout waiting for packet ${type}`));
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
		const ack = new Promise<void>((res, rej) => {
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
		await ack;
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

describe("M3 Human-in-the-Loop Permission Gate & Dual Queue Scheduling", () => {
	const tempDirs: string[] = [];
	const servers: StudioServerInstance[] = [];

	afterEach(async () => {
		while (servers.length > 0) await servers.pop()!.close();
		while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
	});

	it("intercepts edit with Unified Diff, passes rejection feedback to model, and writes revised edit after approval", async () => {
		const workspaceDir = mkdtempSync(join(tmpdir(), "pi-studio-m3-ws-"));
		const sessionDir = mkdtempSync(join(tmpdir(), "pi-studio-m3-sess-"));
		tempDirs.push(workspaceDir, sessionDir);

		const targetFile = join(workspaceDir, "config.ts");
		writeFileSync(targetFile, "export const SERVER_PORT = 3000;\n", "utf8");

		const faux = fauxProvider({ provider: "m3-diff-faux", tokensPerSecond: 400 });
		let capturedRejectionText = "";

		faux.setResponses([
			// Turn 1: Model attempts to change port to 8080
			fauxAssistantMessage(
				[
					fauxThinking("先将端口修改为 8080。"),
					fauxToolCall("edit", {
						path: "config.ts",
						edits: [
							{
								oldText: "export const SERVER_PORT = 3000;",
								newText: "export const SERVER_PORT = 8080;",
							},
						],
					}),
				],
				{ stopReason: "toolUse" },
			),
			// Turn 2: Model inspects user's rejection feedback and proposes 4173 instead
			(ctx) => {
				const lastToolResult = ctx.messages.findLast((m) => m.role === "toolResult");
				capturedRejectionText = lastToolResult ? contentText(lastToolResult.content) : "";
				return fauxAssistantMessage(
					[
						fauxThinking("收到用户打回意见，改为 4173 重新发起编辑。"),
						fauxToolCall("edit", {
							path: "config.ts",
							edits: [
								{
									oldText: "export const SERVER_PORT = 3000;",
									newText: "export const SERVER_PORT = 4173;",
								},
							],
						}),
					],
					{ stopReason: "toolUse" },
				);
			},
			// Turn 3: Final confirmation after edit succeeds
			fauxAssistantMessage("已按审批意见将 SERVER_PORT 更新为 4173。"),
		]);

		const server = await createStudioServer({
			cwd: workspaceDir,
			sessionDir,
			port: 0,
			forceDemo: true,
			customFaux: faux,
		});
		servers.push(server);

		const client = await connectWsClient(server.port);
		await client.waitForNextPacket(0, "snapshot");

		let cursor = client.packets.length;
		await client.sendCommand({
			id: "edit_prompt",
			type: "prompt",
			text: "修改 config.ts 中的服务端口",
		});

		// 1. Wait for 1st approval_requested (8080)
		const req1 = await client.waitForNextPacket(cursor, "approval_requested");
		expect(req1.approval.toolName).toBe("edit");
		expect(req1.approval.previewKind).toBe("diff");
		expect(req1.approval.preview).toContain("-export const SERVER_PORT = 3000;");
		expect(req1.approval.preview).toContain("+export const SERVER_PORT = 8080;");

		// File on disk must remain untouched while awaiting human approval
		expect(readFileSync(targetFile, "utf8")).toBe("export const SERVER_PORT = 3000;\n");
		// Snapshot must also include pendingApprovals for lossless F5 recovery
		expect(server.host.getSnapshot().pendingApprovals).toHaveLength(1);

		// 2. Reject with feedback (terminate: false so model adjusts & retries!)
		cursor = client.packets.length;
		await client.sendCommand({
			id: "reject_with_feedback",
			type: "approval_decide",
			requestId: req1.approval.requestId,
			approved: false,
			terminate: false,
			feedback: "请改为 4173 端口，不要使用 8080",
		});

		await client.waitForNextPacket(
			cursor,
			"approval_resolved",
			(p) => p.requestId === req1.approval.requestId,
		);
		expect(readFileSync(targetFile, "utf8")).toBe("export const SERVER_PORT = 3000;\n");

		// 3. Wait for 2nd approval_requested (4173) after model received rejection reason
		const req2 = await client.waitForNextPacket(cursor, "approval_requested");
		expect(capturedRejectionText).toContain("User rejected: 请改为 4173 端口，不要使用 8080");
		expect(req2.approval.preview).toContain("+export const SERVER_PORT = 4173;");

		// 4. Approve 2nd edit and wait for agent_settled
		cursor = client.packets.length;
		await client.sendCommand({
			id: "approve_second",
			type: "approval_decide",
			requestId: req2.approval.requestId,
			approved: true,
		});

		await client.waitForNextPacket(
			cursor,
			"session_event",
			(p) => p.event.type === "agent_settled" && p.event.aborted === false,
		);

		expect(readFileSync(targetFile, "utf8")).toBe("export const SERVER_PORT = 4173;\n");
		await client.close();
	});

	it("blocks dangerous bash command and stops run immediately when rejected with terminate: true", async () => {
		const workspaceDir = mkdtempSync(join(tmpdir(), "pi-studio-m3-bash-"));
		const sessionDir = mkdtempSync(join(tmpdir(), "pi-studio-m3-bsess-"));
		const agentDir = mkdtempSync(join(tmpdir(), "pi-studio-m3-agent-"));
		tempDirs.push(workspaceDir, sessionDir, agentDir);

		const victimFile = join(workspaceDir, "keep-me.txt");
		writeFileSync(victimFile, "safe", "utf8");

		const faux = fauxProvider({ provider: "m3-bash-faux", tokensPerSecond: 400 });
		faux.setResponses([
			fauxAssistantMessage(
				[fauxToolCall("bash", { command: "rm -rf keep-me.txt" })],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("如果 terminate 生效，不应触发第二次模型调用。"),
		]);

		const server = await createStudioServer({
			cwd: workspaceDir,
			sessionDir,
			agentDir,
			port: 0,
			forceDemo: true,
			customFaux: faux,
		});
		servers.push(server);

		const client = await connectWsClient(server.port);
		await client.waitForNextPacket(0, "snapshot");

		let cursor = client.packets.length;
		await client.sendCommand({ id: "danger_p", type: "prompt", text: "清理临时文件" });

		const bashApproval = await client.waitForNextPacket(cursor, "approval_requested");
		expect(bashApproval.approval.toolName).toBe("bash");
		expect(bashApproval.approval.previewKind).toBe("command");

		cursor = client.packets.length;
		await client.sendCommand({
			id: "reject_stop",
			type: "approval_decide",
			requestId: bashApproval.approval.requestId,
			approved: false,
			terminate: true,
			feedback: "严禁执行删除命令",
		});

		await client.waitForNextPacket(
			cursor,
			"session_event",
			(p) => p.event.type === "agent_settled",
		);

		// File was never deleted and model was NOT called a second time
		expect(readFileSync(victimFile, "utf8")).toBe("safe");
		expect(faux.state.callCount).toBe(1);
		await client.close();
	});

	it("schedules Steer (mid-run injection) and Follow-up (post-run continuation) queues during streaming", async () => {
		const workspaceDir = mkdtempSync(join(tmpdir(), "pi-studio-m3-q-"));
		const sessionDir = mkdtempSync(join(tmpdir(), "pi-studio-m3-qsess-"));
		tempDirs.push(workspaceDir, sessionDir);
		writeFileSync(join(workspaceDir, "note.txt"), "hello queue", "utf8");

		const faux = fauxProvider({ provider: "m3-queue-faux", tokensPerSecond: 30 });
		const seenLatestUsers: string[] = [];

		faux.setResponses([
			// Turn 1: slow streaming + read tool call so we have plenty of time to queue Steer + Follow-up
			fauxAssistantMessage(
				[
					fauxThinking("正在执行第一阶段耗时分析任务，准备读取 note.txt 文件内容以确保上下文完整..."),
					fauxToolCall("read", { path: "note.txt" }),
				],
				{ stopReason: "toolUse" },
			),
			// Turn 2: triggered after read tool AND injected Steer message!
			(ctx) => {
				const lastUser = ctx.messages.findLast((m) => m.role === "user");
				seenLatestUsers.push(lastUser ? contentText(lastUser.content) : "");
				return fauxAssistantMessage("已采纳 Steer 即时纠偏指令，输出精简结论。");
			},
			// Turn 3: triggered after Turn 2 stops, draining the Follow-up queue!
			(ctx) => {
				const lastUser = ctx.messages.findLast((m) => m.role === "user");
				seenLatestUsers.push(lastUser ? contentText(lastUser.content) : "");
				return fauxAssistantMessage("已完成 Follow-up 空闲追加任务。");
			},
		]);

		const server = await createStudioServer({
			cwd: workspaceDir,
			sessionDir,
			port: 0,
			forceDemo: true,
			customFaux: faux,
		});
		servers.push(server);

		const client = await connectWsClient(server.port);
		await client.waitForNextPacket(0, "snapshot");

		const startCursor = client.packets.length;
		await client.sendCommand({ id: "q_start", type: "prompt", text: "开始分析 note.txt" });

		// Wait until Turn 1 starts streaming
		await client.waitForNextPacket(
			startCursor,
			"session_event",
			(p) => p.event.type === "message_update",
		);

		// Queue both Steer and Follow-up while streaming!
		const queueCursor = client.packets.length;
		await client.sendCommand({
			id: "q_steer",
			type: "steer",
			text: "Steer: 请只用一句话总结",
		});
		await client.sendCommand({
			id: "q_followup",
			type: "follow_up",
			text: "FollowUp: 再补充下一步建议",
		});

		// Verify queue_update event reflects both queued items
		const bothQueued = await client.waitForNextPacket(
			queueCursor,
			"session_event",
			(p) =>
				p.event.type === "queue_update" &&
				p.event.steering.length === 1 &&
				p.event.followUp.length === 1,
		);
		expect(bothQueued.event.type === "queue_update" && bothQueued.event.steering[0]).toBe(
			"Steer: 请只用一句话总结",
		);

		// Wait until full run (including Steer turn + Follow-up turn) settles
		await client.waitForNextPacket(
			queueCursor,
			"session_event",
			(p) => p.event.type === "agent_settled",
		);

		// Turn 2 saw Steer first; Turn 3 saw Follow-up!
		expect(seenLatestUsers).toEqual([
			"Steer: 请只用一句话总结",
			"FollowUp: 再补充下一步建议",
		]);
		expect(server.host.getSnapshot().queues).toEqual({
			steering: [],
			followUp: [],
		});

		await client.close();
	});
});
