import type {
	ActiveToolExecutionSnapshot,
	AssistantMessage,
	ThinkingContent,
	ToolResultMessage,
} from "@pi-studio/shared";
import {
	AlertCircle,
	Bot,
	Brain,
	Check,
	ChevronDown,
	ChevronRight,
	Copy,
	Loader2,
} from "lucide-react";
import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ToolCallCard } from "./ToolCallCard.tsx";

export interface AssistantTurnCardProps {
	message: AssistantMessage;
	isLiveStreaming?: boolean;
	activeToolExecutions: Record<string, ActiveToolExecutionSnapshot>;
	pendingToolCallIds: string[];
	toolResultsByCallId: ReadonlyMap<string, ToolResultMessage>;
}

function ThinkingBlock({
	block,
	isActivelyStreaming,
}: {
	block: ThinkingContent;
	isActivelyStreaming: boolean;
}) {
	const [open, setOpen] = useState<boolean>(isActivelyStreaming);

	if (block.redacted) {
		return (
			<div className="my-1.5 flex items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs text-zinc-500 dark:border-zinc-800/80 dark:bg-zinc-900/50 dark:text-zinc-400">
				<Brain className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400" />
				<span>思考过程已按模型安全策略加密省略</span>
			</div>
		);
	}

	const previewLine = block.thinking.trim().split(/\r?\n/).at(-1) ?? "";

	return (
		<div className="my-2 overflow-hidden rounded-xl border border-violet-200/90 bg-violet-50/50 dark:border-violet-500/20 dark:bg-violet-950/10">
			<button
				type="button"
				onClick={() => setOpen((prev) => !prev)}
				className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs text-violet-700 hover:bg-violet-100/60 dark:text-violet-300/90 dark:hover:bg-violet-500/10"
			>
				<div className="flex min-w-0 items-center gap-2">
					{open ? (
						<ChevronDown className="h-3.5 w-3.5 shrink-0" />
					) : (
						<ChevronRight className="h-3.5 w-3.5 shrink-0" />
					)}
					<Brain className="h-3.5 w-3.5 shrink-0 text-violet-600 dark:text-violet-400" />
					<span className="font-medium">
						{isActivelyStreaming ? "正在深度思考..." : "思考过程 (Thinking)"}
					</span>
					{!open && previewLine && (
						<span className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
							{previewLine}
						</span>
					)}
				</div>
				{isActivelyStreaming && (
					<Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-violet-600 dark:text-violet-400" />
				)}
			</button>

			{(open || isActivelyStreaming) && block.thinking && (
				<div className="border-t border-violet-200/70 px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap text-zinc-700 dark:border-violet-500/15 dark:text-zinc-300/90">
					{block.thinking}
				</div>
			)}
		</div>
	);
}

function CodeBlockWithCopy({
	language,
	code,
}: {
	language: string;
	code: string;
}) {
	const [copied, setCopied] = useState(false);

	const handleCopy = () => {
		void navigator.clipboard.writeText(code).then(() => {
			setCopied(true);
			setTimeout(() => setCopied(false), 1600);
		});
	};

	return (
		<div className="my-3 overflow-hidden rounded-xl border border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950">
			<div className="flex items-center justify-between border-b border-zinc-200/90 bg-zinc-100/90 px-3 py-1.5 text-[11px] text-zinc-600 dark:border-zinc-800/80 dark:bg-zinc-900/80 dark:text-zinc-400">
				<span className="font-mono">{language || "text"}</span>
				<button
					type="button"
					onClick={handleCopy}
					className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-zinc-600 hover:bg-zinc-200/80 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
				>
					{copied ? (
						<>
							<Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
							<span className="text-emerald-600 dark:text-emerald-400">已复制</span>
						</>
					) : (
						<>
							<Copy className="h-3 w-3" />
							<span>复制</span>
						</>
					)}
				</button>
			</div>
			<pre className="overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-zinc-800 dark:text-zinc-200">
				<code>{code}</code>
			</pre>
		</div>
	);
}

export function AssistantTurnCard({
	message,
	isLiveStreaming = false,
	activeToolExecutions,
	pendingToolCallIds,
	toolResultsByCallId,
}: AssistantTurnCardProps) {
	const lastBlockIndex = message.content.length - 1;
	const hasAnyContent = message.content.length > 0;

	return (
		<div className="group rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-zinc-800/80 dark:bg-zinc-900/35 dark:shadow-sm">
			{/* Header */}
			<div className="mb-2.5 flex items-center justify-between gap-2">
				<div className="flex items-center gap-2">
					<div className="flex h-6 w-6 items-center justify-center rounded-md bg-indigo-500/10 text-indigo-600 ring-1 ring-indigo-500/25 dark:bg-indigo-500/15 dark:text-indigo-400 dark:ring-indigo-500/30">
						<Bot className="h-3.5 w-3.5" />
					</div>
					<span className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
						Pi Agent
					</span>
					<span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:bg-zinc-800/80 dark:text-zinc-400">
						{message.provider}/{message.model}
					</span>
					{message.thinkingLevel && message.thinkingLevel !== "off" && (
						<span className="rounded bg-violet-500/10 px-1.5 py-0.5 font-mono text-[10px] text-violet-700 dark:text-violet-300">
							thinking:{message.thinkingLevel}
						</span>
					)}
				</div>

				<div className="flex items-center gap-2 text-[11px] text-zinc-500">
					{isLiveStreaming ? (
						<span className="inline-flex items-center gap-1.5 text-indigo-600 dark:text-indigo-300">
							<span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-500 dark:bg-indigo-400" />
							生成中...
						</span>
					) : (
						<>
							{message.usage?.totalTokens > 0 && (
								<span
									title={`Input: ${message.usage.input} | CacheRead: ${message.usage.cacheRead} | CacheWrite: ${message.usage.cacheWrite} | Output: ${message.usage.output}`}
									className="font-mono"
								>
									{message.usage.totalTokens.toLocaleString()} tok
									{message.usage.cacheRead > 0 && (
										<span className="ml-1 text-emerald-600 dark:text-emerald-400/90">
											(⚡
											{Math.round(
												(message.usage.cacheRead /
													Math.max(
														1,
														message.usage.input +
															message.usage.cacheRead +
															message.usage.cacheWrite,
													)) *
													100,
											)}
											% cache)
										</span>
									)}
								</span>
							)}
							{message.durationMs !== undefined && (
								<span className="font-mono">{(message.durationMs / 1000).toFixed(2)}s</span>
							)}
						</>
					)}
				</div>
			</div>

			{/* Empty streaming placeholder before first token */}
			{!hasAnyContent && isLiveStreaming && (
				<div className="flex items-center gap-2 py-2 text-xs text-zinc-500 dark:text-zinc-400">
					<Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600 dark:text-indigo-400" />
					<span>等待模型响应首包...</span>
				</div>
			)}

			{/* Ordered content blocks */}
			<div className="space-y-2">
				{message.content.map((block, idx) => {
					const isLastBlock = idx === lastBlockIndex;

					if (block.type === "thinking") {
						return (
							<ThinkingBlock
								key={`thinking-${idx}`}
								block={block}
								isActivelyStreaming={isLiveStreaming && isLastBlock}
							/>
						);
					}

					if (block.type === "text") {
						return (
							<div
								key={`text-${idx}`}
								className="max-w-none text-sm leading-relaxed text-zinc-800 dark:text-zinc-200"
							>
								<ReactMarkdown
									remarkPlugins={[remarkGfm]}
									components={{
										p: ({ children }) => (
											<p className="my-2 leading-7 text-zinc-800 first:mt-0 last:mb-0 dark:text-zinc-200">
												{children}
											</p>
										),
										ul: ({ children }) => (
											<ul className="my-2 list-disc space-y-1 pl-5 text-zinc-800 dark:text-zinc-200">
												{children}
											</ul>
										),
										ol: ({ children }) => (
											<ol className="my-2 list-decimal space-y-1 pl-5 text-zinc-800 dark:text-zinc-200">
												{children}
											</ol>
										),
										blockquote: ({ children }) => (
											<blockquote className="my-2.5 border-l-2 border-indigo-500/60 bg-zinc-50 py-1.5 pr-3 pl-3.5 text-zinc-600 italic dark:border-indigo-400/60 dark:bg-zinc-900/70 dark:text-zinc-300">
												{children}
											</blockquote>
										),
										a: ({ href, children }) => (
											<a
												href={href}
												target="_blank"
												rel="noreferrer"
												className="text-indigo-600 underline decoration-indigo-500/40 underline-offset-2 hover:text-indigo-500 dark:text-indigo-400 dark:hover:text-indigo-300"
											>
												{children}
											</a>
										),
										h1: ({ children }) => (
											<h1 className="mt-4 mb-2 text-lg font-bold text-zinc-900 dark:text-zinc-100">
												{children}
											</h1>
										),
										h2: ({ children }) => (
											<h2 className="mt-3.5 mb-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
												{children}
											</h2>
										),
										h3: ({ children }) => (
											<h3 className="mt-3 mb-1.5 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
												{children}
											</h3>
										),
										table: ({ children }) => (
											<div className="my-3 overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
												<table className="w-full border-collapse text-left text-xs">
													{children}
												</table>
											</div>
										),
										th: ({ children }) => (
											<th className="border-b border-zinc-200 bg-zinc-100/80 px-3 py-2 font-semibold text-zinc-800 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
												{children}
											</th>
										),
										td: ({ children }) => (
											<td className="border-b border-zinc-200/70 px-3 py-2 text-zinc-700 dark:border-zinc-800/60 dark:text-zinc-300">
												{children}
											</td>
										),
										code: ({ className, children }) => {
											const match = /language-([\w-]+)/.exec(className ?? "");
											const rawText = String(children).replace(/\n$/, "");
											const isBlock = Boolean(match) || rawText.includes("\n");
											if (isBlock) {
												return (
													<CodeBlockWithCopy
														language={match?.[1] ?? ""}
														code={rawText}
													/>
												);
											}
											return (
												<code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[12px] text-indigo-700 ring-1 ring-zinc-200/70 dark:bg-zinc-800/90 dark:text-indigo-200 dark:ring-transparent">
													{children}
												</code>
											);
										},
										pre: ({ children }) => <>{children}</>,
									}}
								>
									{block.text}
								</ReactMarkdown>
								{isLiveStreaming && isLastBlock && (
									<span className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse rounded-sm bg-indigo-500 dark:bg-indigo-400" />
								)}
							</div>
						);
					}

					if (block.type === "toolCall") {
						return (
							<ToolCallCard
								key={block.id || `tool-${idx}`}
								toolCall={block}
								activeExecution={activeToolExecutions[block.id]}
								isPending={pendingToolCallIds.includes(block.id)}
								isArgumentsStreaming={isLiveStreaming && isLastBlock}
								resultMessage={toolResultsByCallId.get(block.id)}
							/>
						);
					}

					return null;
				})}
			</div>

			{/* Error / Abort banner */}
			{(message.stopReason === "error" || message.stopReason === "aborted") && (
				<div
					className={`mt-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
						message.stopReason === "aborted"
							? "border-amber-300/80 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
							: "border-rose-300/80 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200"
					}`}
				>
					<AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
					<span>
						{message.errorMessage ||
							(message.stopReason === "aborted" ? "本次生成已由用户终止" : "模型请求发生错误")}
					</span>
				</div>
			)}
		</div>
	);
}
