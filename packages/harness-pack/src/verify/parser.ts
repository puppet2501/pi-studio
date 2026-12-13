import { isAbsolute, relative, resolve } from "node:path";

export type VerifyCheckKind = "tsc" | "vitest" | "node-test" | "custom";

export interface ParsedDiagnostic {
	file?: string;
	line?: number;
	column?: number;
	code?: string;
	message: string;
	formatted: string;
}

export interface ParsedCheckFailure {
	name: string;
	kind: VerifyCheckKind;
	exitCode: number;
	timedOut?: boolean;
	diagnostics: ParsedDiagnostic[];
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: strip ANSI escape codes
const ANSI_PATTERN = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;

export function stripAnsi(input: string): string {
	return input.replace(ANSI_PATTERN, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function normalizeDisplayPath(
	rawPath: string,
	displayCwd: string,
	resolveBaseCwd: string = displayCwd,
): string {
	const cleaned = rawPath.trim().replace(/^file:\/+/, (match) =>
		process.platform === "win32" && /^file:\/\/\/[A-Za-z]:/.test(rawPath)
			? ""
			: match.replace("file://", ""),
	);
	const resolvedPath = isAbsolute(cleaned)
		? resolve(cleaned)
		: resolve(resolveBaseCwd, cleaned);
	const rel = relative(displayCwd, resolvedPath);
	if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
		return rel.replace(/\\/g, "/");
	}
	return cleaned.replace(/\\/g, "/");
}

function isNoiseLine(trimmed: string): boolean {
	if (!trimmed) return true;
	if (/^>\s+\S+@/.test(trimmed)) return true; // npm/pnpm script header
	if (/^RUN\s+v\d+/i.test(trimmed)) return true; // vitest header
	if (/^(?:✓|√)\s+/.test(trimmed)) return true; // passing test line
	if (/^(?:Start at|Duration|Transform|Setup|Collect|Tests|Environment)\b/.test(trimmed)) {
		return true;
	}
	if (/node_modules[\\/]/.test(trimmed) && /^\s*at\s+/.test(trimmed)) return true;
	if (/node:internal\//.test(trimmed)) return true;
	if (/^[-─═⎯]+$/.test(trimmed)) return true;
	return false;
}

const TSC_PAREN_RE = /^(.+?)\((\d+),(\d+)\):\s+(?:error|warning)\s+(TS\d+):\s+(.+)$/;
const TSC_COLON_RE = /^(.+?):(\d+):(\d+)\s+-\s+(?:error|warning)\s+(TS\d+):\s+(.+)$/;

export function parseTscOutput(
	rawOutput: string,
	cwd: string,
	resolveBaseCwd: string = cwd,
): ParsedDiagnostic[] {
	const clean = stripAnsi(rawOutput);
	const lines = clean.split("\n");
	const diagnostics: ParsedDiagnostic[] = [];

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const match = TSC_PAREN_RE.exec(line) ?? TSC_COLON_RE.exec(line);
		if (!match) continue;

		const [, rawFile, rawLine, rawCol, code, firstMessage] = match;
		const file = normalizeDisplayPath(rawFile, cwd, resolveBaseCwd);
		const lineNum = Number.parseInt(rawLine, 10);
		const colNum = Number.parseInt(rawCol, 10);

		const detailParts = [firstMessage.trim()];
		let contCount = 0;
		while (i + 1 < lines.length && contCount < 2 && /^\s{2,}\S/.test(lines[i + 1])) {
			const nextLine = lines[i + 1].trim();
			if (TSC_PAREN_RE.test(nextLine) || TSC_COLON_RE.test(nextLine)) {
				break;
			}
			detailParts.push(nextLine);
			i += 1;
			contCount += 1;
		}

		const message = detailParts.join(" | ");
		diagnostics.push({
			file,
			line: lineNum,
			column: colNum,
			code,
			message,
			formatted: `${file}:${lineNum}:${colNum} - ${code}: ${message}`,
		});
	}

	if (diagnostics.length === 0) {
		// Fallback for global TS errors like `error TS5023: Unknown compiler option...`
		for (const line of lines) {
			const trimmed = line.trim();
			const globalMatch = /^(?:error|warning)\s+(TS\d+):\s+(.+)$/.exec(trimmed);
			if (globalMatch) {
				diagnostics.push({
					code: globalMatch[1],
					message: globalMatch[2].trim(),
					formatted: `${globalMatch[1]}: ${globalMatch[2].trim()}`,
				});
			}
		}
	}

	return diagnostics;
}

const STACK_LOC_RE = /\(?([A-Za-z]:\\[^():\s]+|\/[^():\s]+|[^():\s]+\.[cm]?[jt]sx?):(\d+):(\d+)\)?/;

export function parseTestOrCommandOutput(
	rawOutput: string,
	kind: Exclude<VerifyCheckKind, "tsc">,
	cwd: string,
): ParsedDiagnostic[] {
	const clean = stripAnsi(rawOutput);
	const lines = clean.split("\n");
	const diagnostics: ParsedDiagnostic[] = [];
	const seen = new Set<string>();

	const pushDiag = (diag: ParsedDiagnostic) => {
		if (!seen.has(diag.formatted)) {
			seen.add(diag.formatted);
			diagnostics.push(diag);
		}
	};

	for (let i = 0; i < lines.length; i++) {
		const trimmed = lines[i].trim();
		if (isNoiseLine(trimmed)) continue;

		if (kind === "vitest") {
			if (
				/^FAIL\s+/.test(trimmed) ||
				/^(?:×|✕|❯)\s+/.test(trimmed) ||
				/^(?:AssertionError|TypeError|ReferenceError|RangeError|SyntaxError|Error):/.test(trimmed) ||
				/^(?:Expected|Received|-\s+Expected|\+\s+Received)/.test(trimmed)
			) {
				let message = trimmed;
				// Attach immediately following assertion error or user-code frame if present
				if (/^(?:FAIL|×|✕)\s+/.test(trimmed) && i + 1 < lines.length) {
					const nextTrimmed = lines[i + 1].trim();
					if (
						nextTrimmed &&
						!isNoiseLine(nextTrimmed) &&
						/(?:Error|expected|received|→)/i.test(nextTrimmed)
					) {
						message = `${trimmed} -> ${nextTrimmed}`;
						i += 1;
					}
				}
				const locMatch = STACK_LOC_RE.exec(message);
				if (locMatch && !locMatch[1].includes("node_modules")) {
					const file = normalizeDisplayPath(locMatch[1], cwd);
					const lineNum = Number.parseInt(locMatch[2], 10);
					const colNum = Number.parseInt(locMatch[3], 10);
					pushDiag({
						file,
						line: lineNum,
						column: colNum,
						message,
						formatted: `${file}:${lineNum}:${colNum} - ${message}`,
					});
				} else {
					pushDiag({ message, formatted: message });
				}
				continue;
			}
		}

		if (kind === "node-test") {
			if (
				/^(?:✖|not ok)\s+/.test(trimmed) ||
				/^(?:AssertionError|TypeError|ReferenceError|Error)\b/.test(trimmed) ||
				/^(?:actual|expected|operator|code):/.test(trimmed)
			) {
				pushDiag({ message: trimmed, formatted: trimmed });
				continue;
			}
		}

		// User-code stack frame or explicit error line for custom/fallback
		if (
			/(?:error|failed|exception|assert)/i.test(trimmed) &&
			!trimmed.includes("node_modules")
		) {
			const locMatch = STACK_LOC_RE.exec(trimmed);
			if (locMatch && !locMatch[1].includes("node_modules")) {
				const file = normalizeDisplayPath(locMatch[1], cwd);
				const lineNum = Number.parseInt(locMatch[2], 10);
				const colNum = Number.parseInt(locMatch[3], 10);
				pushDiag({
					file,
					line: lineNum,
					column: colNum,
					message: trimmed,
					formatted: `${file}:${lineNum}:${colNum} - ${trimmed}`,
				});
			} else {
				pushDiag({ message: trimmed, formatted: trimmed });
			}
		}
	}

	if (diagnostics.length === 0) {
		const fallbackLines = lines
			.map((l) => l.trim())
			.filter((l) => !isNoiseLine(l))
			.slice(-8);
		for (const line of fallbackLines) {
			pushDiag({ message: line, formatted: line });
		}
	}

	return diagnostics;
}

export function parseCheckDiagnostics(
	rawOutput: string,
	kind: VerifyCheckKind,
	cwd: string,
	resolveBaseCwd: string = cwd,
): ParsedDiagnostic[] {
	if (kind === "tsc") {
		const tscDiags = parseTscOutput(rawOutput, cwd, resolveBaseCwd);
		if (tscDiags.length > 0) return tscDiags;
		return parseTestOrCommandOutput(rawOutput, "custom", cwd);
	}
	return parseTestOrCommandOutput(rawOutput, kind, cwd);
}

export interface FormatVerifyFeedbackInput {
	attempt: number;
	maxAttempts: number;
	checkedFiles: readonly string[];
	failures: readonly ParsedCheckFailure[];
	maxDiagnostics: number;
	maxFeedbackTokens: number;
}

export function formatVerifyFailureFeedback(input: FormatVerifyFeedbackInput): string {
	const {
		attempt,
		maxAttempts,
		checkedFiles,
		failures,
		maxDiagnostics,
		maxFeedbackTokens,
	} = input;

	const headerLines = [
		`[Auto-Verify Gate] Incremental verification failed (attempt ${attempt}/${maxAttempts}).`,
		`Modified files: ${checkedFiles.join(", ")}`,
		`Fix the errors below before finishing your response:`,
		"",
	];

	const bodyLines: string[] = [];
	let emittedDiagnostics = 0;
	let omittedDiagnostics = 0;

	for (const failure of failures) {
		const statusLabel = failure.timedOut
			? `timed out (exit ${failure.exitCode})`
			: `exit ${failure.exitCode}`;
		bodyLines.push(`### Check: ${failure.name} (${statusLabel})`);

		if (failure.diagnostics.length === 0) {
			bodyLines.push("- Command exited with non-zero status (no structured diagnostics captured).");
			bodyLines.push("");
			continue;
		}

		for (const diag of failure.diagnostics) {
			if (emittedDiagnostics >= maxDiagnostics) {
				omittedDiagnostics += 1;
				continue;
			}
			bodyLines.push(`- ${diag.formatted}`);
			emittedDiagnostics += 1;
		}
		bodyLines.push("");
	}

	if (omittedDiagnostics > 0) {
		bodyLines.push(
			`... (${omittedDiagnostics} additional diagnostics omitted to stay within context budget)`,
		);
	}

	const fullText = [...headerLines, ...bodyLines].join("\n").trim();
	const maxChars = Math.max(400, maxFeedbackTokens * 4);
	if (fullText.length <= maxChars) {
		return fullText;
	}

	const suffix = "\n... [Auto-Verify output truncated to token budget]";
	return `${fullText.slice(0, Math.max(0, maxChars - suffix.length)).trimEnd()}${suffix}`;
}
