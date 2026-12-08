import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import {
	CUSTOM_TYPES,
	type GcAuditData,
	type VerifyStateData,
} from "@pi-studio/harness-pack";
import type { ClientCommand, ServerPacket } from "@pi-studio/shared";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createStudioServer, type StudioServerInstance } from "../src/server.ts";

async function createClient(port: number) {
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
		timeoutMs = 15_000,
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

describe("M5 Harness Pack Runtime Integration (GC Audit + Auto-Verify State Pass-Through)", () => {
	const tempDirs: string[] = [];
	const servers: StudioServerInstance[] = [];

	afterEach(async () => {
		while (servers.length > 0) await servers.pop()!.close();
		while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
	});

	it("emits and forwards harness:verify_state and harness:gc_audit via entry_appended over WebSocket", async () => {
		const workspaceDir = mkdtempSync(join(tmpdir(), "pi-studio-m5-ws-"));
		const sessionDir = mkdtempSync(join(tmpdir(), "pi-studio-m5-sess-"));
		const agentDir = mkdtempSync(join(tmpdir(), "pi-studio-m5-agent-"));
		tempDirs.push(workspaceDir, sessionDir, agentDir);

		mkdirSync(join(workspaceDir, "src"), { recursive: true });
		writeFileSync(
			join(workspaceDir, "package.json"),
			JSON.stringify({ name: "m5-temp", type: "module" }),
			"utf8",
		);
		writeFileSync(
			join(workspaceDir, "tsconfig.json"),
			JSON.stringify({
				compilerOptions: {
					target: "ES2023",
					module: "ESNext",
					moduleResolution: "bundler",
					strict: true,
					noEmit: true,
					skipLibCheck: true,
				},
				include: ["src/**/*.ts"],
			}),
			"utf8",
		);

		let currentTime = Date.parse("2026-06-01T18:00:00.000Z");
		const now = () => currentTime;

		const faux = fauxProvider({
			provider: "m5-faux",
			tokensPerSecond: 10_000,
			models: [
				{
					id: "m5-cached",
					name: "M5 Cached",
					cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
					contextWindow: 200_000,
					maxTokens: 16_384,
				},
			],
		});
		faux.getModel().promptCache = { short: 300, long: 3600 };

		faux.setResponses([
			// Turn 1: write broken TS file -> triggers approval -> Auto-Verify catches TS2322
			() =>
				fauxAssistantMessage(
					[
						fauxToolCall(
							"write",
							{
								path: "src/check.ts",
								content: 'export const val: number = "bad";\n',
							},
							{ id: "m5_write_1" },
						),
					],
					{ stopReason: "toolUse", timestamp: now() },
				),
			() => fauxAssistantMessage("Wrote src/check.ts.", { timestamp: now() }),
			// Turn 2 (Auto-Verify continuation): edit to fix TS2322 -> triggers approval -> Auto-Verify passes
			() =>
				fauxAssistantMessage(
					[
						fauxToolCall(
							"edit",
							{
								path: "src/check.ts",
								edits: [
									{
										oldText: 'export const val: number = "bad";',
										newText: "export const val: number = 123;",
									},
								],
							},
							{ id: "m5_edit_1" },
						),
					],
					{ stopReason: "toolUse", timestamp: now() },
				),
			() => fauxAssistantMessage("Fixed src/check.ts.", { timestamp: now() }),
			// Turn 3 (after 6m idle): Piggyback GC reclaims resolved harness:verify_failure & emits harness:gc_audit
			() => fauxAssistantMessage("All clean now.", { timestamp: now() }),
		]);

		const server = await createStudioServer({
			cwd: workspaceDir,
			sessionDir,
			agentDir,
			port: 0,
			forceDemo: true,
			customFaux: faux,
			harness: {
				now,
				config: {
					gc: { minColdReclaimTokens: 20 },
				},
			},
		});
		servers.push(server);

		const client = await createClient(server.port);
		await client.waitForNextPacket(0, "snapshot");

		// Auto-approve write & edit tool calls from permission-gate
		const approvalListener = server.host.subscribe((packet) => {
			if (packet.type === "approval_requested") {
				server.host.approvalBroker.decide(packet.approval.requestId, { approved: true });
			}
		});

		try {
			// Prompt 1: write broken TS -> Auto-Verify fails -> auto-continues -> edit fixes -> Auto-Verify passes
			let cursor = client.packets.length;
			await client.sendCommand({
				id: "m5_p1",
				type: "prompt",
				text: "Write src/check.ts with val = 123",
			});
			await client.waitForNextPacket(
				cursor,
				"session_event",
				(p) => p.event.type === "agent_settled",
			);

			const verifyPackets = client.packets.filter(
				(p) =>
					p.type === "session_event" &&
					p.event.type === "entry_appended" &&
					p.event.entry.type === "custom" &&
					p.event.entry.customType === CUSTOM_TYPES.VERIFY_STATE,
			);
			expect(verifyPackets).toHaveLength(2);
			const verifyStates = verifyPackets.map((p) => {
				if (
					p.type === "session_event" &&
					p.event.type === "entry_appended" &&
					p.event.entry.type === "custom"
				) {
					return p.event.entry.data as VerifyStateData;
				}
				throw new Error("unexpected packet");
			});
			expect(verifyStates[0].passed).toBe(false);
			expect(verifyStates[1].passed).toBe(true);

			// Advance clock 6m past TTL and send Prompt 2 -> verify harness:gc_audit is broadcast!
			currentTime += 6 * 60_000;
			cursor = client.packets.length;
			await client.sendCommand({
				id: "m5_p2",
				type: "prompt",
				text: "Continue to next step",
			});
			await client.waitForNextPacket(
				cursor,
				"session_event",
				(p) => p.event.type === "agent_settled",
			);

			const gcAuditPacket = client.packets.find(
				(p) =>
					p.type === "session_event" &&
					p.event.type === "entry_appended" &&
					p.event.entry.type === "custom" &&
					p.event.entry.customType === CUSTOM_TYPES.GC_AUDIT,
			);
			expect(gcAuditPacket).toBeDefined();
			if (
				gcAuditPacket?.type === "session_event" &&
				gcAuditPacket.event.type === "entry_appended" &&
				gcAuditPacket.event.entry.type === "custom"
			) {
				const audit = gcAuditPacket.event.entry.data as GcAuditData;
				expect(audit.trigger).toBe("ttl_piggyback");
				expect(audit.editedEntryIds.length).toBeGreaterThanOrEqual(1);
			}
		} finally {
			approvalListener();
			await client.close();
		}
	});
});
