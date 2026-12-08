import { execFile } from "node:child_process";
import { isAbsolute, relative, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export function normalizeDirtyPath(cwd: string, rawPath: string): string {
	const cleaned = rawPath.trim().replace(/^@/, "").replace(/^["']|["']$/g, "");
	const abs = isAbsolute(cleaned) ? resolve(cleaned) : resolve(cwd, cleaned);
	const rel = relative(cwd, abs);
	if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
		return rel.replace(/\\/g, "/");
	}
	return abs.replace(/\\/g, "/");
}

export function parseGitPorcelainPaths(stdout: string): string[] {
	const paths: string[] = [];
	for (const rawLine of stdout.split(/\r?\n/)) {
		if (rawLine.length < 4) continue;
		const rest = rawLine.slice(3).trim();
		if (!rest) continue;
		// Handle renames: `old/path -> new/path`
		const arrowIdx = rest.lastIndexOf(" -> ");
		const target = arrowIdx >= 0 ? rest.slice(arrowIdx + 4).trim() : rest;
		const unquoted = target.replace(/^"(.*)"$/, "$1");
		if (unquoted) {
			paths.push(unquoted.replace(/\\/g, "/"));
		}
	}
	return paths;
}

export async function snapshotGitDirtyFiles(cwd: string): Promise<Set<string> | null> {
	try {
		const { stdout } = await execFileAsync(
			"git",
			["status", "--porcelain", "-uno"],
			{
				cwd,
				timeout: 3_000,
				windowsHide: true,
			},
		);
		return new Set(parseGitPorcelainPaths(stdout));
	} catch {
		return null;
	}
}

export class DirtyFileTracker {
	private readonly dirtyFiles = new Set<string>();
	private baselineGitDirty: Set<string> | null = null;
	private attemptCount = 0;

	recordFile(cwd: string, rawPath: string): void {
		if (!rawPath || !rawPath.trim()) return;
		this.dirtyFiles.add(normalizeDirtyPath(cwd, rawPath));
	}

	async captureGitBaseline(cwd: string): Promise<void> {
		this.baselineGitDirty = await snapshotGitDirtyFiles(cwd);
	}

	async recordNewlyDirtyGitFiles(cwd: string): Promise<string[]> {
		const current = await snapshotGitDirtyFiles(cwd);
		if (!current) return [];
		const added: string[] = [];
		for (const file of current) {
			if (!this.baselineGitDirty || !this.baselineGitDirty.has(file)) {
				const normalized = normalizeDirtyPath(cwd, file);
				this.dirtyFiles.add(normalized);
				added.push(normalized);
			}
		}
		return added;
	}

	hasDirtyFiles(): boolean {
		return this.dirtyFiles.size > 0;
	}

	getDirtyFiles(): string[] {
		return Array.from(this.dirtyFiles).sort();
	}

	clearDirtyFiles(): void {
		this.dirtyFiles.clear();
	}

	getAttemptCount(): number {
		return this.attemptCount;
	}

	incrementAttempt(): number {
		this.attemptCount += 1;
		return this.attemptCount;
	}

	resetAttempts(): void {
		this.attemptCount = 0;
	}

	resetRun(): void {
		this.dirtyFiles.clear();
		this.attemptCount = 0;
		this.baselineGitDirty = null;
	}
}
