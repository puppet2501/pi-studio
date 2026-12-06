import {
	ChevronDown,
	ChevronRight,
	ChevronsLeft,
	ChevronsRight,
	GitFork,
	History,
	MessageSquare,
	Plus,
	RefreshCw,
} from "lucide-react";
import { useState } from "react";
import { useStudioStore } from "../../store/studio-store.ts";
import { SessionTreeFlow } from "../tree/SessionTreeFlow.tsx";

function formatTime(value: string | Date): string {
	const d = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(d.getTime())) return "";
	return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function SessionSidebar() {
	const sessionId = useStudioStore((s) => s.sessionId);
	const sessionName = useStudioStore((s) => s.sessionName);
	const sessionsList = useStudioStore((s) => s.sessionsList);
	const isStreaming = useStudioStore((s) => s.isStreaming);
	const leftSidebarWide = useStudioStore((s) => s.leftSidebarWide);
	const toggleLeftSidebarWide = useStudioStore((s) => s.toggleLeftSidebarWide);
	const sendCommand = useStudioStore((s) => s.sendCommand);

	const [sessionsExpanded, setSessionsExpanded] = useState(true);

	return (
		<aside
			className={`flex h-full shrink-0 flex-col border-r border-zinc-200/90 bg-white/80 transition-[width] duration-200 dark:border-zinc-800/80 dark:bg-zinc-950/80 ${
				leftSidebarWide ? "w-[500px]" : "w-88"
			}`}
		>
			{/* Top Header: Active Session + New Session + Width Toggle */}
			<div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-200/80 px-3 py-2.5 dark:border-zinc-800/80">
				<div className="min-w-0">
					<div className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
						{sessionName || `Session ${sessionId.slice(0, 8) || "..."}`}
					</div>
					<div className="font-mono text-[10px] text-zinc-500">
						ID: {sessionId ? sessionId.slice(0, 12) : "initializing"}
					</div>
				</div>

				<div className="flex shrink-0 items-center gap-1.5">
					<button
						type="button"
						disabled={isStreaming}
						onClick={() => void sendCommand({ type: "new_session" })}
						className="inline-flex items-center gap-1 rounded-lg bg-indigo-500/10 px-2.5 py-1 text-[11px] font-medium text-indigo-600 ring-1 ring-indigo-500/25 transition hover:bg-indigo-500/20 disabled:opacity-50 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-500/30 dark:hover:bg-indigo-500/25"
					>
						<Plus className="h-3 w-3" />
						<span>新建</span>
					</button>

					<button
						type="button"
						onClick={toggleLeftSidebarWide}
						title={leftSidebarWide ? "恢复标准侧栏宽度" : "拓宽会话树画布"}
						className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-200"
					>
						{leftSidebarWide ? (
							<ChevronsLeft className="h-3.5 w-3.5" />
						) : (
							<ChevronsRight className="h-3.5 w-3.5" />
						)}
					</button>
				</div>
			</div>

			{/* Collapsible Historical Sessions Section */}
			<div className="shrink-0 border-b border-zinc-200/80 dark:border-zinc-800/80">
				<div className="flex items-center justify-between px-3 py-2">
					<button
						type="button"
						onClick={() => setSessionsExpanded((prev) => !prev)}
						className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
					>
						{sessionsExpanded ? (
							<ChevronDown className="h-3.5 w-3.5" />
						) : (
							<ChevronRight className="h-3.5 w-3.5" />
						)}
						<History className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
						<span>历史会话 ({sessionsList.length})</span>
					</button>

					<button
						type="button"
						onClick={() => void sendCommand({ type: "list_sessions" })}
						title="刷新会话列表"
						className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:text-zinc-500 dark:hover:bg-zinc-900 dark:hover:text-zinc-300"
					>
						<RefreshCw className="h-3 w-3" />
					</button>
				</div>

				{sessionsExpanded && (
					<div className="max-h-44 space-y-1.5 overflow-y-auto px-3 pb-2.5">
						{sessionsList.length === 0 ? (
							<div className="rounded-xl border border-dashed border-zinc-200 px-3 py-2.5 text-center text-[11px] leading-relaxed text-zinc-500 dark:border-zinc-800/80">
								发送首条消息后，会话将以 Append-only JSONL 自动落盘。
							</div>
						) : (
							sessionsList.map((item) => {
								const isActive = item.id === sessionId;
								return (
									<button
										key={item.path}
										type="button"
										disabled={isActive || isStreaming}
										onClick={() =>
											void sendCommand({
												type: "switch_session",
												sessionPath: item.path,
											})
										}
										className={`w-full rounded-xl border px-2.5 py-2 text-left text-xs transition ${
											isActive
												? "border-indigo-500/45 bg-indigo-50/90 text-zinc-900 dark:border-indigo-500/45 dark:bg-indigo-500/10 dark:text-zinc-100"
												: "border-zinc-200/80 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50 dark:border-zinc-800/70 dark:bg-zinc-900/40 dark:text-zinc-300 dark:hover:border-zinc-700 dark:hover:bg-zinc-900/80"
										} disabled:cursor-default`}
									>
										<div className="flex items-center justify-between gap-2">
											<span className="truncate font-medium">
												{item.name || item.firstMessage || `Session ${item.id.slice(0, 8)}`}
											</span>
											<span className="shrink-0 text-[10px] text-zinc-400 dark:text-zinc-500">
												{formatTime(item.modified)}
											</span>
										</div>
										<div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-zinc-500">
											<span className="inline-flex items-center gap-2">
												<span className="inline-flex items-center gap-1">
													<MessageSquare className="h-2.5 w-2.5" />
													{item.messageCount} 条
												</span>
												{item.parentSessionPath && (
													<span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/10 px-1 py-0.5 text-[9px] text-emerald-700 dark:text-emerald-300">
														<GitFork className="h-2.5 w-2.5" />
														Fork
													</span>
												)}
											</span>
											<span className="font-mono">#{item.id.slice(0, 8)}</span>
										</div>
									</button>
								);
							})
						)}
					</div>
				)}
			</div>

			{/* Interactive DAG Session Tree Canvas */}
			<SessionTreeFlow />
		</aside>
	);
}
