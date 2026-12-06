import type { AgentMessage, ToolResultMessage, UserMessage } from "@pi-studio/shared";
import {
	ArrowDown,
	FileCode2,
	FolderTree,
	GitBranch,
	Layers,
	ShieldAlert,
	Sparkles,
	Terminal,
	User,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStudioStore } from "../../store/studio-store.ts";
import { AssistantTurnCard } from "./AssistantTurnCard.tsx";

function extractUserText(msg: UserMessage): string {
	if (typeof msg.content === "string") return msg.content;
	return msg.content
		.map((part) => (part.type === "text" ? part.text : `[图片附件: ${part.mimeType}]`))
		.join("\n");
}

const STARTER_PROMPTS = [
	{
		icon: FileCode2,
		title: "读取项目配置",
		prompt: "读取当前目录下的 package.json 与 pnpm-workspace.yaml，总结项目的子包划分。",
	},
	{
		icon: ShieldAlert,
		title: "测试 Diff 审批网关",
		prompt: "修改或创建文件 .tmp-studio-demo.md，写入一段项目里程碑说明以测试 Unified Diff 审批与打回重做。",
	},
	{
		icon: FolderTree,
		title: "扫描目录与分叉",
		prompt: "查看当前工作区目录结构，并说明前后端模块各自的职责。",
	},
];

export function ChatViewport() {
	const messages = useStudioStore((s) => s.messages);
	const streamingMessage = useStudioStore((s) => s.streamingMessage);
	const activeToolExecutions = useStudioStore((s) => s.activeToolExecutions);
	const pendingToolCallIds = useStudioStore((s) => s.pendingToolCallIds);
	const isStreaming = useStudioStore((s) => s.isStreaming);
	const isCompacting = useStudioStore((s) => s.isCompacting);
	const runtimeMode = useStudioStore((s) => s.runtimeMode);
	const model = useStudioStore((s) => s.model);
	const hasSnapshot = useStudioStore((s) => s.hasSnapshot);
	const sendCommand = useStudioStore((s) => s.sendCommand);

	const scrollContainerRef = useRef<HTMLDivElement | null>(null);
	const [stickToBottom, setStickToBottom] = useState(true);

	const { toolResultsByCallId, claimedToolCallIds } = useMemo(() => {
		const resultMap = new Map<string, ToolResultMessage>();
		const claimed = new Set<string>();

		for (const msg of messages) {
			if (msg.role === "toolResult") {
				resultMap.set(msg.toolCallId, msg);
			}
		}

		for (const msg of messages) {
			if (msg.role === "assistant") {
				for (const block of msg.content) {
					if (block.type === "toolCall") {
						claimed.add(block.id);
					}
				}
			}
		}

		if (streamingMessage?.role === "assistant") {
			for (const block of streamingMessage.content) {
				if (block.type === "toolCall") {
					claimed.add(block.id);
				}
			}
		}

		return { toolResultsByCallId: resultMap, claimedToolCallIds: claimed };
	}, [messages, streamingMessage]);

	const visibleMessages = useMemo(() => {
		return messages.filter((msg) => {
			if (msg.role === "system") return false;
			if (msg.role === "toolResult" && claimedToolCallIds.has(msg.toolCallId)) {
				return false;
			}
			if (msg.role === "custom" && !msg.display) return false;
			return true;
		});
	}, [messages, claimedToolCallIds]);

	const handleScroll = () => {
		const el = scrollContainerRef.current;
		if (!el) return;
		const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
		setStickToBottom(distanceFromBottom < 96);
	};

	const scrollToBottom = () => {
		const el = scrollContainerRef.current;
		if (!el) return;
		el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
		setStickToBottom(true);
	};

	useEffect(() => {
		if (!stickToBottom) return;
		const el = scrollContainerRef.current;
		if (!el) return;
		el.scrollTop = el.scrollHeight;
	}, [visibleMessages, streamingMessage, activeToolExecutions, stickToBottom]);

	const isEmptyConversation = visibleMessages.length === 0 && !streamingMessage;

	return (
		<div className="relative flex-1 overflow-hidden">
			<div
				ref={scrollContainerRef}
				onScroll={handleScroll}
				className="h-full overflow-y-auto px-4 py-6 sm:px-6"
			>
				<div className="mx-auto max-w-4xl space-y-4">
					{!hasSnapshot ? (
						<div className="flex h-64 items-center justify-center text-sm text-zinc-500">
							正在同步会话状态快照...
						</div>
					) : isEmptyConversation ? (
						<div className="py-12">
							<div className="mx-auto max-w-2xl rounded-2xl border border-zinc-200/90 bg-white p-6 text-center shadow-xs dark:border-zinc-800/80 dark:bg-zinc-900/30 dark:shadow-none">
								<div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-500/10 text-indigo-600 ring-1 ring-indigo-500/25 dark:bg-indigo-500/15 dark:text-indigo-400 dark:ring-indigo-500/30">
									<Sparkles className="h-5 w-5" />
								</div>
								<h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
									欢迎使用 Pi Studio 可视化编程工作台
								</h2>
								<p className="mt-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
									当前运行于{" "}
									<span
										className={
											runtimeMode === "real"
												? "font-semibold text-emerald-600 dark:text-emerald-400"
												: "font-semibold text-amber-600 dark:text-amber-300"
										}
									>
										{runtimeMode === "real" ? "REAL 本地真实模型模式" : "DEMO 免 Key 演示模式"}
									</span>
									{model ? `（${model.provider}/${model.name}）` : ""}
									。支持全双工流式思考、并行内置工具调用卡片，以及任意时刻按 F5 刷新无损恢复状态。
								</p>

								<div className="mt-6 grid gap-2.5 text-left sm:grid-cols-3">
									{STARTER_PROMPTS.map((item) => {
										const Icon = item.icon;
										return (
											<button
												key={item.title}
												type="button"
												disabled={isStreaming}
												onClick={() =>
													void sendCommand({ type: "prompt", text: item.prompt })
												}
												className="group flex flex-col justify-between rounded-xl border border-zinc-200/90 bg-zinc-50/70 p-3.5 transition hover:border-indigo-500/40 hover:bg-indigo-50/40 disabled:opacity-50 dark:border-zinc-800/90 dark:bg-zinc-950/70 dark:hover:border-indigo-500/40 dark:hover:bg-zinc-900/80"
											>
												<div>
													<div className="mb-2 inline-flex rounded-lg bg-white p-1.5 text-indigo-600 ring-1 ring-zinc-200/80 group-hover:bg-indigo-500/10 dark:bg-zinc-900 dark:text-indigo-400 dark:ring-transparent dark:group-hover:bg-indigo-500/15">
														<Icon className="h-4 w-4" />
													</div>
													<div className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
														{item.title}
													</div>
													<p className="mt-1 line-clamp-3 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
														{item.prompt}
													</p>
												</div>
											</button>
										);
									})}
								</div>
							</div>
						</div>
					) : (
						<>
							{visibleMessages.map((msg: AgentMessage, index) => {
								if (msg.role === "user") {
									return (
										<div
											key={`user-${msg.timestamp}-${index}`}
											className="flex justify-end"
										>
											<div className="max-w-[85%] rounded-2xl border border-indigo-200 bg-indigo-50/85 px-4 py-3 text-sm leading-relaxed text-zinc-900 shadow-2xs dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-zinc-100 dark:shadow-none">
												<div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-indigo-600 dark:text-indigo-300">
													<User className="h-3 w-3" />
													<span>你</span>
												</div>
												<div className="whitespace-pre-wrap">{extractUserText(msg)}</div>
											</div>
										</div>
									);
								}

								if (msg.role === "assistant") {
									return (
										<AssistantTurnCard
											key={`assistant-${msg.timestamp}-${index}`}
											message={msg}
											activeToolExecutions={activeToolExecutions}
											pendingToolCallIds={pendingToolCallIds}
											toolResultsByCallId={toolResultsByCallId}
										/>
									);
								}

								if (msg.role === "branchSummary") {
									return (
										<div
											key={`branch-${msg.timestamp}-${index}`}
											className="rounded-xl border border-amber-300/70 bg-amber-50/80 p-3.5 text-xs dark:border-amber-500/30 dark:bg-amber-950/15"
										>
											<div className="mb-1.5 flex items-center gap-1.5 font-semibold text-amber-700 dark:text-amber-300">
												<GitBranch className="h-3.5 w-3.5" />
												<span>
													分支回溯摘要
													{msg.fromId ? ` (源自节点 ${msg.fromId.slice(0, 8)})` : ""}
												</span>
											</div>
											<div className="leading-relaxed whitespace-pre-wrap text-zinc-700 dark:text-zinc-300">
												{msg.summary}
											</div>
										</div>
									);
								}

								if (msg.role === "compactionSummary") {
									return (
										<div
											key={`compact-${msg.timestamp}-${index}`}
											className="rounded-xl border border-emerald-300/70 bg-emerald-50/80 p-3.5 text-xs dark:border-emerald-500/30 dark:bg-emerald-950/15"
										>
											<div className="mb-1.5 flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
												<Layers className="h-3.5 w-3.5" />
												<span>
													上下文压缩摘要（压缩前 {msg.tokensBefore.toLocaleString()} tokens）
												</span>
											</div>
											<div className="leading-relaxed whitespace-pre-wrap text-zinc-700 dark:text-zinc-300">
												{msg.summary}
											</div>
										</div>
									);
								}

								if (msg.role === "bashExecution") {
									return (
										<div
											key={`bash-${msg.timestamp}-${index}`}
											className="rounded-xl border border-zinc-200 bg-zinc-900 p-3 font-mono text-xs text-zinc-100 dark:border-zinc-800 dark:bg-zinc-950"
										>
											<div className="mb-1.5 flex items-center gap-1.5 text-amber-400">
												<Terminal className="h-3.5 w-3.5" />
												<span>$ {msg.command}</span>
											</div>
											{msg.output && (
												<pre className="max-h-60 overflow-auto whitespace-pre-wrap text-zinc-200">
													{msg.output}
												</pre>
											)}
										</div>
									);
								}

								if (msg.role === "toolResult") {
									const fallbackText = msg.content
										.map((p) => (p.type === "text" ? p.text : ""))
										.join("\n");
									return (
										<div
											key={`orphan-tool-${msg.toolCallId}-${index}`}
											className="rounded-xl border border-zinc-200 bg-white p-3 text-xs text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-300"
										>
											<div className="mb-1 font-mono font-semibold text-zinc-500 dark:text-zinc-400">
												[{msg.toolName}]
											</div>
											<pre className="max-h-48 overflow-auto font-mono text-[11px] whitespace-pre-wrap">
												{fallbackText}
											</pre>
										</div>
									);
								}

								return null;
							})}

							{/* Live Streaming Assistant Message */}
							{streamingMessage?.role === "assistant" && (
								<AssistantTurnCard
									message={streamingMessage}
									isLiveStreaming
									activeToolExecutions={activeToolExecutions}
									pendingToolCallIds={pendingToolCallIds}
									toolResultsByCallId={toolResultsByCallId}
								/>
							)}

							{/* Compaction in-progress banner */}
							{isCompacting && (
								<div className="flex items-center gap-2 rounded-xl border border-emerald-300/70 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-950/20 dark:text-emerald-300">
									<Layers className="h-4 w-4 animate-pulse" />
									<span>正在执行上下文压缩 (Compaction)...</span>
								</div>
							)}
						</>
					)}
				</div>
			</div>

			{/* Jump to bottom floating pill */}
			{!stickToBottom && (
				<button
					type="button"
					onClick={scrollToBottom}
					className="absolute right-6 bottom-4 inline-flex items-center gap-1.5 rounded-full border border-zinc-300 bg-white/95 px-3 py-1.5 text-xs font-medium text-zinc-800 shadow-lg backdrop-blur transition hover:border-indigo-500/50 hover:text-indigo-600 dark:border-zinc-700 dark:bg-zinc-900/95 dark:text-zinc-200 dark:hover:text-white"
				>
					<ArrowDown className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
					<span>跳至最新流式输出</span>
				</button>
			)}
		</div>
	);
}
