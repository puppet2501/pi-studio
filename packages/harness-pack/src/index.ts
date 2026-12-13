import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { registerGcController } from "./gc/controller.ts";
import type { HarnessExtensionOptions } from "./types.ts";
import { registerVerifyController } from "./verify/controller.ts";

export {
	clearHarnessConfigCache,
	DEFAULT_HARNESS_CONFIG,
	DEFAULT_HARNESS_GC_CONFIG,
	DEFAULT_HARNESS_VERIFY_CONFIG,
	HarnessConfigInputSchema,
	type LoadedHarnessConfig,
	loadHarnessConfig,
	mergeHarnessConfig,
} from "./config.ts";
export {
	type AnalyzeSessionContextInput,
	analyzeSessionContext,
	applyCandidatesToMessages,
	type GcAnalysisResult,
	type GcCandidateKind,
	type GcEditCandidate,
} from "./gc/analyzer.ts";
export {
	type CacheClockEvaluationInput,
	type CacheClockState,
	evaluateCacheClock,
	resolveEffectivePromptCacheTtlMs,
} from "./gc/cache-clock.ts";
export {
	evaluateGcEconomics,
	type GcEconomicsDecision,
	type GcEconomicsInput,
} from "./gc/economics.ts";
export {
	CUSTOM_TYPES,
	type GcAuditData,
	type GcTriggerReason,
	type HarnessConfig,
	type HarnessConfigInput,
	type HarnessCustomCheckConfig,
	type HarnessExtensionOptions,
	type HarnessGcConfig,
	type HarnessVerifyConfig,
	type VerifyCheckSummary,
	type VerifyFailureDetails,
	type VerifyStateData,
} from "./types.ts";
export {
	DirtyFileTracker,
	normalizeDirtyPath,
	parseGitPorcelainPaths,
	snapshotGitDirtyFiles,
} from "./verify/dirty-tracker.ts";
export {
	type FormatVerifyFeedbackInput,
	formatVerifyFailureFeedback,
	type ParsedCheckFailure,
	type ParsedDiagnostic,
	parseCheckDiagnostics,
	parseTestOrCommandOutput,
	parseTscOutput,
	stripAnsi,
	type VerifyCheckKind,
} from "./verify/parser.ts";
export {
	executePlannedCheck,
	type PlannedVerifyCheck,
	planIncrementalChecks,
	type RunIncrementalVerificationInput,
	runIncrementalVerification,
	type VerifyRunResult,
} from "./verify/runner.ts";
export {
	buildTscTypecheckArgs,
	doesConfigIncludeFile,
	loadResolvedTsconfig,
	type PatternWithBase,
	parseJsoncObject,
	type ResolvedTsconfig,
	resolveTsconfigsForFile,
	stripJsonCommentsAndTrailingCommas,
	type TsconfigCompilerOptionsSubset,
} from "./verify/tsconfig-resolver.ts";

export function createHarnessExtension(
	options: HarnessExtensionOptions = {},
): ExtensionFactory {
	const now = options.now ?? (() => Date.now());
	return (pi) => {
		registerGcController(pi, {
			configOverrides: options.config,
			now,
			cacheRetention: options.cacheRetention,
		});
		registerVerifyController(pi, {
			configOverrides: options.config,
			now,
		});
	};
}

const defaultHarnessExtension: ExtensionFactory = createHarnessExtension();
export default defaultHarnessExtension;
