import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { Compile } from "typebox/compile";
import type {
	HarnessConfig,
	HarnessConfigInput,
	HarnessCustomCheckConfig,
	HarnessGcConfig,
	HarnessVerifyConfig,
} from "./types.ts";

export const DEFAULT_HARNESS_GC_CONFIG: HarnessGcConfig = {
	enabled: true,
	keepRecentTurns: 2,
	minReadTokens: 300,
	minCommandTokens: 300,
	minColdReclaimTokens: 150,
	minHotReclaimTokens: 4000,
	hotHorizonTurns: 4,
	hotBreakEvenSafetyMultiplier: 1.2,
	hotFallbackRatio: 0.35,
	ttlSafetyMarginMs: 10_000,
	fallbackTtlMsByApi: {
		"openai-responses": 30 * 60_000,
		"openai-codex-responses": 30 * 60_000,
		"azure-openai-responses": 30 * 60_000,
		"openai-completions": 10 * 60_000,
		"google-generative-ai": 10 * 60_000,
		"google-vertex": 10 * 60_000,
	},
	defaultFallbackTtlMs: 10 * 60_000,
	stopIdleWarmingRedundancyRatio: 0.35,
};

export const DEFAULT_HARNESS_VERIFY_CONFIG: HarnessVerifyConfig = {
	enabled: true,
	maxAttempts: 3,
	timeoutMs: 30_000,
	maxDiagnostics: 15,
	maxFeedbackTokens: 1500,
	enableTypecheck: true,
	enableRelatedTests: true,
	customChecks: [],
};

export const DEFAULT_HARNESS_CONFIG: HarnessConfig = {
	gc: DEFAULT_HARNESS_GC_CONFIG,
	verify: DEFAULT_HARNESS_VERIFY_CONFIG,
};

const CacheRetentionSchema = Type.Union([
	Type.Literal("none"),
	Type.Literal("short"),
	Type.Literal("long"),
]);

const CustomCheckSchema = Type.Object(
	{
		name: Type.String({ minLength: 1 }),
		command: Type.String({ minLength: 1 }),
		args: Type.Optional(Type.Array(Type.String())),
		cwd: Type.Optional(Type.String()),
		timeoutMs: Type.Optional(Type.Integer({ minimum: 100 })),
		filePatterns: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
	},
	{ additionalProperties: false },
);

const HarnessGcConfigInputSchema = Type.Object(
	{
		enabled: Type.Optional(Type.Boolean()),
		keepRecentTurns: Type.Optional(Type.Integer({ minimum: 0 })),
		minReadTokens: Type.Optional(Type.Integer({ minimum: 0 })),
		minCommandTokens: Type.Optional(Type.Integer({ minimum: 0 })),
		minColdReclaimTokens: Type.Optional(Type.Integer({ minimum: 0 })),
		minHotReclaimTokens: Type.Optional(Type.Integer({ minimum: 0 })),
		hotHorizonTurns: Type.Optional(Type.Integer({ minimum: 1 })),
		hotBreakEvenSafetyMultiplier: Type.Optional(Type.Number({ minimum: 0 })),
		hotFallbackRatio: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
		ttlSafetyMarginMs: Type.Optional(Type.Integer({ minimum: 0 })),
		fallbackTtlMsByApi: Type.Optional(
			Type.Record(Type.String(), Type.Integer({ minimum: 0 })),
		),
		defaultFallbackTtlMs: Type.Optional(Type.Integer({ minimum: 0 })),
		stopIdleWarmingRedundancyRatio: Type.Optional(
			Type.Number({ minimum: 0, maximum: 1 }),
		),
		cacheRetention: Type.Optional(CacheRetentionSchema),
	},
	{ additionalProperties: false },
);

const HarnessVerifyConfigInputSchema = Type.Object(
	{
		enabled: Type.Optional(Type.Boolean()),
		maxAttempts: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
		timeoutMs: Type.Optional(Type.Integer({ minimum: 500 })),
		maxDiagnostics: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
		maxFeedbackTokens: Type.Optional(Type.Integer({ minimum: 100 })),
		enableTypecheck: Type.Optional(Type.Boolean()),
		enableRelatedTests: Type.Optional(Type.Boolean()),
		customChecks: Type.Optional(Type.Array(CustomCheckSchema)),
	},
	{ additionalProperties: false },
);

export const HarnessConfigInputSchema = Type.Object(
	{
		gc: Type.Optional(HarnessGcConfigInputSchema),
		verify: Type.Optional(HarnessVerifyConfigInputSchema),
	},
	{ additionalProperties: false },
);

const validateHarnessConfigInput = Compile(HarnessConfigInputSchema);

export interface LoadedHarnessConfig {
	config: HarnessConfig;
	configPath: string;
	loadedFromFile: boolean;
	warnings: string[];
}

export function mergeHarnessConfig(
	base: HarnessConfig,
	...overrides: Array<HarnessConfigInput | undefined>
): HarnessConfig {
	let gc: HarnessGcConfig = {
		...base.gc,
		fallbackTtlMsByApi: { ...base.gc.fallbackTtlMsByApi },
	};
	let verify: HarnessVerifyConfig = {
		...base.verify,
		customChecks: base.verify.customChecks.map((check) => ({
			...check,
			args: check.args ? [...check.args] : undefined,
			filePatterns: check.filePatterns ? [...check.filePatterns] : undefined,
		})),
	};

	for (const override of overrides) {
		if (!override) continue;
		if (override.gc) {
			const { fallbackTtlMsByApi, ...restGc } = override.gc;
			gc = {
				...gc,
				...stripUndefined(restGc),
				fallbackTtlMsByApi: {
					...gc.fallbackTtlMsByApi,
					...(fallbackTtlMsByApi ?? {}),
				},
			};
		}
		if (override.verify) {
			const { customChecks, ...restVerify } = override.verify;
			verify = {
				...verify,
				...stripUndefined(restVerify),
				customChecks: customChecks
					? customChecks.map(cloneCustomCheck)
					: verify.customChecks,
			};
		}
	}

	return { gc, verify };
}

function cloneCustomCheck(check: HarnessCustomCheckConfig): HarnessCustomCheckConfig {
	return {
		...check,
		args: check.args ? [...check.args] : undefined,
		filePatterns: check.filePatterns ? [...check.filePatterns] : undefined,
	};
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
	const result: Partial<T> = {};
	for (const [key, value] of Object.entries(obj)) {
		if (value !== undefined) {
			(result as Record<string, unknown>)[key] = value;
		}
	}
	return result;
}

interface CachedFileConfig {
	mtimeMs: number;
	parsed: HarnessConfigInput | null;
	warnings: string[];
}

const fileConfigCache = new Map<string, CachedFileConfig>();

export function clearHarnessConfigCache(): void {
	fileConfigCache.clear();
}

export function loadHarnessConfig(
	cwd: string,
	overrides?: HarnessConfigInput,
): LoadedHarnessConfig {
	const configPath = join(cwd, ".pi", "harness.json");
	const warnings: string[] = [];
	let fileInput: HarnessConfigInput | undefined;
	let loadedFromFile = false;

	if (existsSync(configPath)) {
		try {
			const stat = statSync(configPath);
			const cached = fileConfigCache.get(configPath);
			if (cached && cached.mtimeMs === stat.mtimeMs) {
				fileInput = cached.parsed ?? undefined;
				loadedFromFile = cached.parsed !== null;
				warnings.push(...cached.warnings);
			} else {
				const raw = readFileSync(configPath, "utf8");
				const parsed: unknown = JSON.parse(raw);
				if (validateHarnessConfigInput.Check(parsed)) {
					fileInput = parsed as HarnessConfigInput;
					loadedFromFile = true;
					fileConfigCache.set(configPath, {
						mtimeMs: stat.mtimeMs,
						parsed: fileInput,
						warnings: [],
					});
				} else {
					const errors = Array.from(validateHarnessConfigInput.Errors(parsed))
						.slice(0, 5)
						.map((err) => `${err.instancePath || "/"}: ${err.message}`);
					const warning = `Invalid .pi/harness.json (${errors.join("; ")}); falling back to defaults.`;
					warnings.push(warning);
					fileConfigCache.set(configPath, {
						mtimeMs: stat.mtimeMs,
						parsed: null,
						warnings: [warning],
					});
				}
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			warnings.push(`Failed to read .pi/harness.json: ${message}; falling back to defaults.`);
		}
	}

	const config = mergeHarnessConfig(DEFAULT_HARNESS_CONFIG, fileInput, overrides);
	return {
		config,
		configPath,
		loadedFromFile,
		warnings,
	};
}
