import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { ClientCommand, ServerPacket } from "@pi-studio/shared";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
	analyzeSystemMessages,
	computePrefixCacheAnalytics,
} from "../../web/src/components/inspector/inspector-analytics.ts";
import { createStudioServer, type StudioServerInstance } from "../src/server.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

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

describe("M4 Prefix Cache Trend, SystemMessage Diff & Manual Compaction", () => {
	const tempDirs: string[] = [];
	const servers: StudioServerInstance[] = [];

	afterEach(async () => {
		while (servers.length > 0) await servers.pop()!.close();
		while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
	});

	it("tracks multi-turn Prefix Cache hit growth, SystemMessage tool patch, and manual /compact", async () => {
		const sessionDir = mkdtempSync(join(tmpdir(), "pi-studio-m4-sess-"));
		const agentDir = mkdtempSync(join(tmpdir(), "pi-studio-m4-agent-"));
		tempDirs.push(sessionDir, agentDir);

		const faux = fauxProvider({ provider: "m4-faux", tokensPerSecond: 500 });
		faux.setResponses([
			fauxAssistantMessage("第 1 轮长上下文基线回复：记录核心模块边界与 WebSocket 契约细节。"),
			fauxAssistantMessage("第 2 轮跟进回复：复用首轮前缀缓存，验证增量工具声明补丁。"),
			fauxAssistantMessage("## Goal\n验证手动压缩\n\n## Progress\n### Done\n- [x] 已压缩历史上下文"),
		]);

		const server = await createStudioServer({
			cwd: REPO_ROOT,
			sessionDir,
			agentDir,
			port: 0,
			forceDemo: true,
			customFaux: faux,
		});
		servers.push(server);

		const client = await createClient(server.port);
		const initSnap = await client.waitForNextPacket(0, "snapshot");
		expect(initSnap.data.compactionSettings?.reserveTokens).toBeGreaterThan(0);

		// Turn 1: establishes prefix cache (cacheWrite > 0, cacheRead === 0)
		let cursor = client.packets.length;
		await client.sendCommand({ id: "m4_t1", type: "prompt", text: "梳理项目第一阶段架构设计" });
		await client.waitForNextPacket(
			cursor,
			"session_event",
			(p) => p.event.type === "agent_settled",
		);

		// Mutate active tools before Turn 2 so AgentSession emits an incremental SystemMessage patch!
		server.host.session.setActiveToolsByName(["read"]);

		// Turn 2: hits prefix cache (`cacheRead > 0`) AND records incremental SystemMessage (`toolsRemoved`)
		cursor = client.packets.length;
		await client.sendCommand({ id: "m4_t2", type: "prompt", text: "继续梳理第二阶段缓存设计" });
		await client.waitForNextPacket(
			cursor,
			"session_event",
			(p) => p.event.type === "agent_settled",
		);

		const preCompactSnap = server.host.getSnapshot();
		const cacheAnalytics = computePrefixCacheAnalytics(
			preCompactSnap.messages,
			preCompactSnap.stats,
		);
		expect(cacheAnalytics.turns).toHaveLength(2);
		expect(cacheAnalytics.turns[0].cacheWrite).toBeGreaterThan(0);
		expect(cacheAnalytics.turns[1].cacheRead).toBeGreaterThan(0);
		expect(cacheAnalytics.sessionCacheHitPercent).toBeGreaterThan(0);

		const systemDiff = analyzeSystemMessages(preCompactSnap.messages);
		expect(systemDiff.length).toBeGreaterThanOrEqual(2);
		expect(systemDiff[0].isBaseline).toBe(true);
		expect(systemDiff[1].toolsRemoved.length).toBeGreaterThan(0);

		// Manual /compact on this 2-turn session!
		cursor = client.packets.length;
		await client.sendCommand({
			id: "m4_compact",
			type: "compact",
			customInstructions: "重点保留架构与缓存结论",
		});

		const compactEnd = await client.waitForNextPacket(
			cursor,
			"session_event",
			(p) => p.event.type === "compaction_end",
		);
		expect(
			compactEnd.event.type === "compaction_end" && compactEnd.event.result?.tokensBefore,
		).toBeGreaterThan(0);

		const postCompactSnap = await client.waitForNextPacket(
			cursor,
			"snapshot",
			(p) => p.data.messages.some((m) => m.role === "compactionSummary"),
		);
		expect(postCompactSnap.data.messages.some((m) => m.role === "compactionSummary")).toBe(
			true,
		);

		await client.close();
	});
});
