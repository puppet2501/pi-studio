import type {
	ActiveToolExecutionSnapshot,
	ToolCall,
	ToolResultMessage,
} from "@pi-studio/shared";
import {
	AlertTriangle,
	CheckCircle2,
	ChevronDown,
	ChevronRight,
	Clock,
	Loader2,
	Terminal,
	Wrench,
} from "lucide-react";
import { useState } from "react";

export interface ToolCallCardProps {
	toolCall: ToolCall;
	activeExecution?: ActiveToolExecutionSnapshot;
	isPending: boolean;
	isArgumentsStreaming?: boolean;
	resultMessage?: ToolResultMessage;
}

function formatDuration(durationMs?: number): string | null {
	if (durationMs === undefined) return null;
	if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
	return `${(durationMs / 1000).toFixed(2)}s`;
}

function summarizeArgs(toolName: string, args: Record<string, unknown>): string {
	if (toolName === "bash" || toolName === "powershell") {
		const cmd = typeof args.command === "string" ? args.command : "";
		return cmd.length > 88 ? `${cmd.slice(0, 88)}...` : cmd;
	}
	if (toolName === "read" || toolName === "write" || toolName === "edit") {
		return typeof args.path === "string" ? args.path : "";
	}
	if (toolName === "ls" || toolName === "find" || toolName === "grep") {
		const p = typeof args.path === "string" ? args.path : ".";
		const pat = typeof args.pattern === "string" ? ` (${args.pattern})` : "";
		return `${p}${pat}`;
	}
	const keys = Object.keys(args);
	if (keys.length === 0) return "";
	const raw = JSON.stringify(args);
	return raw.length > 80 ? `${raw.slice(0, 80)}...` : raw;
}

function extractResultText(result?: ToolResultMessage): string {
	if (!result) return "";
	return result.content
		.map((part) => (part.type === "text" ? part.text : `[image:${part.mimeType}]`))
		.join("\n");
}

function extractDiffPatch(result?: ToolResultMessage): string | null {
	if (!result?.details || typeof result.details !== "object") return null;
	const details = result.details as { patch?: unknown; diff?: unknown };
	if (typeof details.patch === "string" && details.patch.trim()) return details.patch;
	if (typeof details.diff === "string" && details.diff.trim()) return details.diff;
	return null;
}

export function ToolCallCard({
	toolCall,
	activeExecution,
	isPending,
	isArgumentsStreaming,
	resultMessage,
}: ToolCallCardProps) {
	const isRunning = Boolean(activeExecution) || (isPending && !resultMessage);
	const isError = Boolean(resultMessage?.isError) || Boolean(toolCall.argumentsError);
	const [expanded, setExpanded] = useState<boolean>(isRunning || isError);

	const argSummary = summarizeArgs(
		toolCall.name,
		(toolCall.arguments ?? {}) as Record<string, unknown>,
	);
	const durationLabel = formatDuration(resultMessage?.durationMs);
	const resultText = extractResultText(resultMessage);
	const diffPatch = extractDiffPatch(resultMessage);
	const liveOutput = activeExecution?.partialOutput ?? "";

	return (
		<div
			className={`my-2 overflow-hidden rounded-xl border transition-colors ${
				isError
					? "border-rose-300 bg-rose-50/60 dark:border-rose-500/35 dark:bg-rose-950/15"
					: isRunning || isArgumentsStreaming
						? "border-indigo-300 bg-indigo-50/50 dark:border-indigo-500/40 dark:bg-indigo-950/15"
						: "border-zinc-200/90 bg-zinc-50/80 dark:border-zinc-800/90 dark:bg-zinc-900/60"
			}`}
		>
			{/* Header row */}
			<button
				type="button"
				onClick={() => setExpanded((prev) => !prev)}
				className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-zinc-100/80 dark:hover:bg-zinc-800/40"
			>
				<div className="flex min-w-0 items-center gap-2">
					{expanded ? (
						<ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500 dark:text-zinc-400" />
					) : (
						<ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500 dark:text-zinc-400" />
					)}

					{toolCall.name === "bash" || toolCall.name === "powershell" ? (
						<Terminal className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
					) : (
						<Wrench className="h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
					)}

					<span className="rounded bg-zinc-200/80 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200">
						{toolCall.name}
					</span>

					{argSummary && (
						<span className="truncate font-mono text-xs text-zinc-600 dark:text-zinc-400">
							{argSummary}
						</span>
					)}
				</div>

				<div className="flex shrink-0 items-center gap-2 text-xs">
					{durationLabel && (
						<span className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-500">
							<Clock className="h-3 w-3" />
							{durationLabel}
						</span>
					)}

					{isArgumentsStreaming ? (
						<span className="inline-flex items-center gap-1 text-[11px] text-indigo-600 dark:text-indigo-300">
							<Loader2 className="h-3.5 w-3.5 animate-spin" />
							生成参数...
						</span>
					) : isRunning ? (
						<span className="inline-flex items-center gap-1 text-[11px] text-indigo-600 dark:text-indigo-300">
							<Loader2 className="h-3.5 w-3.5 animate-spin" />
							执行中...
						</span>
					) : isError ? (
						<span className="inline-flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-400">
							<AlertTriangle className="h-3.5 w-3.5" />
							失败
						</span>
					) : resultMessage ? (
						<span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
							<CheckCircle2 className="h-3.5 w-3.5" />
							完成
						</span>
					) : null}
				</div>
			</button>

			{/* Live streaming output preview even when collapsed */}
			{!expanded && isRunning && liveOutput && (
				<div className="border-t border-zinc-200/80 bg-white/90 px-3 py-2 dark:border-zinc-800/70 dark:bg-zinc-950/80">
					<pre className="max-h-28 overflow-y-auto font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-zinc-700 dark:text-zinc-300">
						{liveOutput}
					</pre>
				</div>
			)}

			{/* Expanded body */}
			{expanded && (
				<div className="space-y-2 border-t border-zinc-200/80 bg-white/85 p-3 text-xs dark:border-zinc-800/80 dark:bg-zinc-950/70">
					<div>
						<div className="mb-1 text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
							调用参数 (Arguments)
						</div>
						<pre className="max-h-48 overflow-auto rounded-lg border border-zinc-200/80 bg-zinc-50 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-zinc-700 dark:border-zinc-800/80 dark:bg-zinc-900/90 dark:text-zinc-300">
							{JSON.stringify(toolCall.arguments ?? {}, null, 2)}
						</pre>
						{toolCall.argumentsError && (
							<p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
								{toolCall.argumentsError}
							</p>
						)}
					</div>

					{/* Live streaming bash/tool output */}
					{isRunning && liveOutput && (
						<div>
							<div className="mb-1 text-[10px] font-semibold tracking-wider text-indigo-600 uppercase dark:text-indigo-400">
								实时输出流 (Streaming Output)
							</div>
							<pre className="max-h-64 overflow-auto rounded-lg border border-indigo-300/70 bg-zinc-50 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-zinc-800 dark:border-indigo-500/30 dark:bg-zinc-950 dark:text-zinc-200">
								{liveOutput}
							</pre>
						</div>
					)}

					{/* Unified Diff view if present */}
					{diffPatch && (
						<div>
							<div className="mb-1 text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
								文件变更对比 (Unified Diff)
							</div>
							<div className="max-h-72 overflow-auto rounded-lg border border-zinc-200 bg-zinc-50 p-2 font-mono text-[11px] leading-5 dark:border-zinc-800 dark:bg-zinc-950">
								{diffPatch.split(/\r?\n/).map((line, idx) => {
									const isAdd = line.startsWith("+") && !line.startsWith("+++");
									const isDel = line.startsWith("-") && !line.startsWith("---");
									const isHunk = line.startsWith("@@");
									return (
										<div
											key={`${idx}-${line.slice(0, 12)}`}
											className={`px-1.5 whitespace-pre ${
												isAdd
													? "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300"
													: isDel
														? "bg-rose-500/15 text-rose-800 dark:text-rose-300"
														: isHunk
															? "text-indigo-600 dark:text-indigo-300"
															: "text-zinc-600 dark:text-zinc-400"
											}`}
										>
											{line || " "}
										</div>
									);
								})}
							</div>
						</div>
					)}

					{/* Finalized output */}
					{resultMessage && resultText && (
						<div>
							<div className="mb-1 text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
								返回结果 (Result)
							</div>
							<pre
								className={`max-h-72 overflow-auto rounded-lg border p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap ${
									resultMessage.isError
										? "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200"
										: "border-zinc-200/80 bg-zinc-50 text-zinc-700 dark:border-zinc-800/80 dark:bg-zinc-900/90 dark:text-zinc-300"
								}`}
							>
								{resultText}
							</pre>
						</div>
					)}
				</div>
			)}
		</div>
	);
}
