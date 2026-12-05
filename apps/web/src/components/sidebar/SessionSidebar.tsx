import type { SessionTreeNode } from "@pi-studio/shared";
import { GitFork, History, MessageSquare, Plus, RefreshCw } from "lucide-react";
import { useMemo } from "react";
import { useStudioStore } from "../../store/studio-store.ts";

function countTreeNodes(nodes: SessionTreeNode[]): number {
	let count = 0;
	for (const node of nodes) {
		count += 1 + countTreeNodes(node.children);
	}
	return count;
}

function formatTime(value: string | Date): string {
	const d = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(d.getTime())) return "";
	return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function SessionSidebar() {
	const sessionId = useStudioStore((s) => s.sessionId);
	const sessionName = useStudioStore((s) => s.sessionName);
	const sessionsList = useStudioStore((s) => s.sessionsList);
	const tree = useStudioStore((s) => s.tree);
	const leafId = useStudioStore((s) => s.leafId);
	const isStreaming = useStudioStore((s) => s.isStreaming);
	const sendCommand = useStudioStore((s) => s.sendCommand);

	const totalNodes = useMemo(() => countTreeNodes(tree), [tree]);

	return (
		<aside className="flex h-full w-72 shrink-0 flex-col border-r border-zinc-200/90 bg-white/75 dark:border-zinc-800/80 dark:bg-zinc-950/70">
			{/* Active Session Summary */}
			<div className="border-b border-zinc-200/80 p-3 dark:border-zinc-800/80">
				<div className="flex items-center justify-between">
					<span className="text-[11px] font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
						当前会话
					</span>
					<button
						type="button"
						disabled={isStreaming}
						onClick={() => void sendCommand({ type: "new_session" })}
						className="inline-flex items-center gap-1 rounded-md bg-indigo-500/10 px-2 py-1 text-[11px] font-medium text-indigo-600 hover:bg-indigo-500/20 disabled:opacity-50 dark:bg-indigo-500/15 dark:text-indigo-300 dark:hover:bg-indigo-500/25"
					>
						<Plus className="h-3 w-3" />
						新建
					</button>
				</div>

				<div className="mt-2 rounded-xl border border-zinc-200/90 bg-zinc-50/90 p-2.5 text-xs dark:border-zinc-800/90 dark:bg-zinc-900/60">
					<div className="truncate font-medium text-zinc-800 dark:text-zinc-200">
						{sessionName || `Session ${sessionId.slice(0, 8) || "..."}`}
					</div>
					<div className="mt-1.5 flex items-center justify-between text-[11px] text-zinc-500">
						<span className="inline-flex items-center gap-1">
							<GitFork className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
							树节点: {totalNodes}
						</span>
						<span className="font-mono">
							leaf: {leafId ? leafId.slice(0, 8) : "root"}
						</span>
					</div>
				</div>
			</div>

			{/* Historical Sessions List */}
			<div className="flex min-h-0 flex-1 flex-col p-3">
				<div className="mb-2 flex items-center justify-between">
					<span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
						<History className="h-3.5 w-3.5" />
						已持久化会话 ({sessionsList.length})
					</span>
					<button
						type="button"
						onClick={() => void sendCommand({ type: "list_sessions" })}
						title="刷新会话列表"
						className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:text-zinc-500 dark:hover:bg-zinc-900 dark:hover:text-zinc-300"
					>
						<RefreshCw className="h-3 w-3" />
					</button>
				</div>

				<div className="flex-1 space-y-1.5 overflow-y-auto pr-1">
					{sessionsList.length === 0 ? (
						<div className="rounded-xl border border-dashed border-zinc-200 p-3 text-center text-[11px] leading-relaxed text-zinc-500 dark:border-zinc-800/80">
							发送首条消息后，会话将以 Append-only JSONL 自动落盘并显示在此处。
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
									className={`w-full rounded-xl border p-2.5 text-left text-xs transition ${
										isActive
											? "border-indigo-500/40 bg-indigo-50/90 text-zinc-900 dark:border-indigo-500/40 dark:bg-indigo-500/10 dark:text-zinc-100"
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
									<div className="mt-1 flex items-center gap-2 text-[10px] text-zinc-500">
										<span className="inline-flex items-center gap-1">
											<MessageSquare className="h-2.5 w-2.5" />
											{item.messageCount} 条消息
										</span>
										<span className="font-mono">{item.id.slice(0, 8)}</span>
									</div>
								</button>
							);
						})
					)}
				</div>

				{/* M2 DAG Tree Roadmap Slot */}
				<div className="mt-3 rounded-xl border border-zinc-200/90 bg-zinc-50/80 p-2.5 text-[11px] text-zinc-600 dark:border-zinc-800/80 dark:bg-zinc-900/30 dark:text-zinc-400">
					<div className="font-medium text-zinc-800 dark:text-zinc-300">交互式 DAG 会话树</div>
					<p className="mt-0.5 text-[10px] leading-relaxed text-zinc-500">
						当前已实时同步{" "}
						<span className="font-mono text-zinc-800 dark:text-zinc-300">{totalNodes}</span>{" "}
						个树节点；里程碑 2 将在此处渲染 @xyflow/react 可视化分叉画布。
					</p>
				</div>
			</div>
		</aside>
	);
}
