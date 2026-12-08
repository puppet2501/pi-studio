import type { CacheRetention } from "@earendil-works/pi-ai";

export const CUSTOM_TYPES = {
	GC_AUDIT: "harness:gc_audit",
	VERIFY_STATE: "harness:verify_state",
	VERIFY_FAILURE_MSG: "harness:verify_failure",
} as const;

export type GcTriggerReason =
	| "ttl_piggyback"
	| "cold_cache"
	| "hot_break_even"
	| "manual";

export interface GcAuditData {
	trigger: GcTriggerReason;
	idleMs?: number;
	ttlMs?: number;
	editedEntryIds: string[];
	reclaimedTokens: number;
	dirtySuffixTokens: number;
	estimatedNetSavingsUsd: number;
	timestamp: number;
}

export interface VerifyCheckSummary {
	name: string;
	exitCode: number;
	errorCount: number;
}

export interface VerifyStateData {
	runSequence: number;
	passed: boolean;
	checkedFiles: string[];
	failedChecks: VerifyCheckSummary[];
	durationMs: number;
}

export interface VerifyFailureDetails {
	verifyId: string;
	runSequence: number;
	checkedFiles: string[];
	failedChecks: VerifyCheckSummary[];
	timestamp: number;
}

export interface HarnessCustomCheckConfig {
	name: string;
	command: string;
	args?: string[];
	cwd?: string;
	timeoutMs?: number;
	/** Optional file suffix or substring filters; when omitted or empty, check runs on any dirty file. */
	filePatterns?: string[];
}

export interface HarnessGcConfig {
	enabled: boolean;
	keepRecentTurns: number;
	minReadTokens: number;
	minCommandTokens: number;
	minColdReclaimTokens: number;
	minHotReclaimTokens: number;
	hotHorizonTurns: number;
	hotBreakEvenSafetyMultiplier: number;
	hotFallbackRatio: number;
	ttlSafetyMarginMs: number;
	fallbackTtlMsByApi: Record<string, number>;
	defaultFallbackTtlMs: number;
	stopIdleWarmingRedundancyRatio: number;
	cacheRetention?: CacheRetention;
}

export interface HarnessVerifyConfig {
	enabled: boolean;
	maxAttempts: number;
	timeoutMs: number;
	maxDiagnostics: number;
	maxFeedbackTokens: number;
	enableTypecheck: boolean;
	enableRelatedTests: boolean;
	customChecks: HarnessCustomCheckConfig[];
}

export interface HarnessConfig {
	gc: HarnessGcConfig;
	verify: HarnessVerifyConfig;
}

export interface HarnessConfigInput {
	gc?: Partial<HarnessGcConfig>;
	verify?: Partial<HarnessVerifyConfig>;
}

export interface HarnessExtensionOptions {
	config?: HarnessConfigInput;
	/** Clock override for deterministic testing. Defaults to `Date.now`. */
	now?: () => number;
	/** Optional cache retention override when not specified by config or env. */
	cacheRetention?: CacheRetention;
}
