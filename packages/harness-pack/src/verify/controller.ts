import { randomUUID } from "node:crypto";
import {
	type CustomEntryDraft,
	type CustomMessageEntryDraft,
	type ExtensionAPI,
	isBashToolResult,
	isEditToolResult,
	isPowerShellToolResult,
	isWriteToolResult,
	type SessionBoundaryDraft,
} from "@earendil-works/pi-coding-agent";
import { loadHarnessConfig } from "../config.ts";
import {
	CUSTOM_TYPES,
	type HarnessConfigInput,
	type VerifyFailureDetails,
	type VerifyStateData,
} from "../types.ts";
import { DirtyFileTracker } from "./dirty-tracker.ts";
import { formatVerifyFailureFeedback } from "./parser.ts";
import { runIncrementalVerification } from "./runner.ts";

export interface RegisterVerifyControllerOptions {
	configOverrides?: HarnessConfigInput;
	now: () => number;
}

export function registerVerifyController(
	pi: ExtensionAPI,
	options: RegisterVerifyControllerOptions,
): void {
	const tracker = new DirtyFileTracker();

	const getConfig = (cwd: string) => loadHarnessConfig(cwd, options.configOverrides).config;

	pi.on("before_agent_start", async (event, ctx) => {
		if (event.messageType === "user") {
			tracker.resetRun();
			const { verify } = getConfig(ctx.cwd);
			if (verify.enabled) {
				await tracker.captureGitBaseline(ctx.cwd);
			}
		}
	});

	pi.on("tool_result", async (event, ctx) => {
		if (event.isError) return;
		const { verify } = getConfig(ctx.cwd);
		if (!verify.enabled) return;

		if (isEditToolResult(event) || isWriteToolResult(event)) {
			const rawPath = event.input.path;
			if (typeof rawPath === "string") {
				tracker.recordFile(ctx.cwd, rawPath);
			}
			return;
		}

		if (isBashToolResult(event) || isPowerShellToolResult(event)) {
			await tracker.recordNewlyDirtyGitFiles(ctx.cwd);
		}
	});

	pi.on("agent_before_settle", async (event, ctx) => {
		const { verify } = getConfig(ctx.cwd);
		if (!verify.enabled) {
			return undefined;
		}

		if (event.outcome !== "completed") {
			return undefined;
		}
		if (ctx.hasPendingMessages()) {
			return undefined;
		}
		if (!tracker.hasDirtyFiles()) {
			return undefined;
		}
		if (ctx.signal?.aborted) {
			return undefined;
		}

		const checkedFiles = tracker.getDirtyFiles();
		const runResult = await runIncrementalVerification({
			cwd: ctx.cwd,
			dirtyFiles: checkedFiles,
			config: verify,
			signal: ctx.signal,
		});

		if (runResult.aborted || ctx.signal?.aborted) {
			return undefined;
		}

		// No applicable checks for the modified file types (e.g. docs/markdown only)
		if (runResult.checksRun === 0) {
			tracker.clearDirtyFiles();
			return undefined;
		}

		const nextSequence = tracker.getAttemptCount() + 1;
		const stateData: VerifyStateData = {
			runSequence: nextSequence,
			passed: runResult.passed,
			checkedFiles,
			failedChecks: runResult.failedChecks,
			durationMs: runResult.durationMs,
		};

		const stateEntryDraft: CustomEntryDraft = {
			type: "custom",
			customType: CUSTOM_TYPES.VERIFY_STATE,
			data: stateData,
		};

		if (runResult.passed) {
			tracker.clearDirtyFiles();
			tracker.resetAttempts();
			return {
				entries: [stateEntryDraft],
				continue: false,
			};
		}

		const attempt = tracker.incrementAttempt();

		// Circuit breaker: stop infinite self-healing once maxAttempts failures are reached
		if (attempt >= verify.maxAttempts) {
			tracker.clearDirtyFiles();
			ctx.ui.notify(
				`Auto-Verify Gate halted after ${attempt}/${verify.maxAttempts} failed attempts (${runResult.failedChecks.map((c) => c.name).join(", ")}).`,
				"warning",
			);
			return {
				entries: [stateEntryDraft],
				continue: false,
			};
		}

		const verifyId = `verify-${randomUUID()}`;
		const feedbackText = formatVerifyFailureFeedback({
			attempt,
			maxAttempts: verify.maxAttempts,
			checkedFiles,
			failures: runResult.failures,
			maxDiagnostics: verify.maxDiagnostics,
			maxFeedbackTokens: verify.maxFeedbackTokens,
		});

		const failureDetails: VerifyFailureDetails = {
			verifyId,
			runSequence: attempt,
			checkedFiles,
			failedChecks: runResult.failedChecks,
			timestamp: options.now(),
		};

		const failureMessageDraft: CustomMessageEntryDraft = {
			type: "custom_message",
			customType: CUSTOM_TYPES.VERIFY_FAILURE_MSG,
			content: feedbackText,
			display: true,
			details: failureDetails,
		};

		const drafts: SessionBoundaryDraft[] = [stateEntryDraft, failureMessageDraft];
		return {
			entries: drafts,
			continue: true,
		};
	});

	pi.on("session_start", () => {
		tracker.resetRun();
	});

	pi.on("session_tree", () => {
		tracker.resetRun();
	});
}
