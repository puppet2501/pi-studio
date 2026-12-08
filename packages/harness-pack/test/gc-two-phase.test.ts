import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	contentText,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	type Message,
} from "@earendil-works/pi-ai";
import {
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { createHarnessExtension, CUSTOM_TYPES, type GcAuditData } from "../src/index.ts";

describe("GC two-phase commit (context pre-prune + turn_end persist)", () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		while (tempDirs.length > 0) {
			rmSync(tempDirs.pop()!, { recursive: true, force: true });
		}
	});

	it("prunes stale read in Phase 1 before first cold request, persists in Phase 2, and matches projection on next hot turn", async () => {
		const workspaceDir = mkdtempSync(join(tmpdir(), "harness-gc-ws-"));
		const agentDir = mkdtempSync(join(tmpdir(), "harness-gc-agent-"));
		tempDirs.push(workspaceDir, agentDir);

		// Write a large file (~1200 tokens) so read results exceed minReadTokens (300)
		const bigContent = Array.from(
			{ length: 140 },
			(_, i) => `export const BIG_VALUE_${i} = "line_${i}_with_sufficient_padding_for_token_budget";`,
		).join("\n");
		writeFileSync(join(workspaceDir, "big.ts"), bigContent, "utf8");

		let currentTime = Date.parse("2026-06-01T12:00:00.000Z");
		const now = () => currentTime;

		const faux = fauxProvider({
			provider: "faux-gc",
			tokensPerSecond: 10_000,
			models: [
				{
					id: "faux-cached",
					name: "Faux Cached",
					cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
					contextWindow: 200_000,
					maxTokens: 16_384,
				},
			],
		});
		const model = faux.getModel();
		model.promptCache = { short: 300, long: 3600 };

		const observedPayloads: Message[][] = [];

		faux.setResponses([
			// Turn 1a: read big.ts
			(ctx) => {
				observedPayloads.push(structuredClone(ctx.messages));
				return fauxAssistantMessage(
					[fauxToolCall("read", { path: "big.ts" }, { id: "call_read_1" })],
					{ stopReason: "toolUse", timestamp: now() },
				);
			},
			// Turn 1b: respond
			(ctx) => {
				observedPayloads.push(structuredClone(ctx.messages));
				return fauxAssistantMessage("Read big.ts once.", { timestamp: now() });
			},
			// Turn 2a: read big.ts again (supersedes call_read_1)
			(ctx) => {
				observedPayloads.push(structuredClone(ctx.messages));
				return fauxAssistantMessage(
					[fauxToolCall("read", { path: "big.ts" }, { id: "call_read_2" })],
					{ stopReason: "toolUse", timestamp: now() },
				);
			},
			// Turn 2b: respond
			(ctx) => {
				observedPayloads.push(structuredClone(ctx.messages));
				return fauxAssistantMessage("Read big.ts a second time.", { timestamp: now() });
			},
			// Turn 3 (after 6 minutes idle -> TTL expired!): Phase 1 MUST already prune call_read_1
			(ctx) => {
				observedPayloads.push(structuredClone(ctx.messages));
				return fauxAssistantMessage("Answered on clean cold prefix.", { timestamp: now() });
			},
			// Turn 4 (10 seconds later -> HOT cache): must match Turn 3 pruned prefix + hit cache
			(ctx) => {
				observedPayloads.push(structuredClone(ctx.messages));
				return fauxAssistantMessage("Follow-up on warm prefix.", { timestamp: now() });
			},
		]);

		const modelRuntime = await ModelRuntime.create({
			modelsPath: null,
			refreshOnCreate: false,
		});
		modelRuntime.registerNativeProvider(faux.provider);

		const settingsManager = SettingsManager.inMemory({
			compaction: { enabled: false },
		});
		const harnessExtension = createHarnessExtension({
			now,
			config: {
				verify: { enabled: false },
			},
		});
		const resourceLoader = new DefaultResourceLoader({
			cwd: workspaceDir,
			agentDir,
			settingsManager,
			noExtensions: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			extensionFactories: [harnessExtension],
		});
		await resourceLoader.reload();

		const { session } = await createAgentSession({
			cwd: workspaceDir,
			agentDir,
			modelRuntime,
			model,
			settingsManager,
			resourceLoader,
			sessionManager: SessionManager.inMemory(workspaceDir),
		});

		try {
			await session.bindExtensions({ mode: "rpc" });

			// Turn 1
			await session.prompt("Read big.ts first time");
			currentTime += 15_000;

			// Turn 2 (still hot -> NO GC should run!)
			await session.prompt("Read big.ts second time");

			// Verify no GC ran during hot turns
			const branchAfterT2 = session.sessionManager.getBranch();
			expect(branchAfterT2.some((e) => e.type === "context_edit")).toBe(false);
			expect(
				branchAfterT2.some(
					(e) => e.type === "custom" && e.customType === CUSTOM_TYPES.GC_AUDIT,
				),
			).toBe(false);

			// Advance clock by 6 minutes -> exceeds 5m TTL + 10s safety margin
			currentTime += 6 * 60_000;

			// Turn 3: first request after TTL expiry
			await session.prompt("Now summarize big.ts");

			// Phase 1 assertion: Turn 3 request payload (index 4) MUST already contain the GC stub for call_read_1
			const turn3Payload = observedPayloads[4];
			const read1InTurn3 = turn3Payload.find(
				(m) => m.role === "toolResult" && m.toolCallId === "call_read_1",
			);
			expect(read1InTurn3).toBeDefined();
			expect(read1InTurn3?.role === "toolResult" ? contentText(read1InTurn3.content) : "").toContain(
				"[GC: stale read of big.ts",
			);

			// call_read_2 (most recent read) MUST remain intact
			const read2InTurn3 = turn3Payload.find(
				(m) => m.role === "toolResult" && m.toolCallId === "call_read_2",
			);
			expect(read2InTurn3?.role === "toolResult" ? contentText(read2InTurn3.content) : "").toContain(
				"BIG_VALUE_0",
			);

			// Phase 2 assertion: branch now contains context_edit AND harness:gc_audit
			const branchAfterT3 = session.sessionManager.getBranch();
			const contextEdits = branchAfterT3.filter((e) => e.type === "context_edit");
			const auditEntries = branchAfterT3.filter(
				(e) => e.type === "custom" && e.customType === CUSTOM_TYPES.GC_AUDIT,
			);
			expect(contextEdits).toHaveLength(1);
			expect(auditEntries).toHaveLength(1);
			const auditData = (auditEntries[0] as { data: GcAuditData }).data;
			expect(auditData.trigger).toBe("ttl_piggyback");
			expect(auditData.reclaimedTokens).toBeGreaterThan(500);
			expect(auditData.editedEntryIds).toHaveLength(1);

			// Turn 4: 10 seconds later (HOT cache)
			currentTime += 10_000;
			await session.prompt("One more quick question");

			const turn4Payload = observedPayloads[5];
			const read1InTurn4 = turn4Payload.find(
				(m) => m.role === "toolResult" && m.toolCallId === "call_read_1",
			);
			// Byte-for-byte identical content between Phase 1 (Turn 3) and Phase 2 projection (Turn 4)
			expect(
				read1InTurn4?.role === "toolResult" ? contentText(read1InTurn4.content) : "",
			).toBe(
				read1InTurn3?.role === "toolResult" ? contentText(read1InTurn3.content) : "",
			);

			// No extra GC occurred on Turn 4
			const branchAfterT4 = session.sessionManager.getBranch();
			expect(branchAfterT4.filter((e) => e.type === "context_edit")).toHaveLength(1);

			// Verify Turn 4 hit prefix cache on faux provider
			const lastAssistant = [...branchAfterT4]
				.reverse()
				.find((e) => e.type === "message" && e.message.role === "assistant");
			expect(
				lastAssistant?.type === "message" && lastAssistant.message.role === "assistant"
					? lastAssistant.message.usage.cacheRead
					: 0,
			).toBeGreaterThan(0);
		} finally {
			session.dispose();
		}
	});
});
