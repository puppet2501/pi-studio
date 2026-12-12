import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import {
	createHarnessExtension,
	CUSTOM_TYPES,
	type GcAuditData,
	type VerifyStateData,
} from "../src/index.ts";

function setupTempTsProject(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	mkdirSync(join(dir, "src"), { recursive: true });
	writeFileSync(
		join(dir, "package.json"),
		JSON.stringify({ name: "temp-ts-proj", type: "module" }),
		"utf8",
	);
	writeFileSync(
		join(dir, "tsconfig.json"),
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
	return dir;
}

describe("Auto-Verify Gate + Context GC integration (faux provider)", () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		while (tempDirs.length > 0) {
			rmSync(tempDirs.pop()!, { recursive: true, force: true });
		}
	});

	it("catches TS2322, self-heals on automatic retry, passes, and later reclaims resolved verify_failure via TTL piggyback GC", async () => {
		const workspaceDir = setupTempTsProject("harness-e2e-heal-");
		const agentDir = mkdtempSync(join(tmpdir(), "harness-e2e-agent-"));
		tempDirs.push(workspaceDir, agentDir);

		// Add a related node:test file so incremental test runner also validates math.ts
		writeFileSync(
			join(workspaceDir, "src", "math.test.mjs"),
			[
				'import test from "node:test";',
				'import assert from "node:assert/strict";',
				'test("basic sanity", () => { assert.equal(1 + 1, 2); });',
			].join("\n"),
			"utf8",
		);

		let currentTime = Date.parse("2026-06-01T15:00:00.000Z");
		const now = () => currentTime;

		const faux = fauxProvider({
			provider: "faux-verify",
			tokensPerSecond: 10_000,
			models: [
				{
					id: "faux-coder",
					name: "Faux Coder",
					cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
					contextWindow: 200_000,
					maxTokens: 16_384,
				},
			],
		});
		const model = faux.getModel();
		model.promptCache = { short: 300, long: 3600 };

		const observedPayloads: Message[][] = [];
		const observedUserTexts: string[] = [];

		faux.setResponses([
			// Turn 1a: model writes buggy TS code (TS2322)
			(ctx) => {
				observedPayloads.push(structuredClone(ctx.messages));
				return fauxAssistantMessage(
					[
						fauxToolCall(
							"write",
							{
								path: "src/math.ts",
								content: 'export const answer: number = "not-a-number";\n',
							},
							{ id: "call_write_bug" },
						),
					],
					{ stopReason: "toolUse", timestamp: now() },
				);
			},
			// Turn 1b: model attempts to finish without fixing
			(ctx) => {
				observedPayloads.push(structuredClone(ctx.messages));
				return fauxAssistantMessage("Created src/math.ts.", { timestamp: now() });
			},
			// Turn 2a (AUTO-TRIGGERED by agent_before_settle!): receives TS2322 feedback and edits file
			(ctx) => {
				observedPayloads.push(structuredClone(ctx.messages));
				const lastUser = [...ctx.messages].reverse().find((m) => m.role === "user");
				if (lastUser) {
					observedUserTexts.push(
						typeof lastUser.content === "string"
							? lastUser.content
							: contentText(lastUser.content),
					);
				}
				return fauxAssistantMessage(
					[
						fauxToolCall(
							"edit",
							{
								path: "src/math.ts",
								edits: [
									{
										oldText: 'export const answer: number = "not-a-number";',
										newText: "export const answer: number = 42;",
									},
								],
							},
							{ id: "call_edit_fix" },
						),
					],
					{ stopReason: "toolUse", timestamp: now() },
				);
			},
			// Turn 2b: model finishes after fixing -> tsc + node:test pass -> agent_settled!
			(ctx) => {
				observedPayloads.push(structuredClone(ctx.messages));
				return fauxAssistantMessage("Fixed the TS2322 error in src/math.ts.", {
					timestamp: now(),
				});
			},
			// Turn 3 (after 6 min idle -> TTL expired): resolved harness:verify_failure MUST be pruned!
			(ctx) => {
				observedPayloads.push(structuredClone(ctx.messages));
				return fauxAssistantMessage("Ready for the next task.", { timestamp: now() });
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
				gc: { minColdReclaimTokens: 20 }, // allow reclaiming concise verify_failure message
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

		let settledCount = 0;
		session.subscribe((ev) => {
			if (ev.type === "agent_settled") {
				settledCount += 1;
			}
		});

		try {
			await session.bindExtensions({ mode: "rpc" });

			// Single user prompt triggers Turn 1 -> auto-verify fail -> Turn 2 fix -> auto-verify pass -> settle!
			await session.prompt("Create src/math.ts exporting answer = 42");

			expect(settledCount).toBe(1);
			// Verify Turn 2 received the TS2322 diagnostic message
			expect(observedUserTexts).toHaveLength(1);
			expect(observedUserTexts[0]).toContain("Auto-Verify Gate");
			expect(observedUserTexts[0]).toContain("TS2322");

			const branchAfterFix = session.sessionManager.getBranch();
			const verifyStates = branchAfterFix
				.filter((e) => e.type === "custom" && e.customType === CUSTOM_TYPES.VERIFY_STATE)
				.map((e) => (e as { data: VerifyStateData }).data);
			expect(verifyStates).toHaveLength(2);
			expect(verifyStates[0].passed).toBe(false);
			expect(verifyStates[0].runSequence).toBe(1);
			expect(verifyStates[1].passed).toBe(true);
			expect(verifyStates[1].runSequence).toBe(2);

			const verifyFailEntry = branchAfterFix.find(
				(e) =>
					e.type === "custom_message" &&
					e.customType === CUSTOM_TYPES.VERIFY_FAILURE_MSG,
			);
			expect(verifyFailEntry).toBeDefined();

			// Advance clock 6 minutes past TTL -> send next task -> verify resolved failure msg is replaced with tombstone stub!
			currentTime += 6 * 60_000;
			await session.prompt("Now let's work on the next module");

			// Phase 1 assertion: Turn 3 payload (index 4) MUST replace verbose TS2322 failure with compact tombstone stub
			const turn3Payload = observedPayloads[4];
			const turn3UserTexts = turn3Payload
				.filter((m) => m.role === "user")
				.map((m) => (typeof m.content === "string" ? m.content : contentText(m.content)));
			expect(turn3UserTexts.some((t) => t.includes("TS2322"))).toBe(false);
			expect(turn3UserTexts.some((t) => t.includes("[GC: resolved verify failure"))).toBe(true);

			// Protocol invariant: preserving the user-role tombstone avoids consecutive assistant messages
			const nonSystemTurn3 = turn3Payload.filter((m) => m.role !== "system");
			for (let i = 1; i < nonSystemTurn3.length; i++) {
				expect(
					nonSystemTurn3[i - 1].role === "assistant" &&
						nonSystemTurn3[i].role === "assistant",
				).toBe(false);
			}

			// Phase 2 assertion: branch has context_edit(targetId=verifyFailEntry.id, replacement={ content: "[GC: ...]" }) + gc_audit
			const branchAfterT3 = session.sessionManager.getBranch();
			const stubEdit = branchAfterT3.find(
				(e) =>
					e.type === "context_edit" &&
					e.targetId === verifyFailEntry?.id &&
					e.replacement !== null &&
					typeof e.replacement.content === "string" &&
					e.replacement.content.startsWith("[GC: resolved verify failure"),
			);
			expect(stubEdit).toBeDefined();

			const gcAudit = branchAfterT3.find(
				(e) => e.type === "custom" && e.customType === CUSTOM_TYPES.GC_AUDIT,
			);
			expect(gcAudit).toBeDefined();
			expect((gcAudit as { data: GcAuditData }).data.trigger).toBe("ttl_piggyback");
		} finally {
			session.dispose();
		}
	});

	it("halts cleanly after reaching maxAttempts=3 without infinite self-healing loop", async () => {
		const workspaceDir = setupTempTsProject("harness-e2e-halt-");
		const agentDir = mkdtempSync(join(tmpdir(), "harness-e2e-halt-agent-"));
		tempDirs.push(workspaceDir, agentDir);

		const faux = fauxProvider({
			provider: "faux-halt",
			tokensPerSecond: 10_000,
			models: [
				{
					id: "faux-stubborn",
					name: "Faux Stubborn",
					contextWindow: 200_000,
					maxTokens: 16_384,
				},
			],
		});

		faux.setResponses([
			// Attempt 1: writes broken TS
			fauxAssistantMessage(
				[
					fauxToolCall(
						"write",
						{
							path: "src/broken.ts",
							content: 'export const x: number = "still-wrong-1";\n',
						},
						{ id: "call_b1" },
					),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("Done attempt 1."),
			// Attempt 2: writes still-broken TS
			fauxAssistantMessage(
				[
					fauxToolCall(
						"write",
						{
							path: "src/broken.ts",
							content: 'export const x: number = "still-wrong-2";\n',
						},
						{ id: "call_b2" },
					),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("Done attempt 2."),
			// Attempt 3: still broken -> circuit breaker halts here!
			fauxAssistantMessage(
				[
					fauxToolCall(
						"write",
						{
							path: "src/broken.ts",
							content: 'export const x: number = "still-wrong-3";\n',
						},
						{ id: "call_b3" },
					),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("Done attempt 3."),
			// Extra response that MUST NOT be consumed if circuit breaker halts at 3
			fauxAssistantMessage("SHOULD NOT BE CALLED"),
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
			config: {
				gc: { enabled: false },
				verify: { maxAttempts: 3 },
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
			model: faux.getModel(),
			settingsManager,
			resourceLoader,
			sessionManager: SessionManager.inMemory(workspaceDir),
		});

		try {
			await session.bindExtensions({ mode: "rpc" });
			await session.prompt("Write src/broken.ts");

			// Must have halted after 3 failed verify checks (6 faux calls consumed, 1 left untouched)
			expect(faux.state.callCount).toBe(6);
			expect(faux.getPendingResponseCount()).toBe(1);

			const verifyStates = session.sessionManager
				.getBranch()
				.filter((e) => e.type === "custom" && e.customType === CUSTOM_TYPES.VERIFY_STATE)
				.map((e) => (e as { data: VerifyStateData }).data);

			expect(verifyStates).toHaveLength(3);
			expect(verifyStates.map((s) => s.runSequence)).toEqual([1, 2, 3]);
			expect(verifyStates.every((s) => s.passed === false)).toBe(true);
		} finally {
			session.dispose();
		}
	});
});
