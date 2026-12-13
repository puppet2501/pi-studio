import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

export interface TsconfigCompilerOptionsSubset {
	composite?: boolean;
	incremental?: boolean;
	noEmit?: boolean;
	emitDeclarationOnly?: boolean;
	tsBuildInfoFile?: string;
	outDir?: string;
}

export interface PatternWithBase {
	pattern: string;
	baseDir: string;
}

export interface ResolvedTsconfig {
	configPath: string;
	configDir: string;
	isSolutionStyle: boolean;
	references: string[];
	files?: PatternWithBase[];
	include?: PatternWithBase[];
	exclude?: PatternWithBase[];
	compilerOptions: TsconfigCompilerOptionsSubset;
	outDirBaseDir?: string;
	hasUnresolvedExtends: boolean;
}

interface RawTsconfigJson {
	extends?: string | string[];
	files?: string[];
	include?: string[];
	exclude?: string[];
	references?: Array<{ path?: string }>;
	compilerOptions?: Record<string, unknown>;
}

const TSCONFIG_FILE_RE = /^tsconfig(?:\..+)?\.json$/i;
const BASE_TEMPLATE_RE = /^tsconfig\.(?:base|common|shared|options|defaults)\.json$/i;
const CODE_FILE_EXT_RE = /\.(?:d\.ts|d\.mts|d\.cts|tsx?|mts|cts|jsx?|mjs|cjs)$/i;
const MAX_EXTENDS_DEPTH = 10;
const MAX_REFERENCE_DEPTH = 8;

const DEFAULT_EXCLUDE_DIRS = ["node_modules", "bower_components", "jspm_packages"];

/**
 * Strip `//` comments, `/* ... *\/` block comments, UTF-8 BOM, and trailing commas
 * outside of double-quoted JSON strings. Safely preserves patterns like `"src/**\/*.ts"`.
 */
export function stripJsonCommentsAndTrailingCommas(input: string): string {
	const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
	let withoutComments = "";
	let inString = false;
	let escaped = false;

	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		const next = i + 1 < text.length ? text[i + 1] : "";

		if (inString) {
			withoutComments += ch;
			if (escaped) {
				escaped = false;
			} else if (ch === "\\") {
				escaped = true;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}

		if (ch === '"') {
			inString = true;
			withoutComments += ch;
			continue;
		}

		if (ch === "/" && next === "/") {
			i += 2;
			while (i < text.length && text[i] !== "\n" && text[i] !== "\r") {
				i += 1;
			}
			if (i < text.length) {
				withoutComments += text[i];
			}
			continue;
		}

		if (ch === "/" && next === "*") {
			i += 2;
			while (i < text.length) {
				if (text[i] === "*" && i + 1 < text.length && text[i + 1] === "/") {
					i += 1;
					break;
				}
				if (text[i] === "\n") {
					withoutComments += "\n";
				}
				i += 1;
			}
			continue;
		}

		withoutComments += ch;
	}

	// Remove trailing commas before `}` or `]` outside strings
	let result = "";
	inString = false;
	escaped = false;

	for (let i = 0; i < withoutComments.length; i++) {
		const ch = withoutComments[i];

		if (inString) {
			result += ch;
			if (escaped) {
				escaped = false;
			} else if (ch === "\\") {
				escaped = true;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}

		if (ch === '"') {
			inString = true;
			result += ch;
			continue;
		}

		if (ch === ",") {
			let j = i + 1;
			while (j < withoutComments.length && /\s/.test(withoutComments[j])) {
				j += 1;
			}
			if (
				j < withoutComments.length &&
				(withoutComments[j] === "}" || withoutComments[j] === "]")
			) {
				continue;
			}
		}

		result += ch;
	}

	return result;
}

export function parseJsoncObject(rawText: string): RawTsconfigJson | null {
	try {
		const cleaned = stripJsonCommentsAndTrailingCommas(rawText);
		const parsed: unknown = JSON.parse(cleaned);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			return null;
		}
		return parsed as RawTsconfigJson;
	} catch {
		return null;
	}
}

function normalizePathForCompare(p: string): string {
	const forward = resolve(p).replace(/\\/g, "/");
	return process.platform === "win32" ? forward.toLowerCase() : forward;
}

function isPathInside(parentDir: string, targetPath: string): boolean {
	const rel = relative(resolve(parentDir), resolve(targetPath));
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function isFileSafe(filePath: string): boolean {
	try {
		return statSync(filePath).isFile();
	} catch {
		return false;
	}
}

function isDirSafe(dirPath: string): boolean {
	try {
		return statSync(dirPath).isDirectory();
	} catch {
		return false;
	}
}

function resolveExtendsTarget(fromConfigPath: string, spec: string): string | null {
	const trimmed = spec.trim();
	if (!trimmed) return null;

	// Relative or absolute filesystem path
	if (trimmed.startsWith(".") || isAbsolute(trimmed)) {
		const base = isAbsolute(trimmed)
			? resolve(trimmed)
			: resolve(dirname(fromConfigPath), trimmed);
		if (isFileSafe(base)) return base;
		if (!base.toLowerCase().endsWith(".json") && isFileSafe(`${base}.json`)) {
			return `${base}.json`;
		}
		if (isDirSafe(base)) {
			const nested = join(base, "tsconfig.json");
			if (isFileSafe(nested)) return nested;
		}
		return null;
	}

	return null;
}

function substituteConfigDir(pattern: string, childConfigDir: string): { pattern: string; baseDir?: string } {
	if (!pattern.includes("${configDir}")) {
		return { pattern };
	}
	const replaced = pattern.replace(/\$\{configDir\}/g, childConfigDir.replace(/\\/g, "/"));
	return { pattern: replaced, baseDir: childConfigDir };
}

function extractCompilerOptionsSubset(
	raw: Record<string, unknown> | undefined,
): TsconfigCompilerOptionsSubset {
	if (!raw) return {};
	const out: TsconfigCompilerOptionsSubset = {};
	if (typeof raw.composite === "boolean") out.composite = raw.composite;
	if (typeof raw.incremental === "boolean") out.incremental = raw.incremental;
	if (typeof raw.noEmit === "boolean") out.noEmit = raw.noEmit;
	if (typeof raw.emitDeclarationOnly === "boolean") {
		out.emitDeclarationOnly = raw.emitDeclarationOnly;
	}
	if (typeof raw.tsBuildInfoFile === "string" && raw.tsBuildInfoFile.trim().length > 0) {
		out.tsBuildInfoFile = raw.tsBuildInfoFile.trim();
	}
	if (typeof raw.outDir === "string" && raw.outDir.trim().length > 0) {
		out.outDir = raw.outDir.trim();
	}
	return out;
}

function toStringArray(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	return value.filter((item): item is string => typeof item === "string");
}

function loadResolvedTsconfigInternal(
	configPath: string,
	childConfigDir: string,
	visited: Set<string>,
	depth: number,
): ResolvedTsconfig | null {
	const absPath = resolve(configPath);
	const key = normalizePathForCompare(absPath);
	if (visited.has(key) || depth > MAX_EXTENDS_DEPTH) {
		return null;
	}
	if (!isFileSafe(absPath)) {
		return null;
	}

	let rawText: string;
	try {
		rawText = readFileSync(absPath, "utf8");
	} catch {
		return null;
	}

	const raw = parseJsoncObject(rawText);
	if (!raw) return null;

	visited.add(key);
	const configDir = dirname(absPath);

	let mergedFiles: PatternWithBase[] | undefined;
	let mergedInclude: PatternWithBase[] | undefined;
	let mergedExclude: PatternWithBase[] | undefined;
	let mergedCompilerOptions: TsconfigCompilerOptionsSubset = {};
	let outDirBaseDir: string | undefined;
	let hasUnresolvedExtends = false;

	const extendsList =
		typeof raw.extends === "string"
			? [raw.extends]
			: Array.isArray(raw.extends)
				? raw.extends.filter((item): item is string => typeof item === "string")
				: [];

	for (const extSpec of extendsList) {
		const target = resolveExtendsTarget(absPath, extSpec);
		if (!target) {
			hasUnresolvedExtends = true;
			continue;
		}
		const baseResolved = loadResolvedTsconfigInternal(
			target,
			childConfigDir,
			new Set(visited),
			depth + 1,
		);
		if (!baseResolved) {
			hasUnresolvedExtends = true;
			continue;
		}
		if (baseResolved.hasUnresolvedExtends) hasUnresolvedExtends = true;
		if (baseResolved.files !== undefined) mergedFiles = baseResolved.files;
		if (baseResolved.include !== undefined) mergedInclude = baseResolved.include;
		if (baseResolved.exclude !== undefined) mergedExclude = baseResolved.exclude;
		mergedCompilerOptions = {
			...mergedCompilerOptions,
			...baseResolved.compilerOptions,
		};
		if (baseResolved.compilerOptions.outDir !== undefined) {
			outDirBaseDir = baseResolved.outDirBaseDir ?? baseResolved.configDir;
		}
	}

	const ownFiles = toStringArray(raw.files);
	const ownInclude = toStringArray(raw.include);
	const ownExclude = toStringArray(raw.exclude);
	const ownCompilerOptions = extractCompilerOptionsSubset(raw.compilerOptions);

	if (ownFiles !== undefined) {
		mergedFiles = ownFiles.map((pattern) => {
			const sub = substituteConfigDir(pattern, childConfigDir);
			return { pattern: sub.pattern, baseDir: sub.baseDir ?? configDir };
		});
	}
	if (ownInclude !== undefined) {
		mergedInclude = ownInclude.map((pattern) => {
			const sub = substituteConfigDir(pattern, childConfigDir);
			return { pattern: sub.pattern, baseDir: sub.baseDir ?? configDir };
		});
	}
	if (ownExclude !== undefined) {
		mergedExclude = ownExclude.map((pattern) => {
			const sub = substituteConfigDir(pattern, childConfigDir);
			return { pattern: sub.pattern, baseDir: sub.baseDir ?? configDir };
		});
	}

	mergedCompilerOptions = {
		...mergedCompilerOptions,
		...ownCompilerOptions,
	};
	if (ownCompilerOptions.outDir !== undefined) {
		outDirBaseDir = configDir;
	}

	// `references` are NOT inherited across `extends` in TypeScript
	const references = Array.isArray(raw.references)
		? raw.references
				.map((ref) => (ref && typeof ref.path === "string" ? ref.path.trim() : ""))
				.filter((p) => p.length > 0)
		: [];

	const hasEmptyFiles = mergedFiles !== undefined && mergedFiles.length === 0;
	const hasNoInclude = mergedInclude === undefined || mergedInclude.length === 0;
	const hasEmptyInclude = mergedInclude !== undefined && mergedInclude.length === 0;
	const hasNoFiles = mergedFiles === undefined || mergedFiles.length === 0;

	const isSolutionStyle =
		references.length > 0 &&
		((hasEmptyFiles && hasNoInclude) || (hasEmptyInclude && hasNoFiles));

	return {
		configPath: absPath,
		configDir,
		isSolutionStyle,
		references,
		files: mergedFiles,
		include: mergedInclude,
		exclude: mergedExclude,
		compilerOptions: mergedCompilerOptions,
		outDirBaseDir,
		hasUnresolvedExtends,
	};
}

export function loadResolvedTsconfig(configPath: string): ResolvedTsconfig | null {
	const absPath = resolve(configPath);
	return loadResolvedTsconfigInternal(absPath, dirname(absPath), new Set(), 0);
}

function escapeRegExp(literal: string): string {
	return literal.replace(/[.+^$()[\]{}|\\]/g, "\\$&");
}

function globToRegExp(glob: string): RegExp {
	let normalized = glob.replace(/\\/g, "/").replace(/^\.\//, "");
	if (normalized === "." || normalized === "") {
		normalized = "**/*";
	} else if (normalized.endsWith("/")) {
		normalized = `${normalized}**/*`;
	} else if (!/[*?]/.test(normalized) && !CODE_FILE_EXT_RE.test(normalized)) {
		// In TypeScript tsconfig, a plain directory entry like `"src"` matches `"src/**/*"`
		normalized = `${normalized}/**/*`;
	}

	let regexStr = "^";
	for (let i = 0; i < normalized.length; i++) {
		const ch = normalized[i];
		if (ch === "*") {
			if (normalized[i + 1] === "*") {
				if (normalized[i + 2] === "/") {
					regexStr += "(?:.*/)?";
					i += 2;
				} else if (i > 0 && normalized[i - 1] === "/" && i + 2 === normalized.length) {
					regexStr += ".*";
					i += 1;
				} else {
					regexStr += ".*";
					i += 1;
				}
			} else {
				regexStr += "[^/]*";
			}
		} else if (ch === "?") {
			regexStr += "[^/]";
		} else {
			regexStr += escapeRegExp(ch);
		}
	}
	regexStr += "$";

	return new RegExp(regexStr, process.platform === "win32" ? "i" : "");
}

function matchesPatternWithBase(entry: PatternWithBase, targetFileAbs: string): boolean {
	const rawPattern = entry.pattern.replace(/\\/g, "/").trim();
	if (!rawPattern) return false;

	let effectiveBase = resolve(entry.baseDir);
	let pattern = rawPattern;

	if (isAbsolute(rawPattern)) {
		const normalizedTarget = normalizePathForCompare(targetFileAbs);
		const regex = globToRegExp(rawPattern);
		return regex.test(normalizedTarget);
	}

	// Strip leading `./` and resolve leading `../` segments against baseDir
	while (pattern.startsWith("./")) {
		pattern = pattern.slice(2);
	}
	while (pattern.startsWith("../") || pattern === "..") {
		effectiveBase = dirname(effectiveBase);
		pattern = pattern === ".." ? "" : pattern.slice(3);
	}

	if (!isPathInside(effectiveBase, targetFileAbs)) {
		return false;
	}

	const rel = relative(effectiveBase, resolve(targetFileAbs)).replace(/\\/g, "/");
	return globToRegExp(pattern).test(rel);
}

/**
 * Determine whether a non-solution tsconfig directly includes `targetFileAbs`
 * according to TypeScript's `files` / `include` / `exclude` semantics.
 */
export function doesConfigIncludeFile(
	config: ResolvedTsconfig,
	targetFileAbs: string,
): boolean {
	if (config.isSolutionStyle) {
		return false;
	}

	const targetNorm = normalizePathForCompare(targetFileAbs);

	// 1. Explicit `files` list (not affected by `exclude`)
	if (config.files !== undefined) {
		for (const fileEntry of config.files) {
			const resolvedEntry = isAbsolute(fileEntry.pattern)
				? resolve(fileEntry.pattern)
				: resolve(fileEntry.baseDir, fileEntry.pattern);
			if (normalizePathForCompare(resolvedEntry) === targetNorm) {
				return true;
			}
		}
		// When `files` is set without `include`, only listed files are included
		if (config.include === undefined) {
			return false;
		}
	}

	// 2. Effective `include` patterns (defaults to `**/*` when neither `files` nor `include` is specified)
	const effectiveInclude: PatternWithBase[] =
		config.include !== undefined
			? config.include
			: [{ pattern: "**/*", baseDir: config.configDir }];

	if (effectiveInclude.length === 0) {
		return false;
	}

	const matchedInclude = effectiveInclude.some((entry) =>
		matchesPatternWithBase(entry, targetFileAbs),
	);
	if (!matchedInclude) {
		return false;
	}

	// 3. Effective `exclude` patterns
	const effectiveExclude: PatternWithBase[] =
		config.exclude !== undefined
			? config.exclude
			: [
					...DEFAULT_EXCLUDE_DIRS.map((dir) => ({
						pattern: `**/${dir}/**/*`,
						baseDir: config.configDir,
					})),
					...(config.compilerOptions.outDir
						? [
								{
									pattern: config.compilerOptions.outDir,
									baseDir: config.outDirBaseDir ?? config.configDir,
								},
							]
						: []),
				];

	const matchedExclude = effectiveExclude.some((entry) =>
		matchesPatternWithBase(entry, targetFileAbs),
	);
	return !matchedExclude;
}

function getTsconfigPriority(filename: string): number {
	const lower = filename.toLowerCase();
	if (lower === "tsconfig.json") return 0;
	if (lower === "tsconfig.typecheck.json" || lower === "tsconfig.check.json") return 1;
	if (
		lower === "tsconfig.app.json" ||
		lower === "tsconfig.src.json" ||
		lower === "tsconfig.lib.json" ||
		lower === "tsconfig.node.json" ||
		lower === "tsconfig.server.json" ||
		lower === "tsconfig.web.json"
	) {
		return 2;
	}
	if (
		lower === "tsconfig.build.json" ||
		lower === "tsconfig.esm.json" ||
		lower === "tsconfig.cjs.json" ||
		lower === "tsconfig.dist.json"
	) {
		return 3;
	}
	if (
		lower === "tsconfig.test.json" ||
		lower === "tsconfig.spec.json" ||
		lower === "tsconfig.vitest.json"
	) {
		return 4;
	}
	if (BASE_TEMPLATE_RE.test(lower)) return 6;
	return 5;
}

function isPureBaseTemplate(configPath: string, raw: RawTsconfigJson): boolean {
	const name = basename(configPath);
	if (!BASE_TEMPLATE_RE.test(name)) return false;
	const hasFiles = Array.isArray(raw.files);
	const hasInclude = Array.isArray(raw.include);
	const hasRefs = Array.isArray(raw.references) && raw.references.length > 0;
	return !hasFiles && !hasInclude && !hasRefs;
}

function listRunnableTsconfigsInDir(dir: string): ResolvedTsconfig[] {
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch {
		return [];
	}

	const filenames = entries
		.filter((name) => TSCONFIG_FILE_RE.test(name))
		.sort((a, b) => {
			const diff = getTsconfigPriority(a) - getTsconfigPriority(b);
			return diff !== 0 ? diff : a.localeCompare(b);
		});

	const resolvedList: ResolvedTsconfig[] = [];
	for (const name of filenames) {
		const fullPath = join(dir, name);
		if (!isFileSafe(fullPath)) continue;

		let rawText: string;
		try {
			rawText = readFileSync(fullPath, "utf8");
		} catch {
			continue;
		}
		const raw = parseJsoncObject(rawText);
		if (!raw) continue;
		if (isPureBaseTemplate(fullPath, raw)) continue;

		const resolved = loadResolvedTsconfig(fullPath);
		if (resolved) {
			resolvedList.push(resolved);
		}
	}

	return resolvedList;
}

function resolveReferenceTargets(fromConfig: ResolvedTsconfig, refPath: string): ResolvedTsconfig[] {
	const resolvedRef = isAbsolute(refPath)
		? resolve(refPath)
		: resolve(fromConfig.configDir, refPath);

	if (isFileSafe(resolvedRef)) {
		const loaded = loadResolvedTsconfig(resolvedRef);
		return loaded ? [loaded] : [];
	}

	if (!resolvedRef.toLowerCase().endsWith(".json") && isFileSafe(`${resolvedRef}.json`)) {
		const loaded = loadResolvedTsconfig(`${resolvedRef}.json`);
		return loaded ? [loaded] : [];
	}

	if (isDirSafe(resolvedRef)) {
		const defaultCfg = join(resolvedRef, "tsconfig.json");
		if (isFileSafe(defaultCfg)) {
			const loaded = loadResolvedTsconfig(defaultCfg);
			return loaded ? [loaded] : [];
		}
		// Reference points to a subpackage directory that has no tsconfig.json (e.g. only tsconfig.build.json)
		return listRunnableTsconfigsInDir(resolvedRef);
	}

	return [];
}

function expandReferencedLeafConfigs(
	rootConfig: ResolvedTsconfig,
	visited: Set<string>,
	depth: number,
): ResolvedTsconfig[] {
	if (depth > MAX_REFERENCE_DEPTH) return [];
	const rootKey = normalizePathForCompare(rootConfig.configPath);
	if (visited.has(rootKey)) return [];
	visited.add(rootKey);

	const leaves: ResolvedTsconfig[] = [];
	for (const refPath of rootConfig.references) {
		const targets = resolveReferenceTargets(rootConfig, refPath);
		for (const target of targets) {
			const targetKey = normalizePathForCompare(target.configPath);
			if (visited.has(targetKey)) continue;

			if (target.isSolutionStyle) {
				leaves.push(...expandReferencedLeafConfigs(target, visited, depth + 1));
			} else {
				visited.add(targetKey);
				leaves.push(target);
				// Also traverse transitive references of hybrid projects so nested subprojects can match
				if (target.references.length > 0) {
					leaves.push(
						...expandReferencedLeafConfigs(target, new Set(visited), depth + 1),
					);
				}
			}
		}
	}

	return leaves;
}

function dedupeConfigs(configs: readonly ResolvedTsconfig[]): ResolvedTsconfig[] {
	const seen = new Set<string>();
	const result: ResolvedTsconfig[] = [];
	for (const cfg of configs) {
		const key = normalizePathForCompare(cfg.configPath);
		if (!seen.has(key)) {
			seen.add(key);
			result.push(cfg);
		}
	}
	return result;
}

/**
 * Walk upward from `dirname(dirtyFileAbs)` up to `stopDir` to find the tsconfig(s)
 * responsible for type-checking `dirtyFileAbs`.
 *
 * Handles:
 * - Standard `tsconfig.json`
 * - Alternative package configs when `tsconfig.json` is absent (`tsconfig.build.json`, `tsconfig.app.json`, `tsconfig.test.json`, etc.)
 * - Solution-style `tsconfig.json` (`{ "files": [], "references": [...] }`), recursively expanding references to the matching leaf project config(s)
 * - Skipping pure shared base templates (`tsconfig.base.json` with no `files`/`include`/`references`)
 */
export function resolveTsconfigsForFile(
	dirtyFileAbs: string,
	stopDir: string,
): ResolvedTsconfig[] {
	const resolvedFile = resolve(dirtyFileAbs);
	let current = dirname(resolvedFile);
	const resolvedStop = resolve(stopDir);
	let unresolvedExtendsFallback: ResolvedTsconfig | null = null;

	while (true) {
		const configsInDir = listRunnableTsconfigsInDir(current);

		if (configsInDir.length > 0) {
			const primary = configsInDir.find(
				(c) => basename(c.configPath).toLowerCase() === "tsconfig.json",
			);

			// 1. If `tsconfig.json` exists in this directory, evaluate it first
			if (primary) {
				if (primary.isSolutionStyle) {
					const leafConfigs = dedupeConfigs(
						expandReferencedLeafConfigs(primary, new Set(), 0),
					);
					const matchedLeaves = leafConfigs.filter((leaf) =>
						doesConfigIncludeFile(leaf, resolvedFile),
					);
					if (matchedLeaves.length > 0) {
						return matchedLeaves;
					}
					if (!unresolvedExtendsFallback) {
						const fallbackLeaf = leafConfigs.find(
							(leaf) =>
								leaf.hasUnresolvedExtends &&
								isPathInside(leaf.configDir, resolvedFile),
						);
						if (fallbackLeaf) unresolvedExtendsFallback = fallbackLeaf;
					}
				} else {
					if (doesConfigIncludeFile(primary, resolvedFile)) {
						return [primary];
					}
					if (primary.references.length > 0) {
						const leafConfigs = dedupeConfigs(
							expandReferencedLeafConfigs(primary, new Set(), 0),
						);
						const matchedLeaves = leafConfigs.filter((leaf) =>
							doesConfigIncludeFile(leaf, resolvedFile),
						);
						if (matchedLeaves.length > 0) {
							return matchedLeaves;
						}
					}
					if (!unresolvedExtendsFallback && primary.hasUnresolvedExtends) {
						unresolvedExtendsFallback = primary;
					}
				}
			}

			// 2. Evaluate alternative `tsconfig.*.json` in priority order (either no `tsconfig.json`,
			//    or `tsconfig.json` didn't cover this file, e.g. `tsconfig.test.json` for `test/*.ts`)
			for (const candidate of configsInDir) {
				if (primary && candidate.configPath === primary.configPath) continue;

				if (candidate.isSolutionStyle) {
					const leafConfigs = dedupeConfigs(
						expandReferencedLeafConfigs(candidate, new Set(), 0),
					);
					const matchedLeaves = leafConfigs.filter((leaf) =>
						doesConfigIncludeFile(leaf, resolvedFile),
					);
					if (matchedLeaves.length > 0) {
						return matchedLeaves;
					}
					continue;
				}

				if (doesConfigIncludeFile(candidate, resolvedFile)) {
					return [candidate];
				}

				if (candidate.references.length > 0) {
					const leafConfigs = dedupeConfigs(
						expandReferencedLeafConfigs(candidate, new Set(), 0),
					);
					const matchedLeaves = leafConfigs.filter((leaf) =>
						doesConfigIncludeFile(leaf, resolvedFile),
					);
					if (matchedLeaves.length > 0) {
						return matchedLeaves;
					}
				}

				if (!unresolvedExtendsFallback && candidate.hasUnresolvedExtends) {
					unresolvedExtendsFallback = candidate;
				}
			}
		}

		if (current === resolvedStop) {
			break;
		}
		const parent = dirname(current);
		if (parent === current) {
			break;
		}
		const relToStop = relative(resolvedStop, parent);
		if (relToStop.startsWith("..") && !relative(resolvedStop, current).startsWith("..")) {
			break;
		}
		current = parent;
	}

	return unresolvedExtendsFallback ? [unresolvedExtendsFallback] : [];
}

/**
 * Build safe `--noEmit` CLI flags for `tsc -p <configPath>` that work cleanly
 * across `tsconfig.build.json` (`composite: true`, `emitDeclarationOnly: true`,
 * `incremental: true`) without emitting files or triggering TS5053/TS5074.
 */
export function buildTscTypecheckArgs(config: ResolvedTsconfig): string[] {
	const args: string[] = ["--noEmit"];

	if (config.compilerOptions.composite === true) {
		args.push("--composite", "false");
		if (config.compilerOptions.tsBuildInfoFile) {
			// Preserve incremental when tsBuildInfoFile is explicitly configured (avoids TS5074 on TS 5.x)
			args.push("--incremental", "true");
		} else {
			args.push("--incremental", "false");
		}
	} else if (
		config.compilerOptions.incremental === true &&
		!config.compilerOptions.tsBuildInfoFile
	) {
		args.push("--incremental", "false");
	}

	if (config.compilerOptions.emitDeclarationOnly === true) {
		args.push("--emitDeclarationOnly", "false");
	}

	args.push("--pretty", "false", "-p", config.configPath);
	return args;
}
