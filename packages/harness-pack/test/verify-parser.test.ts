import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearHarnessConfigCache, loadHarnessConfig } from "../src/config.ts";
import {
	formatVerifyFailureFeedback,
	parseTestOrCommandOutput,
	parseTscOutput,
	stripAnsi,
} from "../src/verify/parser.ts";

describe("verify parser and harness config loader", () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		clearHarnessConfigCache();
		while (tempDirs.length > 0) {
			rmSync(tempDirs.pop()!, { recursive: true, force: true });
		}
	});

	it("strips ANSI codes and parses tsc diagnostics cleanly", () => {
		const cwd = process.cwd();
		const raw = [
			"\u001b[31msrc/math.ts(12,7): error TS2322: Type 'string' is not assignable to type 'number'.\u001b[0m",
			"src/app.ts(45,3): error TS2345: Argument of type '{ a: string; }' is not assignable to parameter of type 'Config'.",
			"  Property 'b' is missing in type '{ a: string; }' but required in type 'Config'.",
		].join("\n");

		expect(stripAnsi(raw)).not.toContain("\u001b[");
		const diags = parseTscOutput(raw, cwd);
		expect(diags).toHaveLength(2);
		expect(diags[0]).toMatchObject({
			file: "src/math.ts",
			line: 12,
			column: 7,
			code: "TS2322",
		});
		expect(diags[0].formatted).toBe(
			"src/math.ts:12:7 - TS2322: Type 'string' is not assignable to type 'number'.",
		);
		expect(diags[1].formatted).toContain("Property 'b' is missing");
	});

	it("filters vitest banners and node_modules stack frames while preserving assertion failures", () => {
		const cwd = process.cwd();
		const raw = [
			"> pkg@0.1.0 test",
			"RUN v5.1.2 /workspace",
			"✓ test/ok.test.ts (2 tests) 5ms",
			"FAIL test/math.test.ts > add > adds two numbers",
			"AssertionError: expected 5 to be 4",
			"    at Object.<anonymous> (node_modules/@vitest/runner/dist/index.js:123:45)",
			"    at test/math.test.ts:14:18",
			"Duration 420ms",
		].join("\n");

		const diags = parseTestOrCommandOutput(raw, "vitest", cwd);
		expect(diags.length).toBeGreaterThanOrEqual(1);
		const joined = diags.map((d) => d.formatted).join("\n");
		expect(joined).toContain("FAIL test/math.test.ts");
		expect(joined).toContain("AssertionError: expected 5 to be 4");
		expect(joined).not.toContain("node_modules");
		expect(joined).not.toContain("RUN v5.1.2");
	});

	it("enforces maxDiagnostics and maxFeedbackTokens caps", () => {
		const diagnostics = Array.from({ length: 30 }, (_, i) => ({
			file: "src/big.ts",
			line: i + 1,
			column: 1,
			code: "TS2322",
			message: `Very detailed diagnostic error message #${i} ${"x".repeat(120)}`,
			formatted: `src/big.ts:${i + 1}:1 - TS2322: Very detailed diagnostic error message #${i} ${"x".repeat(120)}`,
		}));

		const feedback = formatVerifyFailureFeedback({
			attempt: 1,
			maxAttempts: 3,
			checkedFiles: ["src/big.ts"],
			failures: [
				{
					name: "tsc (.)",
					kind: "tsc",
					exitCode: 2,
					diagnostics,
				},
			],
			maxDiagnostics: 15,
			maxFeedbackTokens: 400,
		});

		// Hard token cap: <= 400 * 4 = 1600 chars
		expect(feedback.length).toBeLessThanOrEqual(400 * 4);
		expect(feedback).toContain("Auto-Verify Gate");
	});

	it("loads valid .pi/harness.json and safely falls back on invalid schema", () => {
		const dir = mkdtempSync(join(tmpdir(), "harness-cfg-"));
		tempDirs.push(dir);
		mkdirSync(join(dir, ".pi"), { recursive: true });

		writeFileSync(
			join(dir, ".pi", "harness.json"),
			JSON.stringify({
				gc: { keepRecentTurns: 4, minColdReclaimTokens: 200 },
				verify: {
					maxAttempts: 2,
					timeoutMs: 15_000,
					customChecks: [{ name: "lint", command: "echo", args: ["ok"] }],
				},
			}),
			"utf8",
		);

		const loaded = loadHarnessConfig(dir);
		expect(loaded.loadedFromFile).toBe(true);
		expect(loaded.warnings).toHaveLength(0);
		expect(loaded.config.gc.keepRecentTurns).toBe(4);
		expect(loaded.config.verify.maxAttempts).toBe(2);
		expect(loaded.config.verify.customChecks).toHaveLength(1);

		// Write invalid config (unknown key / wrong type)
		clearHarnessConfigCache();
		writeFileSync(
			join(dir, ".pi", "harness.json"),
			JSON.stringify({ verify: { maxAttempts: "three" } }),
			"utf8",
		);
		const fallback = loadHarnessConfig(dir);
		expect(fallback.loadedFromFile).toBe(false);
		expect(fallback.warnings.length).toBeGreaterThan(0);
		expect(fallback.config.verify.maxAttempts).toBe(3);
	});
});
