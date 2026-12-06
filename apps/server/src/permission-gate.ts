import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
	type EditToolInput,
	type ExtensionFactory,
	generateUnifiedPatch,
	isToolCallEventType,
} from "@earendil-works/pi-coding-agent";
import type { ApprovalRequestPayload } from "@pi-studio/shared";

export interface ApprovalDecision {
	approved: boolean;
	feedback?: string;
	terminate?: boolean;
}

interface PendingApprovalEntry {
	payload: ApprovalRequestPayload;
	resolve: (decision: ApprovalDecision) => void;
	cleanup: () => void;
}

export interface ApprovalBrokerCallbacks {
	onRequested?: (approval: ApprovalRequestPayload) => void;
	onResolved?: (requestId: string) => void;
}

export interface ShellRiskAssessment {
	dangerous: boolean;
	reason?: string;
}

const DANGEROUS_SHELL_RULES: ReadonlyArray<{
	pattern: RegExp;
	reason: string;
}> = [
	{
		pattern: /(?:^|[;&|()\s])(?:rm|rmdir|shred|unlink|del|erase|Remove-Item)\b/i,
		reason: "包含文件或目录删除指令",
	},
	{
		pattern: /\bgit\s+(?:reset\s+--hard|clean\b|checkout\s+--|restore\b|branch\s+-D|push\b[^\n]*(?:--force|-f\b))/i,
		reason: "包含不可逆或强制性 Git 变更操作",
	},
	{
		pattern: /(?:^|[;&|()\s])(?:sudo|su|chmod|chown|chgrp|mkfs|fdisk|diskpart|format)\b/i,
		reason: "包含系统权限提升或磁盘级高危操作",
	},
	{
		pattern: /(?:^|[;&|()\s])(?:kill|pkill|killall|taskkill|Stop-Process|shutdown|reboot|poweroff)\b/i,
		reason: "包含进程终止或系统关机重启指令",
	},
	{
		pattern: /\b(?:curl|wget|Invoke-WebRequest|iwr)\b[^\n]*\|\s*(?:sh|bash|zsh|pwsh|powershell|iex|Invoke-Expression)\b/i,
		reason: "包含远程脚本管道直接执行",
	},
	{
		pattern: /\b(?:npm|pnpm|yarn)\s+(?:publish|unpublish)\b/i,
		reason: "包含包注册表发布或撤销操作",
	},
	{
		pattern: /\bsed\s+-i\b/i,
		reason: "包含文件原地修改指令 (sed -i)",
	},
];

/**
 * Evaluates whether a bash/powershell command is potentially destructive or mutating.
 */
export function classifyShellCommandRisk(command: string): ShellRiskAssessment {
	const trimmed = command.trim();
	if (!trimmed) {
		return { dangerous: false };
	}

	for (const rule of DANGEROUS_SHELL_RULES) {
		if (rule.pattern.test(trimmed)) {
			return { dangerous: true, reason: rule.reason };
		}
	}

	// Detect file output redirection (`> file` or `>> file`) after stripping harmless fd redirections (`2>&1`, `>/dev/null`, `> $null`)
	const strippedSafeRedirs = trimmed
		.replace(/\d*>&\d+/g, "")
		.replace(/>>?\s*(?:\/dev\/null|\$null|nul)\b/gi, "")
		// Ignore `=>` arrow functions inside inline scripts (e.g., node -e "() => {}")
		.replace(/=>/g, "")
		// Ignore comparison operators `>=` / `->`
		.replace(/>=|->/g, "");

	if (/(?:^|[^<])>>?\s*\S+/.test(strippedSafeRedirs)) {
		return { dangerous: true, reason: "包含文件重定向写入操作 (> / >>)" };
	}

	return { dangerous: false };
}

function normalizeLf(text: string): string {
	return text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function normalizeFuzzy(text: string): string {
	return text
		.normalize("NFKC")
		.split("\n")
		.map((line) => line.trimEnd())
		.join("\n")
		.replace(/[\u2018\u2019\u201A\u201B]/g, "'")
		.replace(/[\u201C\u201D\u201E\u201F]/g, '"')
		.replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, "-")
		.replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ");
}

function resolveTargetFile(cwd: string, rawPath: string): string {
	const cleaned = rawPath.startsWith("@") ? rawPath.slice(1) : rawPath;
	return resolve(cwd, cleaned);
}

async function readExistingNormalized(absPath: string): Promise<{ existed: boolean; content: string }> {
	try {
		await access(absPath, constants.R_OK);
		const raw = await readFile(absPath, "utf8");
		return { existed: true, content: normalizeLf(raw) };
	} catch {
		return { existed: false, content: "" };
	}
}

export async function computeWritePreviewDiff(
	cwd: string,
	targetPath: string,
	newContent: string,
): Promise<{ existed: boolean; patch: string }> {
	const absPath = resolveTargetFile(cwd, targetPath);
	const { existed, content: oldNormalized } = await readExistingNormalized(absPath);
	const nextNormalized = normalizeLf(newContent);
	const patch = generateUnifiedPatch(targetPath, oldNormalized, nextNormalized, 4);
	return { existed, patch };
}

export async function computeEditPreviewDiff(
	cwd: string,
	targetPath: string,
	edits: EditToolInput["edits"],
): Promise<{ matched: boolean; patch: string }> {
	const absPath = resolveTargetFile(cwd, targetPath);
	const { existed, content: oldNormalized } = await readExistingNormalized(absPath);

	const normalizedEdits = edits.map((e) => ({
		oldText: normalizeLf(e.oldText),
		newText: normalizeLf(e.newText),
	}));

	if (!existed || normalizedEdits.length === 0) {
		const fallbackOld = normalizedEdits.map((e) => e.oldText).join("\n...\n");
		const fallbackNew = normalizedEdits.map((e) => e.newText).join("\n...\n");
		return {
			matched: false,
			patch: generateUnifiedPatch(targetPath, fallbackOld, fallbackNew, 4),
		};
	}

	// Attempt exact LF matches first; fall back to fuzzy normalized view if needed
	let workingBase = oldNormalized;
	const exactMatches = normalizedEdits.map((e) =>
		e.oldText.length > 0 ? workingBase.indexOf(e.oldText) : -1,
	);

	if (exactMatches.some((idx) => idx === -1)) {
		const fuzzyBase = normalizeFuzzy(oldNormalized);
		const fuzzyEdits = normalizedEdits.map((e) => ({
			oldText: normalizeFuzzy(e.oldText),
			newText: e.newText,
		}));
		const fuzzyMatches = fuzzyEdits.map((e) =>
			e.oldText.length > 0 ? fuzzyBase.indexOf(e.oldText) : -1,
		);

		if (fuzzyMatches.some((idx) => idx === -1)) {
			const fallbackOld = normalizedEdits.map((e) => e.oldText).join("\n...\n");
			const fallbackNew = normalizedEdits.map((e) => e.newText).join("\n...\n");
			return {
				matched: false,
				patch: generateUnifiedPatch(targetPath, fallbackOld, fallbackNew, 4),
			};
		}

		workingBase = fuzzyBase;
		const sortedFuzzy = fuzzyEdits
			.map((e, i) => ({
				index: fuzzyMatches[i],
				length: e.oldText.length,
				newText: e.newText,
			}))
			.sort((a, b) => b.index - a.index);

		let nextContent = workingBase;
		for (const item of sortedFuzzy) {
			nextContent =
				nextContent.slice(0, item.index) +
				item.newText +
				nextContent.slice(item.index + item.length);
		}
		return {
			matched: true,
			patch: generateUnifiedPatch(targetPath, workingBase, nextContent, 4),
		};
	}

	const sortedExact = normalizedEdits
		.map((e, i) => ({
			index: exactMatches[i],
			length: e.oldText.length,
			newText: e.newText,
		}))
		.sort((a, b) => b.index - a.index);

	let nextContent = workingBase;
	for (const item of sortedExact) {
		nextContent =
			nextContent.slice(0, item.index) +
			item.newText +
			nextContent.slice(item.index + item.length);
	}

	return {
		matched: true,
		patch: generateUnifiedPatch(targetPath, workingBase, nextContent, 4),
	};
}

/**
 * Coordinates pending Human-in-the-Loop tool approval requests between
 * the Pi Extension `tool_call` hook and connected WebSocket Studio clients.
 */
export class ApprovalBroker {
	private readonly pending = new Map<string, PendingApprovalEntry>();
	private strictWriteProtection = false;
	private callbacks: ApprovalBrokerCallbacks = {};

	setCallbacks(callbacks: ApprovalBrokerCallbacks): void {
		this.callbacks = callbacks;
	}

	isStrictWriteProtection(): boolean {
		return this.strictWriteProtection;
	}

	setStrictWriteProtection(enabled: boolean): void {
		this.strictWriteProtection = enabled;
	}

	getPendingPayloads(): ApprovalRequestPayload[] {
		return Array.from(this.pending.values(), (item) => item.payload);
	}

	requestApproval(
		params: Omit<ApprovalRequestPayload, "requestId" | "createdAt">,
		signal?: AbortSignal,
	): Promise<ApprovalDecision> {
		if (signal?.aborted) {
			return Promise.resolve({
				approved: false,
				terminate: true,
				feedback: "Aborted",
			});
		}

		const requestId = randomUUID();
		const payload: ApprovalRequestPayload = {
			...params,
			requestId,
			createdAt: Date.now(),
		};

		return new Promise<ApprovalDecision>((resolveDecision) => {
			const onAbort = () => {
				this.resolveEntry(requestId, {
					approved: false,
					terminate: true,
					feedback: "Operation aborted",
				});
			};

			const cleanup = () => {
				signal?.removeEventListener("abort", onAbort);
			};

			signal?.addEventListener("abort", onAbort, { once: true });
			this.pending.set(requestId, { payload, resolve: resolveDecision, cleanup });
			this.callbacks.onRequested?.(payload);
		});
	}

	decide(requestId: string, decision: ApprovalDecision): boolean {
		return this.resolveEntry(requestId, decision);
	}

	cancelAll(reason = "Cancelled"): void {
		for (const requestId of Array.from(this.pending.keys())) {
			this.resolveEntry(requestId, {
				approved: false,
				terminate: true,
				feedback: reason,
			});
		}
	}

	private resolveEntry(requestId: string, decision: ApprovalDecision): boolean {
		const entry = this.pending.get(requestId);
		if (!entry) return false;
		this.pending.delete(requestId);
		entry.cleanup();
		this.callbacks.onResolved?.(requestId);
		entry.resolve(decision);
		return true;
	}
}

export function createPermissionGateExtension(broker: ApprovalBroker): ExtensionFactory {
	return (pi) => {
		pi.on("tool_call", async (event, ctx) => {
			if (isToolCallEventType("bash", event) || isToolCallEventType("powershell", event)) {
				const command = event.input.command;
				const risk = classifyShellCommandRisk(command);
				const strict = broker.isStrictWriteProtection();

				if (!risk.dangerous && !strict) {
					return undefined;
				}

				const riskReason = risk.reason ?? "已开启严格命令拦截模式";
				const decision = await broker.requestApproval(
					{
						toolCallId: event.toolCallId,
						toolName: event.toolName,
						summary: risk.dangerous
							? `高危终端命令拦截 (${riskReason})`
							: `严格模式终端命令审批 (${event.toolName})`,
						preview: command,
						previewKind: "command",
						riskReason,
					},
					ctx.signal,
				);

				if (ctx.signal?.aborted) {
					return { block: true, terminate: true, reason: "Operation aborted by user" };
				}
				if (decision.approved) {
					return undefined;
				}
				const trimmedFeedback = decision.feedback?.trim();
				if (decision.terminate) {
					return {
						block: true,
						terminate: true,
						reason: trimmedFeedback
							? `User rejected and stopped run: ${trimmedFeedback}`
							: "Blocked and stopped by user in Web Studio",
					};
				}
				return {
					block: true,
					reason: trimmedFeedback
						? `User rejected: ${trimmedFeedback}`
						: "Blocked by user in Web Studio",
				};
			}

			if (isToolCallEventType("edit", event)) {
				const { patch } = await computeEditPreviewDiff(
					ctx.cwd,
					event.input.path,
					event.input.edits,
				);

				const decision = await broker.requestApproval(
					{
						toolCallId: event.toolCallId,
						toolName: "edit",
						summary: `修改文件: ${event.input.path} (${event.input.edits.length} 处变更)`,
						preview: patch,
						previewKind: "diff",
						targetPath: event.input.path,
					},
					ctx.signal,
				);

				if (ctx.signal?.aborted) {
					return { block: true, terminate: true, reason: "Operation aborted by user" };
				}
				if (decision.approved) {
					return undefined;
				}
				const trimmedFeedback = decision.feedback?.trim();
				if (decision.terminate) {
					return {
						block: true,
						terminate: true,
						reason: trimmedFeedback
							? `User rejected and stopped run: ${trimmedFeedback}`
							: "Blocked and stopped by user in Web Studio",
					};
				}
				return {
					block: true,
					reason: trimmedFeedback
						? `User rejected: ${trimmedFeedback}`
						: "Blocked by user in Web Studio",
				};
			}

			if (isToolCallEventType("write", event)) {
				const { existed, patch } = await computeWritePreviewDiff(
					ctx.cwd,
					event.input.path,
					event.input.content,
				);

				const decision = await broker.requestApproval(
					{
						toolCallId: event.toolCallId,
						toolName: "write",
						summary: `${existed ? "覆写文件" : "新建文件"}: ${event.input.path}`,
						preview: patch,
						previewKind: "diff",
						targetPath: event.input.path,
					},
					ctx.signal,
				);

				if (ctx.signal?.aborted) {
					return { block: true, terminate: true, reason: "Operation aborted by user" };
				}
				if (decision.approved) {
					return undefined;
				}
				const trimmedFeedback = decision.feedback?.trim();
				if (decision.terminate) {
					return {
						block: true,
						terminate: true,
						reason: trimmedFeedback
							? `User rejected and stopped run: ${trimmedFeedback}`
							: "Blocked and stopped by user in Web Studio",
					};
				}
				return {
					block: true,
					reason: trimmedFeedback
						? `User rejected: ${trimmedFeedback}`
						: "Blocked by user in Web Studio",
				};
			}

			return undefined;
		});

		pi.on("session_shutdown", () => {
			broker.cancelAll("Session shutdown");
		});
	};
}
