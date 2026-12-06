import {
	Background,
	BackgroundVariant,
	Controls,
	type Edge,
	Handle,
	MarkerType,
	type Node,
	type NodeProps,
	type NodeTypes,
	Position,
	ReactFlow,
	ReactFlowProvider,
	useReactFlow,
} from "@xyflow/react";
import {
	Bot,
	CornerUpLeft,
	Crosshair,
	FileStack,
	GitBranch,
	GitFork,
	Layers,
	Loader2,
	Maximize2,
	Sparkles,
	User,
	Wrench,
	X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTheme } from "../../lib/theme.ts";
import { useStudioStore } from "../../store/studio-store.ts";
import {
	projectAndLayoutSessionTree,
	TREE_NODE_HEIGHT,
	TREE_NODE_WIDTH,
	type VisualNodeKind,
	type VisualTreeNodeData,
} from "./tree-layout.ts";

type SessionFlowNode = Node<VisualTreeNodeData, "sessionEntry">;

const KIND_STYLES: Record<
	VisualNodeKind,
	{
		icon: typeof User;
		badgeText: string;
		badgeClass: string;
		activeBorder: string;
		inactiveBorder: string;
	}
> = {
	user: {
		icon: User,
		badgeText: "User",
		badgeClass:
			"bg-sky-500/10 text-sky-700 ring-1 ring-sky-500/25 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-500/30",
		activeBorder:
			"border-sky-500/50 bg-white dark:border-sky-500/50 dark:bg-zinc-900/95",
		inactiveBorder:
			"border-zinc-200 bg-zinc-50/90 dark:border-zinc-800 dark:bg-zinc-950/80",
	},
	assistant: {
		icon: Bot,
		badgeText: "Assistant",
		badgeClass:
			"bg-indigo-500/10 text-indigo-700 ring-1 ring-indigo-500/25 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-500/30",
		activeBorder:
			"border-indigo-500/50 bg-white dark:border-indigo-500/50 dark:bg-zinc-900/95",
		inactiveBorder:
			"border-zinc-200 bg-zinc-50/90 dark:border-zinc-800 dark:bg-zinc-950/80",
	},
	branch_summary: {
		icon: GitBranch,
		badgeText: "Branch Summary",
		badgeClass:
			"bg-amber-500/15 text-amber-800 ring-1 ring-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-500/30",
		activeBorder:
			"border-amber-500/55 bg-amber-50/80 dark:border-amber-500/55 dark:bg-amber-950/25",
		inactiveBorder:
			"border-amber-200/80 bg-zinc-50/90 dark:border-amber-900/40 dark:bg-zinc-950/80",
	},
	compaction: {
		icon: Layers,
		badgeText: "Compaction",
		badgeClass:
			"bg-emerald-500/15 text-emerald-800 ring-1 ring-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-500/30",
		activeBorder:
			"border-emerald-500/55 bg-emerald-50/80 dark:border-emerald-500/55 dark:bg-emerald-950/25",
		inactiveBorder:
			"border-emerald-200/80 bg-zinc-50/90 dark:border-emerald-900/40 dark:bg-zinc-950/80",
	},
};

function SessionDagNode({ data, selected }: NodeProps<SessionFlowNode>) {
	const styleSpec = KIND_STYLES[data.kind];
	const Icon = styleSpec.icon;

	return (
		<div
			style={{ width: TREE_NODE_WIDTH, minHeight: TREE_NODE_HEIGHT }}
			className={`relative rounded-xl border px-3 py-2 text-left transition-all select-none ${
				data.isOnActiveBranch
					? `${styleSpec.activeBorder} shadow-sm dark:shadow-md`
					: `${styleSpec.inactiveBorder} opacity-65 hover:opacity-95`
			} ${
				data.isCurrentLeaf
					? "ring-2 ring-emerald-500/75 shadow-emerald-500/10 dark:ring-emerald-400/75"
					: selected
						? "ring-2 ring-indigo-500/80 dark:ring-indigo-400/80"
						: ""
			}`}
		>
			<Handle
				type="target"
				position={Position.Top}
				className="!h-2 !w-2 !border-zinc-300 !bg-zinc-400 dark:!border-zinc-700 dark:!bg-zinc-500"
			/>

			{/* Header */}
			<div className="flex items-center justify-between gap-1.5">
				<span
					className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${styleSpec.badgeClass}`}
				>
					<Icon className="h-3 w-3 shrink-0" />
					{styleSpec.badgeText}
				</span>

				<div className="flex items-center gap-1">
					{data.toolCallCount > 0 && (
						<span
							title={`包含 ${data.toolCallCount} 次工具调用`}
							className="inline-flex items-center gap-0.5 rounded bg-amber-500/10 px-1 py-0.5 font-mono text-[9px] text-amber-700 dark:bg-zinc-800 dark:text-amber-300"
						>
							<Wrench className="h-2.5 w-2.5" />
							{data.toolCallCount}
						</span>
					)}
					{data.foldedMetaCount > 0 && (
						<span
							title={`已自动折叠 ${data.foldedMetaCount} 个底层元数据节点`}
							className="rounded bg-zinc-200/80 px-1 py-0.5 font-mono text-[9px] text-zinc-600 dark:bg-zinc-800/80 dark:text-zinc-400"
						>
							+{data.foldedMetaCount}
						</span>
					)}
					{data.isCurrentLeaf && (
						<span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-bold text-emerald-700 ring-1 ring-emerald-500/35 dark:bg-emerald-500/20 dark:text-emerald-300 dark:ring-emerald-500/40">
							<span className="h-1.5 w-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400" />
							LEAF
						</span>
					)}
				</div>
			</div>

			{/* Preview text */}
			<p className="mt-1.5 line-clamp-2 text-[11px] leading-snug text-zinc-800 dark:text-zinc-200">
				{data.preview}
			</p>

			{/* Footer meta */}
			<div className="mt-1.5 flex items-center justify-between text-[9px] text-zinc-500">
				<span className="font-mono">#{data.entryId.slice(0, 7)}</span>
				{data.tokensBefore !== undefined ? (
					<span className="font-mono text-emerald-700 dark:text-emerald-400/90">
						-{data.tokensBefore.toLocaleString()} tok
					</span>
				) : data.fromId ? (
					<span className="font-mono text-amber-700 dark:text-amber-400/90">
						from #{data.fromId.slice(0, 6)}
					</span>
				) : data.modelBadge ? (
					<span className="max-w-[110px] truncate font-mono">{data.modelBadge}</span>
				) : null}
			</div>

			<Handle
				type="source"
				position={Position.Bottom}
				className="!h-2 !w-2 !border-zinc-300 !bg-zinc-400 dark:!border-zinc-700 dark:!bg-zinc-500"
			/>
		</div>
	);
}

const NODE_TYPES: NodeTypes = {
	sessionEntry: SessionDagNode,
};

function SessionTreeFlowInner() {
	const { resolvedTheme } = useTheme();
	const isDark = resolvedTheme === "dark";

	const sessionId = useStudioStore((s) => s.sessionId);
	const tree = useStudioStore((s) => s.tree);
	const leafId = useStudioStore((s) => s.leafId);
	const isStreaming = useStudioStore((s) => s.isStreaming);
	const isCompacting = useStudioStore((s) => s.isCompacting);
	const sendCommand = useStudioStore((s) => s.sendCommand);

	const { fitView, setCenter } = useReactFlow();

	const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
	const [pendingAction, setPendingAction] = useState<
		"navigate" | "summarize" | "fork" | null
	>(null);

	const projected = useMemo(
		() => projectAndLayoutSessionTree(tree, leafId),
		[tree, leafId],
	);

	const flowNodes: SessionFlowNode[] = useMemo(() => {
		return projected.nodes.map((n) => ({
			id: n.id,
			type: "sessionEntry",
			position: n.position,
			data: n.data,
			selected: n.id === selectedEntryId,
			draggable: false,
		}));
	}, [projected.nodes, selectedEntryId]);

	const flowEdges: Edge[] = useMemo(() => {
		const activeStroke = isDark ? "#818cf8" : "#4f46e5";
		const inactiveStroke = isDark
			? "rgba(113, 113, 122, 0.55)"
			: "rgba(161, 161, 170, 0.85)";
		const inactiveArrow = isDark
			? "rgba(113, 113, 122, 0.7)"
			: "rgba(113, 113, 122, 0.8)";

		return projected.edges.map((e) => ({
			id: e.id,
			source: e.source,
			target: e.target,
			type: "smoothstep",
			animated: false,
			style: e.isActive
				? {
						stroke: activeStroke,
						strokeWidth: 2.2,
					}
				: {
						stroke: inactiveStroke,
						strokeWidth: 1.5,
						strokeDasharray: "5 4",
					},
			markerEnd: {
				type: MarkerType.ArrowClosed,
				width: 14,
				height: 14,
				color: e.isActive ? activeStroke : inactiveArrow,
			},
		}));
	}, [isDark, projected.edges]);

	const selectedNode = useMemo(
		() => projected.nodes.find((n) => n.id === selectedEntryId) ?? null,
		[projected.nodes, selectedEntryId],
	);

	useEffect(() => {
		setSelectedEntryId(null);
		setPendingAction(null);
	}, [sessionId]);

	const focusActiveLeaf = useCallback(() => {
		if (!projected.activeVisualLeafId) {
			void fitView({ padding: 0.24, duration: 280 });
			return;
		}
		const leafNode = projected.nodes.find((n) => n.id === projected.activeVisualLeafId);
		if (!leafNode) {
			void fitView({ padding: 0.24, duration: 280 });
			return;
		}
		void setCenter(
			leafNode.position.x + TREE_NODE_WIDTH / 2,
			leafNode.position.y + TREE_NODE_HEIGHT / 2,
			{ zoom: 0.92, duration: 280 },
		);
	}, [fitView, projected.activeVisualLeafId, projected.nodes, setCenter]);

	useEffect(() => {
		if (projected.nodes.length === 0) return;
		const timer = setTimeout(() => {
			if (projected.nodes.length <= 4) {
				void fitView({ padding: 0.25, duration: 220 });
			} else {
				focusActiveLeaf();
			}
		}, 40);
		return () => clearTimeout(timer);
	}, [projected.nodes.length, projected.activeVisualLeafId, fitView, focusActiveLeaf]);

	const branchCount = useMemo(() => {
		if (projected.nodes.length === 0) return 0;
		const sourceCounts = new Map<string, number>();
		for (const e of projected.edges) {
			sourceCounts.set(e.source, (sourceCounts.get(e.source) ?? 0) + 1);
		}
		const outLeafCount = projected.nodes.filter(
			(n) => (sourceCounts.get(n.id) ?? 0) === 0,
		).length;
		return Math.max(1, outLeafCount);
	}, [projected.edges, projected.nodes]);

	const isBusy = isStreaming || isCompacting || pendingAction !== null;

	const handleNavigate = async (summarize: boolean) => {
		if (!selectedNode || isBusy) return;
		setPendingAction(summarize ? "summarize" : "navigate");
		try {
			await sendCommand(
				{
					type: "navigate_tree",
					entryId: selectedNode.data.navigationEntryId,
					summarize,
				},
				summarize ? 90_000 : 30_000,
			);
			setSelectedEntryId(null);
		} finally {
			setPendingAction(null);
		}
	};

	const handleFork = async () => {
		if (!selectedNode || isBusy) return;
		setPendingAction("fork");
		try {
			await sendCommand({
				type: "fork_session",
				entryId: selectedNode.data.navigationEntryId,
			});
			setSelectedEntryId(null);
		} finally {
			setPendingAction(null);
		}
	};

	if (projected.nodes.length === 0) {
		return (
			<div className="flex flex-1 flex-col items-center justify-center p-4 text-center">
				<div className="mb-2 flex h-9 w-9 items-center justify-center rounded-xl bg-zinc-100 text-zinc-400 ring-1 ring-zinc-200 dark:bg-zinc-900 dark:text-zinc-500 dark:ring-zinc-800">
					<GitFork className="h-4 w-4" />
				</div>
				<div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
					会话树尚无对话节点
				</div>
				<p className="mt-1 max-w-[230px] text-[11px] leading-relaxed text-zinc-500">
					发送消息后，此处将实时绘制 Append-only JSONL 有向树，支持任意历史节点一键回溯分叉或 Fork。
				</p>
			</div>
		);
	}

	const isAlreadyAtSelectedLeaf =
		selectedNode !== null &&
		selectedNode.data.isCurrentLeaf &&
		selectedNode.data.kind !== "user";

	return (
		<div className="pi-tree-flow relative flex flex-1 flex-col overflow-hidden">
			{/* Compact Tree Stats & Quick Controls Bar */}
			<div className="flex shrink-0 items-center justify-between border-b border-zinc-200/80 bg-zinc-50/90 px-2.5 py-1.5 text-[10px] text-zinc-500 dark:border-zinc-800/70 dark:bg-zinc-950/90 dark:text-zinc-400">
				<div className="flex items-center gap-2">
					<span className="inline-flex items-center gap-1 font-medium text-zinc-700 dark:text-zinc-300">
						<GitFork className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
						{projected.nodes.length} 节点 · {branchCount} 分支
					</span>
					{projected.foldedEntriesCount > 0 && (
						<span
							title="底层 system / model_change / thinking_level_change / toolResult 已自动折叠"
							className="rounded bg-zinc-200/70 px-1.5 py-0.5 font-mono text-zinc-600 dark:bg-zinc-900 dark:text-zinc-500"
						>
							已折叠 {projected.foldedEntriesCount} 元数据
						</span>
					)}
				</div>

				<div className="flex items-center gap-1">
					<button
						type="button"
						onClick={focusActiveLeaf}
						title="聚焦当前活跃叶子节点"
						className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
					>
						<Crosshair className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
						<span>定位叶子</span>
					</button>
					<button
						type="button"
						onClick={() => void fitView({ padding: 0.22, duration: 240 })}
						title="缩放适应整棵会话树"
						className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
					>
						<Maximize2 className="h-3 w-3" />
						<span>全局</span>
					</button>
				</div>
			</div>

			{/* React Flow Canvas */}
			<div className="relative min-h-0 flex-1 bg-zinc-50/60 dark:bg-zinc-950/40">
				<ReactFlow
					nodes={flowNodes}
					edges={flowEdges}
					nodeTypes={NODE_TYPES}
					onNodeClick={(_ev, node) => {
						setSelectedEntryId((prev) => (prev === node.id ? null : node.id));
					}}
					onPaneClick={() => {
						if (!pendingAction) setSelectedEntryId(null);
					}}
					minZoom={0.25}
					maxZoom={1.5}
					fitView
					fitViewOptions={{ padding: 0.25 }}
					nodesDraggable={false}
					nodesConnectable={false}
					elementsSelectable
					proOptions={{ hideAttribution: true }}
				>
					<Background
						variant={BackgroundVariant.Dots}
						gap={18}
						size={1}
						color={isDark ? "rgba(82, 82, 91, 0.35)" : "rgba(161, 161, 170, 0.45)"}
					/>
					<Controls showInteractive={false} position="bottom-right" />
				</ReactFlow>

				{/* Legend Pill */}
				{!selectedNode && (
					<div className="pointer-events-none absolute bottom-2.5 left-2.5 flex items-center gap-2.5 rounded-lg border border-zinc-200/90 bg-white/90 px-2.5 py-1 text-[10px] text-zinc-600 shadow-2xs backdrop-blur dark:border-zinc-800/80 dark:bg-zinc-950/85 dark:text-zinc-400">
						<span className="inline-flex items-center gap-1">
							<span className="inline-block h-0.5 w-3.5 bg-indigo-600 dark:bg-indigo-400" />
							活跃分支
						</span>
						<span className="inline-flex items-center gap-1">
							<span className="inline-block h-0.5 w-3.5 border-t border-dashed border-zinc-400 dark:border-zinc-500" />
							历史分支
						</span>
					</div>
				)}

				{/* Floating Node Action Menu */}
				{selectedNode && (
					<div className="absolute inset-x-2.5 bottom-2.5 z-20 rounded-2xl border border-zinc-200 bg-white/95 p-3 shadow-xl backdrop-blur dark:border-zinc-700/90 dark:bg-zinc-900/95 dark:shadow-2xl">
						<div className="flex items-start justify-between gap-2">
							<div className="min-w-0">
								<div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
									<span>{selectedNode.data.title}</span>
									<span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
										#{selectedNode.data.entryId.slice(0, 8)}
									</span>
									{selectedNode.data.isCurrentLeaf && (
										<span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
											当前末端
										</span>
									)}
								</div>
								<p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-400">
									{selectedNode.data.preview}
								</p>
							</div>
							<button
								type="button"
								disabled={pendingAction !== null}
								onClick={() => setSelectedEntryId(null)}
								className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
							>
								<X className="h-3.5 w-3.5" />
							</button>
						</div>

						{selectedNode.data.kind === "user" && (
							<div className="mt-2 rounded-lg border border-sky-500/25 bg-sky-50 px-2.5 py-1.5 text-[10px] text-sky-800 dark:border-sky-500/20 dark:bg-sky-500/10 dark:text-sky-200">
								回溯至 User 节点将退回该提问之前，并自动把原问题填入下方输入框供修改重发。
							</div>
						)}

						<div className="mt-2.5 grid gap-1.5">
							<button
								type="button"
								disabled={isBusy || isAlreadyAtSelectedLeaf}
								onClick={() => void handleNavigate(false)}
								className="flex w-full items-center justify-between rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-left text-xs font-medium text-zinc-800 transition hover:border-indigo-500/50 hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-45 dark:border-zinc-700/80 dark:bg-zinc-800/80 dark:text-zinc-100 dark:hover:bg-zinc-800"
							>
								<span className="inline-flex items-center gap-2">
									{pendingAction === "navigate" ? (
										<Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600 dark:text-indigo-400" />
									) : (
										<CornerUpLeft className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
									)}
									<span>在此处继续（不带摘要）</span>
								</span>
								<span className="text-[10px] text-zinc-500 dark:text-zinc-400">
									原地切换分支
								</span>
							</button>

							<button
								type="button"
								disabled={isBusy || isAlreadyAtSelectedLeaf}
								onClick={() => void handleNavigate(true)}
								className="flex w-full items-center justify-between rounded-xl border border-amber-500/35 bg-amber-50 px-3 py-2 text-left text-xs font-medium text-amber-800 transition hover:bg-amber-100/70 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-amber-500/10 dark:text-amber-200 dark:hover:bg-amber-500/20"
							>
								<span className="inline-flex items-center gap-2">
									{pendingAction === "summarize" ? (
										<Loader2 className="h-3.5 w-3.5 animate-spin text-amber-600 dark:text-amber-300" />
									) : (
										<Sparkles className="h-3.5 w-3.5 text-amber-600 dark:text-amber-300" />
									)}
									<span>
										{pendingAction === "summarize"
											? "正在生成废弃分支摘要..."
											: "带废弃分支摘要回溯"}
									</span>
								</span>
								<span className="text-[10px] text-amber-700/80 dark:text-amber-300/80">
									+BranchSummary
								</span>
							</button>

							<button
								type="button"
								disabled={isBusy}
								onClick={() => void handleFork()}
								className="flex w-full items-center justify-between rounded-xl border border-emerald-500/35 bg-emerald-50 px-3 py-2 text-left text-xs font-medium text-emerald-800 transition hover:bg-emerald-100/70 disabled:cursor-not-allowed disabled:opacity-45 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200 dark:hover:bg-emerald-500/20"
							>
								<span className="inline-flex items-center gap-2">
									{pendingAction === "fork" ? (
										<Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600 dark:text-emerald-300" />
									) : (
										<FileStack className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-300" />
									)}
									<span>派生独立会话 (Fork)</span>
								</span>
								<span className="text-[10px] text-emerald-700/80 dark:text-emerald-300/80">
									新建 JSONL
								</span>
							</button>
						</div>
					</div>
				)}
			</div>
		</div>
	);
}

export function SessionTreeFlow() {
	return (
		<ReactFlowProvider>
			<SessionTreeFlowInner />
		</ReactFlowProvider>
	);
}
