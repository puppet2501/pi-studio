import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import type {
	HarnessCustomCheckConfig,
	HarnessVerifyConfig,
	VerifyCheckSummary,
} from "../types.ts";
import {
	type ParsedCheckFailure,
	parseCheckDiagnostics,
	type VerifyCheckKind,
} from "./parser.ts";
import {
	buildTscTypecheckArgs,
	type ResolvedTsconfig,
	resolveTsconfigsForFile,
} from "./tsconfig-resolver.ts";

export interface PlannedVerifyCheck {
	name: string;
	kind: VerifyCheckKind;
	command: string;
	args: string[];
	cwd: string;
	timeoutMs: number;
	useShell?: boolean;
}

export interface VerifyRunResult {
	passed: boolean;
	aborted: boolean;
	checksRun: number;
	durationMs: number;
	failedChecks: VerifyCheckSummary[];
	failures: ParsedCheckFailure[];
}

export interface RunIncrementalVerificationInput {
	cwd: string;
	dirtyFiles: readonly string[];
	config: HarnessVerifyConfig;
	signal?: AbortSignal;
}

const TS_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts"]);
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const MAX_CAPTURE_BYTES = 512 * 1024;

function findNearestFileUpward(startDir: string, stopDir: string, filename: string): string | null {
	let current = resolve(startDir);
	const resolvedStop = resolve(stopDir);

	while (true) {
		const candidate = join(current, filename);
		if (existsSync(candidate)) {
			return candidate;
		}
		if (current === resolvedStop) {
			break;
		}
		const parent = dirname(current);
		if (parent === current) {
			break;
		}
		// Only walk upward inside stopDir (or if startDir was outside stopDir, stop after root)
		const relToStop = relative(resolvedStop, parent);
		if (relToStop.startsWith("..") && !relative(resolvedStop, current).startsWith("..")) {
			break;
		}
		current = parent;
	}

	return null;
}

function findNodeModuleBin(startDirs: readonly string[], moduleRelativePath: string): string | null {
	const visited = new Set<string>();
	for (const start of startDirs) {
		let current = resolve(start);
		while (!visited.has(current)) {
			visited.add(current);
			const candidate = join(current, "node_modules", moduleRelativePath);
			if (existsSync(candidate)) {
				return candidate;
			}
			const parent = dirname(current);
			if (parent === current) break;
			current = parent;
		}
	}
	return null;
}

function findRelatedTestFiles(cwd: string, dirtyFiles: readonly string[]): string[] {
	const found = new Set<string>();
	const testExts = [".test.ts", ".spec.ts", ".test.tsx", ".spec.tsx", ".test.mts", ".test.mjs", ".test.js", ".spec.js"];

	for (const dirty of dirtyFiles) {
		const abs = isAbsolute(dirty) ? resolve(dirty) : resolve(cwd, dirty);
		if (!existsSync(abs)) continue;

		if (TEST_FILE_RE.test(abs)) {
			found.add(abs);
			continue;
		}

		const ext = extname(abs);
		if (!ext) continue;
		const base = basename(abs, ext);
		const dir = dirname(abs);

		// 1. Sibling and __tests__ directory
		for (const suffix of testExts) {
			const sibling = join(dir, `${base}${suffix}`);
			if (existsSync(sibling)) found.add(sibling);

			const nested = join(dir, "__tests__", `${base}${suffix}`);
			if (existsSync(nested)) found.add(nested);
		}

		// 2. Package-level test/ or tests/ directory mirroring src/
		const pkgJson = findNearestFileUpward(dir, cwd, "package.json");
		const pkgRoot = pkgJson ? dirname(pkgJson) : resolve(cwd);
		const relFromPkg = relative(pkgRoot, abs).replace(/\\/g, "/");
		const strippedSrc = relFromPkg.startsWith("src/") ? relFromPkg.slice(4) : relFromPkg;
		const strippedNoExt = strippedSrc.slice(0, strippedSrc.length - ext.length);

		for (const testDirName of ["test", "tests"]) {
			for (const suffix of testExts) {
				const mirrored = join(pkgRoot, testDirName, `${strippedNoExt}${suffix}`);
				if (existsSync(mirrored)) found.add(mirrored);

				const flat = join(pkgRoot, testDirName, `${base}${suffix}`);
				if (existsSync(flat)) found.add(flat);
			}
		}
	}

	return Array.from(found).sort();
}

function detectTestRunner(
	cwd: string,
	testFile: string,
): { kind: "vitest" | "node-test"; vitestBin?: string } {
	let head = "";
	try {
		head = readFileSync(testFile, "utf8").slice(0, 1500);
	} catch {
		head = "";
	}

	if (/from\s+["']node:test["']|require\(["']node:test["']\)/.test(head)) {
		return { kind: "node-test" };
	}

	const vitestBin = findNodeModuleBin(
		[dirname(testFile), cwd, import.meta.dirname],
		join("vitest", "vitest.mjs"),
	);

	if (/from\s+["']vitest["']|require\(["']vitest["']\)/.test(head) && vitestBin) {
		return { kind: "vitest", vitestBin };
	}

	const pkgJsonPath = findNearestFileUpward(dirname(testFile), cwd, "package.json");
	if (pkgJsonPath && vitestBin) {
		try {
			const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
				dependencies?: Record<string, string>;
				devDependencies?: Record<string, string>;
			};
			if (pkg.devDependencies?.vitest || pkg.dependencies?.vitest) {
				return { kind: "vitest", vitestBin };
			}
		} catch {
			// ignore malformed package.json
		}
	}

	return { kind: "node-test" };
}

function matchesCustomCheckPatterns(
	check: HarnessCustomCheckConfig,
	dirtyFiles: readonly string[],
): boolean {
	if (!check.filePatterns || check.filePatterns.length === 0) {
		return true;
	}
	for (const dirty of dirtyFiles) {
		const normalized = dirty.replace(/\\/g, "/");
		for (const pattern of check.filePatterns) {
			if (normalized.endsWith(pattern) || normalized.includes(pattern)) {
				return true;
			}
		}
	}
	return false;
}

export function planIncrementalChecks(
	cwd: string,
	dirtyFiles: readonly string[],
	config: HarnessVerifyConfig,
): PlannedVerifyCheck[] {
	const checks: PlannedVerifyCheck[] = [];
	if (dirtyFiles.length === 0) return checks;

	// 1. TypeScript incremental typecheck per affected tsconfig (supports tsconfig.*.json & solution-style references)
	if (config.enableTypecheck) {
		const resolvedConfigs = new Map<string, ResolvedTsconfig>();
		for (const dirty of dirtyFiles) {
			const abs = isAbsolute(dirty) ? resolve(dirty) : resolve(cwd, dirty);
			if (!TS_EXTENSIONS.has(extname(abs).toLowerCase())) continue;
			const matched = resolveTsconfigsForFile(abs, cwd);
			for (const cfg of matched) {
				const key =
					process.platform === "win32"
						? cfg.configPath.toLowerCase()
						: cfg.configPath;
				if (!resolvedConfigs.has(key)) {
					resolvedConfigs.set(key, cfg);
				}
			}
		}

		const sortedConfigs = Array.from(resolvedConfigs.values()).sort((a, b) =>
			a.configPath.localeCompare(b.configPath),
		);

		for (const tsconfig of sortedConfigs) {
			const tsconfigPath = tsconfig.configPath;
			const pkgDir = tsconfig.configDir;
			const tscBin = findNodeModuleBin(
				[pkgDir, cwd, import.meta.dirname],
				join("typescript", "bin", "tsc"),
			);
			const isDefaultName =
				basename(tsconfigPath).toLowerCase() === "tsconfig.json";
			const labelPath = isDefaultName
				? relative(cwd, pkgDir).replace(/\\/g, "/") || "."
				: relative(cwd, tsconfigPath).replace(/\\/g, "/") || basename(tsconfigPath);
			const tscArgs = buildTscTypecheckArgs(tsconfig);

			if (tscBin) {
				checks.push({
					name: `tsc (${labelPath})`,
					kind: "tsc",
					command: process.execPath,
					args: [tscBin, ...tscArgs],
					cwd: pkgDir,
					timeoutMs: config.timeoutMs,
				});
			} else {
				checks.push({
					name: `tsc (${labelPath})`,
					kind: "tsc",
					command: "tsc",
					args: tscArgs,
					cwd: pkgDir,
					timeoutMs: config.timeoutMs,
					useShell: process.platform === "win32",
				});
			}
		}
	}

	// 2. Related unit tests (vitest or node --test)
	if (config.enableRelatedTests) {
		const relatedTests = findRelatedTestFiles(cwd, dirtyFiles);
		const vitestGroups = new Map<string, { bin: string; files: string[] }>();
		const nodeTestFiles: string[] = [];

		for (const testFile of relatedTests) {
			const detected = detectTestRunner(cwd, testFile);
			if (detected.kind === "vitest" && detected.vitestBin) {
				const pkgJson = findNearestFileUpward(dirname(testFile), cwd, "package.json");
				const runCwd = pkgJson ? dirname(pkgJson) : resolve(cwd);
				const group = vitestGroups.get(runCwd) ?? { bin: detected.vitestBin, files: [] };
				group.files.push(testFile);
				vitestGroups.set(runCwd, group);
			} else {
				nodeTestFiles.push(testFile);
			}
		}

		for (const [runCwd, group] of vitestGroups) {
			const relFiles = group.files.map((f) => relative(runCwd, f).replace(/\\/g, "/"));
			checks.push({
				name: `vitest (${relFiles.join(", ")})`,
				kind: "vitest",
				command: process.execPath,
				args: [group.bin, "run", ...relFiles],
				cwd: runCwd,
				timeoutMs: config.timeoutMs,
			});
		}

		if (nodeTestFiles.length > 0) {
			const relFiles = nodeTestFiles.map((f) => relative(cwd, f).replace(/\\/g, "/"));
			checks.push({
				name: `node:test (${relFiles.join(", ")})`,
				kind: "node-test",
				command: process.execPath,
				args: ["--test", ...nodeTestFiles],
				cwd: resolve(cwd),
				timeoutMs: config.timeoutMs,
			});
		}
	}

	// 3. Custom checks from .pi/harness.json
	for (const custom of config.customChecks) {
		if (!matchesCustomCheckPatterns(custom, dirtyFiles)) continue;
		const checkCwd = custom.cwd
			? isAbsolute(custom.cwd)
				? custom.cwd
				: resolve(cwd, custom.cwd)
			: resolve(cwd);
		checks.push({
			name: custom.name,
			kind: "custom",
			command: custom.command,
			args: custom.args ? [...custom.args] : [],
			cwd: checkCwd,
			timeoutMs: custom.timeoutMs ?? config.timeoutMs,
			useShell: process.platform === "win32" && !custom.command.toLowerCase().endsWith(".exe"),
		});
	}

	return checks;
}

interface ExecCheckResult {
	exitCode: number;
	output: string;
	timedOut: boolean;
	aborted: boolean;
}

function killProcessTree(pid: number | undefined): void {
	if (!pid) return;
	if (process.platform === "win32") {
		try {
			const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
				stdio: "ignore",
				windowsHide: true,
			});
			killer.unref();
		} catch {
			try {
				process.kill(pid, "SIGKILL");
			} catch {
				// ignore already exited
			}
		}
		return;
	}

	try {
		process.kill(-pid, "SIGKILL");
	} catch {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// ignore already exited
		}
	}
}

export function executePlannedCheck(
	check: PlannedVerifyCheck,
	signal?: AbortSignal,
): Promise<ExecCheckResult> {
	if (signal?.aborted) {
		return Promise.resolve({
			exitCode: 130,
			output: "",
			timedOut: false,
			aborted: true,
		});
	}

	return new Promise<ExecCheckResult>((resolveResult) => {
		const child = spawn(check.command, check.args, {
			cwd: check.cwd,
			stdio: ["ignore", "pipe", "pipe"],
			shell: check.useShell ?? false,
			detached: process.platform !== "win32",
			windowsHide: true,
			env: {
				...process.env,
				FORCE_COLOR: "0",
				NO_COLOR: "1",
				CI: "true",
			},
		});

		const chunks: Buffer[] = [];
		let capturedBytes = 0;
		let timedOut = false;
		let aborted = false;
		let finished = false;

		const appendChunk = (chunk: Buffer) => {
			if (capturedBytes >= MAX_CAPTURE_BYTES) return;
			const remaining = MAX_CAPTURE_BYTES - capturedBytes;
			if (chunk.length <= remaining) {
				chunks.push(chunk);
				capturedBytes += chunk.length;
			} else {
				chunks.push(chunk.subarray(0, remaining));
				capturedBytes += remaining;
			}
		};

		child.stdout?.on("data", appendChunk);
		child.stderr?.on("data", appendChunk);

		const finish = (exitCode: number, extraError?: string) => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			const output =
				Buffer.concat(chunks).toString("utf8") +
				(extraError ? `\n${extraError}` : "");
			resolveResult({
				exitCode,
				output,
				timedOut,
				aborted,
			});
		};

		const onAbort = () => {
			aborted = true;
			killProcessTree(child.pid);
			finish(130);
		};

		signal?.addEventListener("abort", onAbort, { once: true });

		const timer = setTimeout(() => {
			timedOut = true;
			killProcessTree(child.pid);
			finish(124, `Check "${check.name}" timed out after ${check.timeoutMs}ms`);
		}, check.timeoutMs);

		child.on("error", (err) => {
			finish(1, `Failed to execute "${check.command}": ${err.message}`);
		});

		child.on("close", (code) => {
			finish(code ?? (timedOut ? 124 : aborted ? 130 : 1));
		});
	});
}

export async function runIncrementalVerification(
	input: RunIncrementalVerificationInput,
): Promise<VerifyRunResult> {
	const startedAt = Date.now();
	const planned = planIncrementalChecks(input.cwd, input.dirtyFiles, input.config);
	if (planned.length === 0) {
		return {
			passed: true,
			aborted: false,
			checksRun: 0,
			durationMs: Date.now() - startedAt,
			failedChecks: [],
			failures: [],
		};
	}

	const failedChecks: VerifyCheckSummary[] = [];
	const failures: ParsedCheckFailure[] = [];

	for (const check of planned) {
		if (input.signal?.aborted) {
			return {
				passed: false,
				aborted: true,
				checksRun: failedChecks.length,
				durationMs: Date.now() - startedAt,
				failedChecks,
				failures,
			};
		}

		const execResult = await executePlannedCheck(check, input.signal);
		if (execResult.aborted) {
			return {
				passed: false,
				aborted: true,
				checksRun: failedChecks.length,
				durationMs: Date.now() - startedAt,
				failedChecks,
				failures,
			};
		}

		if (execResult.exitCode !== 0) {
			const diagnostics = parseCheckDiagnostics(
				execResult.output,
				check.kind,
				input.cwd,
				check.cwd,
			);
			failedChecks.push({
				name: check.name,
				exitCode: execResult.exitCode,
				errorCount: Math.max(1, diagnostics.length),
			});
			failures.push({
				name: check.name,
				kind: check.kind,
				exitCode: execResult.exitCode,
				timedOut: execResult.timedOut,
				diagnostics,
			});
		}
	}

	return {
		passed: failedChecks.length === 0,
		aborted: false,
		checksRun: planned.length,
		durationMs: Date.now() - startedAt,
		failedChecks,
		failures,
	};
}
