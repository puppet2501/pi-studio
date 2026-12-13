import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_HARNESS_VERIFY_CONFIG } from "../src/config.ts";
import { planIncrementalChecks, runIncrementalVerification } from "../src/verify/runner.ts";
import {
	buildTscTypecheckArgs,
	parseJsoncObject,
	resolveTsconfigsForFile,
	stripJsonCommentsAndTrailingCommas,
} from "../src/verify/tsconfig-resolver.ts";

describe("tsconfig-resolver (alternative tsconfigs & solution-style references)", () => {
	const tempDirs: string[] = [];

	function makeTempDir(prefix: string): string {
		const dir = mkdtempSync(join(tmpdir(), prefix));
		tempDirs.push(dir);
		return dir;
	}

	afterEach(() => {
		while (tempDirs.length > 0) {
			rmSync(tempDirs.pop()!, { recursive: true, force: true });
		}
	});

	it("parses JSONC with comments, trailing commas, and globs containing /*", () => {
		const raw = `\uFEFF{
			// Single-line comment
			"compilerOptions": {
				"strict": true, /* inline block comment */
				"noEmit": true,
			},
			/* Multi-line
			   comment */
			"include": [
				"src/**/*.ts", // glob contains /* inside string!
				"test/**/*.ts",
			],
		}`;

		const stripped = stripJsonCommentsAndTrailingCommas(raw);
		expect(stripped).toContain('"src/**/*.ts"');
		const parsed = parseJsoncObject(raw);
		expect(parsed).not.toBeNull();
		expect(parsed?.include).toEqual(["src/**/*.ts", "test/**/*.ts"]);
		expect(parsed?.compilerOptions?.strict).toBe(true);
	});

	it("finds subpackage tsconfig.build.json when tsconfig.json is absent without climbing to monorepo root", async () => {
		const root = makeTempDir("harness-tsconfig-build-");
		mkdirSync(join(root, "packages/pkg-a/src"), { recursive: true });

		// Repo root has tsconfig.base.json AND a root tsconfig.json
		writeFileSync(
			join(root, "tsconfig.base.json"),
			JSON.stringify({
				compilerOptions: {
					target: "ES2023",
					module: "ESNext",
					moduleResolution: "bundler",
					strict: true,
					skipLibCheck: true,
				},
			}),
			"utf8",
		);
		writeFileSync(
			join(root, "tsconfig.json"),
			JSON.stringify({
				extends: "./tsconfig.base.json",
				include: ["scripts/**/*.ts"],
			}),
			"utf8",
		);

		// Subpackage has package.json + tsconfig.build.json ONLY (no tsconfig.json!)
		writeFileSync(
			join(root, "packages/pkg-a/package.json"),
			JSON.stringify({ name: "@repo/pkg-a", type: "module" }),
			"utf8",
		);
		writeFileSync(
			join(root, "packages/pkg-a/tsconfig.build.json"),
			JSON.stringify({
				extends: "../../tsconfig.base.json",
				compilerOptions: {
					composite: true,
					declaration: true,
					emitDeclarationOnly: true,
					noEmit: false,
					outDir: "./dist",
					rootDir: "./src",
				},
				include: ["src/**/*.ts"],
			}),
			"utf8",
		);

		const dirtyAbs = join(root, "packages/pkg-a/src/index.ts");
		writeFileSync(dirtyAbs, 'export const count: number = "wrong";\n', "utf8");

		const resolved = resolveTsconfigsForFile(dirtyAbs, root);
		expect(resolved).toHaveLength(1);
		expect(resolve(resolved[0].configPath)).toBe(
			resolve(root, "packages/pkg-a/tsconfig.build.json"),
		);

		const planned = planIncrementalChecks(
			root,
			["packages/pkg-a/src/index.ts"],
			{ ...DEFAULT_HARNESS_VERIFY_CONFIG, enableRelatedTests: false },
		);
		expect(planned).toHaveLength(1);
		expect(planned[0].name).toBe("tsc (packages/pkg-a/tsconfig.build.json)");
		expect(planned[0].args).toContain("--noEmit");
		expect(planned[0].args).toContain("--composite");
		expect(planned[0].args).toContain("--emitDeclarationOnly");

		// Run real tsc verification: must catch TS2322 and NOT emit dist/
		const runResult = await runIncrementalVerification({
			cwd: root,
			dirtyFiles: ["packages/pkg-a/src/index.ts"],
			config: { ...DEFAULT_HARNESS_VERIFY_CONFIG, enableRelatedTests: false },
		});
		expect(runResult.passed).toBe(false);
		expect(runResult.checksRun).toBe(1);
		expect(runResult.failures[0].diagnostics[0].code).toBe("TS2322");
		expect(runResult.failures[0].diagnostics[0].file).toBe("packages/pkg-a/src/index.ts");
		expect(existsSync(join(root, "packages/pkg-a/dist"))).toBe(false);
	});

	it("selects matching alternative config among tsconfig.build.json and tsconfig.test.json", () => {
		const root = makeTempDir("harness-tsconfig-multi-alt-");
		mkdirSync(join(root, "packages/lib/src"), { recursive: true });
		mkdirSync(join(root, "packages/lib/test"), { recursive: true });

		writeFileSync(
			join(root, "packages/lib/package.json"),
			JSON.stringify({ name: "@repo/lib" }),
			"utf8",
		);
		writeFileSync(
			join(root, "packages/lib/tsconfig.build.json"),
			JSON.stringify({
				compilerOptions: { strict: true },
				include: ["src/**/*.ts"],
			}),
			"utf8",
		);
		writeFileSync(
			join(root, "packages/lib/tsconfig.test.json"),
			JSON.stringify({
				compilerOptions: { strict: true },
				include: ["test/**/*.ts"],
			}),
			"utf8",
		);

		const srcFile = join(root, "packages/lib/src/math.ts");
		const testFile = join(root, "packages/lib/test/math.test.ts");
		writeFileSync(srcFile, "export const add = (a: number, b: number) => a + b;\n", "utf8");
		writeFileSync(testFile, "export const ok = true;\n", "utf8");

		const forSrc = resolveTsconfigsForFile(srcFile, root);
		expect(forSrc.map((c) => resolve(c.configPath))).toEqual([
			resolve(root, "packages/lib/tsconfig.build.json"),
		]);

		const forTest = resolveTsconfigsForFile(testFile, root);
		expect(forTest.map((c) => resolve(c.configPath))).toEqual([
			resolve(root, "packages/lib/tsconfig.test.json"),
		]);
	});

	it("prefers tsconfig.json without duplicating tsconfig.build.json when tsconfig.json covers the file, and falls back to sibling tsconfig.test.json when excluded", () => {
		const root = makeTempDir("harness-tsconfig-primary-");
		mkdirSync(join(root, "apps/server/src"), { recursive: true });
		mkdirSync(join(root, "apps/server/test"), { recursive: true });

		writeFileSync(
			join(root, "apps/server/tsconfig.json"),
			JSON.stringify({
				compilerOptions: { strict: true, noEmit: true },
				include: ["src/**/*.ts"],
			}),
			"utf8",
		);
		writeFileSync(
			join(root, "apps/server/tsconfig.build.json"),
			JSON.stringify({
				extends: "./tsconfig.json",
				compilerOptions: { noEmit: false, outDir: "./dist" },
				include: ["src/**/*.ts"],
			}),
			"utf8",
		);
		writeFileSync(
			join(root, "apps/server/tsconfig.test.json"),
			JSON.stringify({
				extends: "./tsconfig.json",
				include: ["test/**/*.ts"],
			}),
			"utf8",
		);

		const srcFile = join(root, "apps/server/src/index.ts");
		const testFile = join(root, "apps/server/test/index.test.ts");
		writeFileSync(srcFile, "export const x = 1;\n", "utf8");
		writeFileSync(testFile, "export const y = 2;\n", "utf8");

		expect(resolveTsconfigsForFile(srcFile, root).map((c) => resolve(c.configPath))).toEqual([
			resolve(root, "apps/server/tsconfig.json"),
		]);
		expect(resolveTsconfigsForFile(testFile, root).map((c) => resolve(c.configPath))).toEqual([
			resolve(root, "apps/server/tsconfig.test.json"),
		]);
	});

	it("expands solution-style tsconfig.json references to the exact matching project and catches real TS2322 errors", async () => {
		const root = makeTempDir("harness-solution-style-");
		mkdirSync(join(root, "apps/web/src"), { recursive: true });

		// Solution-style tsconfig.json (Vite / React / Vue standard)
		writeFileSync(
			join(root, "apps/web/tsconfig.json"),
			`{
				// Solution-style root config
				"files": [],
				"references": [
					{ "path": "./tsconfig.app.json" },
					{ "path": "./tsconfig.node.json" },
				],
			}`,
			"utf8",
		);
		writeFileSync(
			join(root, "apps/web/tsconfig.app.json"),
			JSON.stringify({
				compilerOptions: {
					target: "ES2023",
					module: "ESNext",
					moduleResolution: "bundler",
					composite: true,
					strict: true,
					outDir: "./dist-app",
					skipLibCheck: true,
				},
				include: ["src"],
			}),
			"utf8",
		);
		writeFileSync(
			join(root, "apps/web/tsconfig.node.json"),
			JSON.stringify({
				compilerOptions: {
					target: "ES2023",
					module: "ESNext",
					moduleResolution: "bundler",
					composite: true,
					strict: true,
					skipLibCheck: true,
				},
				include: ["vite.config.ts"],
			}),
			"utf8",
		);

		const appFile = join(root, "apps/web/src/App.ts");
		const viteFile = join(root, "apps/web/vite.config.ts");
		writeFileSync(appFile, 'export const title: number = "not-a-number";\n', "utf8");
		writeFileSync(viteFile, "export default { port: 5173 };\n", "utf8");

		// src/App.ts -> resolves ONLY to tsconfig.app.json
		const appResolved = resolveTsconfigsForFile(appFile, root);
		expect(appResolved.map((c) => resolve(c.configPath))).toEqual([
			resolve(root, "apps/web/tsconfig.app.json"),
		]);

		// vite.config.ts -> resolves ONLY to tsconfig.node.json
		const viteResolved = resolveTsconfigsForFile(viteFile, root);
		expect(viteResolved.map((c) => resolve(c.configPath))).toEqual([
			resolve(root, "apps/web/tsconfig.node.json"),
		]);

		// Real tsc run on src/App.ts MUST catch TS2322 (would have silently passed exit 0 on solution tsconfig.json!)
		const runResult = await runIncrementalVerification({
			cwd: root,
			dirtyFiles: ["apps/web/src/App.ts"],
			config: { ...DEFAULT_HARNESS_VERIFY_CONFIG, enableRelatedTests: false },
		});
		expect(runResult.passed).toBe(false);
		expect(runResult.checksRun).toBe(1);
		expect(runResult.failedChecks[0].name).toBe("tsc (apps/web/tsconfig.app.json)");
		expect(runResult.failures[0].diagnostics[0].code).toBe("TS2322");
		expect(existsSync(join(root, "apps/web/dist-app"))).toBe(false);
	});

	it("expands nested monorepo solution-style tsconfig.json when subpackage has no local tsconfig", () => {
		const root = makeTempDir("harness-nested-solution-");
		mkdirSync(join(root, "packages/core/src"), { recursive: true });
		mkdirSync(join(root, "packages/cli/src"), { recursive: true });

		// Root solution-style tsconfig referencing root-level per-package configs
		writeFileSync(
			join(root, "tsconfig.json"),
			JSON.stringify({
				files: [],
				references: [
					{ path: "./tsconfig.solution-inner.json" },
					{ path: "./tsconfig.cli.json" },
				],
			}),
			"utf8",
		);
		writeFileSync(
			join(root, "tsconfig.solution-inner.json"),
			JSON.stringify({
				files: [],
				references: [{ path: "./tsconfig.core.json" }],
			}),
			"utf8",
		);
		writeFileSync(
			join(root, "tsconfig.core.json"),
			JSON.stringify({
				compilerOptions: { strict: true, noEmit: true },
				include: ["packages/core/src/**/*.ts"],
			}),
			"utf8",
		);
		writeFileSync(
			join(root, "tsconfig.cli.json"),
			JSON.stringify({
				compilerOptions: { strict: true, noEmit: true },
				include: ["packages/cli/src/**/*.ts"],
			}),
			"utf8",
		);

		const coreFile = join(root, "packages/core/src/engine.ts");
		writeFileSync(coreFile, "export const v = 1;\n", "utf8");

		const resolved = resolveTsconfigsForFile(coreFile, root);
		expect(resolved.map((c) => resolve(c.configPath))).toEqual([
			resolve(root, "tsconfig.core.json"),
		]);
	});

	it("ignores pure tsconfig.base.json templates with no include/files/references", () => {
		const root = makeTempDir("harness-base-skip-");
		mkdirSync(join(root, "scripts"), { recursive: true });

		writeFileSync(
			join(root, "tsconfig.base.json"),
			JSON.stringify({
				compilerOptions: { strict: true, noEmit: true },
			}),
			"utf8",
		);

		const scriptFile = join(root, "scripts/helper.ts");
		writeFileSync(scriptFile, "export const ok = true;\n", "utf8");

		expect(resolveTsconfigsForFile(scriptFile, root)).toEqual([]);
	});

	it("preserves --incremental true when composite and tsBuildInfoFile are both configured", () => {
		const args = buildTscTypecheckArgs({
			configPath: "/repo/apps/web/tsconfig.app.json",
			configDir: "/repo/apps/web",
			isSolutionStyle: false,
			references: [],
			compilerOptions: {
				composite: true,
				tsBuildInfoFile: "./node_modules/.tmp/tsconfig.app.tsbuildinfo",
			},
			hasUnresolvedExtends: false,
		});
		expect(args).toEqual([
			"--noEmit",
			"--composite",
			"false",
			"--incremental",
			"true",
			"--pretty",
			"false",
			"-p",
			"/repo/apps/web/tsconfig.app.json",
		]);
	});
});
