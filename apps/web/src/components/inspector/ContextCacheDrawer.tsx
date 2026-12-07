import {
	ChevronDown,
	ChevronRight,
	ChevronsLeft,
	ChevronsRight,
	Coins,
	Database,
	FileCode,
	Gauge,
	Layers,
	Loader2,
	Minus,
	Plus,
	RefreshCcw,
	Sparkles,
	Wrench,
	Zap,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useStudioStore } from "../../store/studio-store.ts";
import {
	analyzeSystemMessages,
	computePrefixCacheAnalytics,
	extractCompactionHistory,
	type TurnUsageBarPoint,
} from "./inspector-analytics.ts";

type InspectorTab = "overview" | "system";

function formatCompactTokens(n: number): string {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
	if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
	return n.toLocaleString();
}

export function ContextCacheDrawer() {
	const messages = useStudioStore((s) => s.messages);
	const stats = useStudioStore((s) => s.stats);
	const model = useStudioStore((s) => s.model);
	const tree = useStudioStore((s) => s.tree);
	const leafId = useStudioStore((s) => s.leafId);
	const compactionSettings = useStudioStore((s) => s.compactionSettings);
	const lastCompactionResult = useStudioStore((s) => s.lastCompactionResult);
	const systemPrompt = useStudioStore((s) => s.systemPrompt);
	const isStreaming = useStudioStore((s) => s.isStreaming);
	const isCompacting = useStudioStore((s) => s.isCompacting);
	const connectionState = useStudioStore((s) => s.connectionState);
	const rightDrawerWide = useStudioStore((s) => s.rightDrawerWide);
	const toggleRightDrawerWide = useStudioStore((s) => s.toggleRightDrawerWide);
	const sendCommand = useStudioStore((s) => s.sendCommand);

	const [activeTab, setActiveTab] = useState<InspectorTab>("overview");
	const [customCompactInstructions, setCustomCompactInstructions] = useState("");
	const [selectedTurnIndex, setSelectedTurnIndex] = useState<number | null>(null);
	const [expandedCompactionId, setExpandedCompactionId] = useState<string | null>(null);
	const [expandedSystemIdx, setExpandedSystemIdx] = useState<number | null>(0);
	const [showFullPrompt, setShowFullPrompt] = useState(false);

	const cacheAnalytics = useMemo(
		() => computePrefixCacheAnalytics(messages, stats),
		[messages, stats],
	);

	const compactionHistory = useMemo(
		() =>
			extractCompactionHistory(
				tree,
				leafId,
				stats.contextUsage?.tokens,
				lastCompactionResult,
			),
		[tree, leafId, stats.contextUsage?.tokens, lastCompactionResult],
	);

	const systemDiffNodes = useMemo(
		() => analyzeSystemMessages(messages),
		[messages],
	);

	// Context window & auto-compaction reserveTokens threshold calculation
	const contextWindow =
		stats.contextUsage?.contextWindow ?? model?.contextWindow ?? 128_000;
	const reserveTokens = compactionSettings?.reserveTokens ?? 16_384;
	const autoCompactThresholdTokens = Math.max(0, contextWindow - reserveTokens);
	const autoCompactThresholdPercent =
		contextWindow > 0
			? Math.min(100, Math.max(0, (autoCompactThresholdTokens / contextWindow) * 100))
			: 85;

	const currentContextTokens = stats.contextUsage?.tokens ?? null;
	const currentContextPercent =
		stats.contextUsage?.percent ??
		(currentContextTokens !== null && contextWindow > 0
			? (currentContextTokens / contextWindow) * 100
			: 0);

	const userTurnCount = useMemo(
		() => messages.filter((m) => m.role === "user").length,
		[messages],
	);
	const canManualCompact =
		connectionState === "connected" &&
		!isStreaming &&
		!isCompacting &&
		userTurnCount >= 1;

	const handleManualCompact = async () => {
		if (!canManualCompact) return;
		const trimmed = customCompactInstructions.trim();
		await sendCommand(
			{
				type: "compact",
				...(trimmed ? { customInstructions: trimmed } : {}),
			},
			90_000,
		);
		setCustomCompactInstructions("");
	};

	const activeTurnDetail: TurnUsageBarPoint | null = useMemo(() => {
		if (cacheAnalytics.turns.length === 0) return null;
		if (selectedTurnIndex !== null) {
			return (
				cacheAnalytics.turns.find((t) => t.turnNumber === selectedTurnIndex) ??
				cacheAnalytics.turns.at(-1) ??
				null
			);
		}
		return cacheAnalytics.turns.at(-1) ?? null;
	}, [cacheAnalytics.turns, selectedTurnIndex]);

	const patchCount = Math.max(0, systemDiffNodes.length - 1);

	return (
		<aside
			className={`flex h-full shrink-0 flex-col border-l border-zinc-200/90 bg-white/85 text-xs transition-[width] duration-200 dark:border-zinc-800/80 dark:bg-zinc-950/80 ${
				rightDrawerWide ? "w-[440px]" : "w-88"
			}`}
		>
			{/* Top Header + Width Toggle */}
			<div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-200/80 px-3.5 py-2.5 dark:border-zinc-800/80">
				<div className="flex items-center gap-2">
					<button
						type="button"
						onClick={toggleRightDrawerWide}
						title={rightDrawerWide ? "恢复标准面板宽度" : "拓宽观测面板"}
						className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-200"
					>
						{rightDrawerWide ? (
							<ChevronsRight className="h-3.5 w-3.5" />
						) : (
							<ChevronsLeft className="h-3.5 w-3.5" />
						)}
					</button>
					<Gauge className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
					<span className="font-semibold text-zinc-900 dark:text-zinc-100">
						Context & Prefix Cache 观测器
					</span>
				</div>
			</div>

			{/* Sub-navigation Tabs */}
			<div className="grid shrink-0 grid-cols-2 gap-1 border-b border-zinc-200/80 bg-zinc-50/80 p-1.5 dark:border-zinc-800/80 dark:bg-zinc-900/40">
				<button
					type="button"
					onClick={() => setActiveTab("overview")}
					className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[11px] font-semibold transition ${
						activeTab === "overview"
							? "bg-white text-indigo-600 shadow-2xs ring-1 ring-zinc-200/80 dark:bg-zinc-800 dark:text-indigo-300 dark:ring-zinc-700"
							: "text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
					}`}
				>
					<Database className="h-3.5 w-3.5" />
					<span>水位与缓存趋势</span>
				</button>

				<button
					type="button"
					onClick={() => setActiveTab("system")}
					className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[11px] font-semibold transition ${
						activeTab === "system"
							? "bg-white text-violet-600 shadow-2xs ring-1 ring-zinc-200/80 dark:bg-zinc-800 dark:text-violet-300 dark:ring-zinc-700"
							: "text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
					}`}
				>
					<FileCode className="h-3.5 w-3.5" />
					<span>System 增量</span>
					{patchCount > 0 && (
						<span className="rounded-full bg-violet-500/15 px-1.5 py-0.2 font-mono text-[10px] text-violet-700 dark:text-violet-300">
							+{patchCount}
						</span>
					)}
				</button>
			</div>

			{/* Scrollable Content */}
			<div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-3.5">
				{activeTab === "overview" ? (
					<>
						{/* Section 1: Context Window Watermark + Manual /compact */}
						<section className="rounded-2xl border border-zinc-200/90 bg-zinc-50/70 p-3.5 dark:border-zinc-800/90 dark:bg-zinc-900/45">
							<div className="flex items-center justify-between">
								<span className="font-semibold text-zinc-800 dark:text-zinc-200">
									上下文窗口水位
								</span>
								<span className="font-mono text-xs font-semibold text-zinc-900 dark:text-zinc-100">
									{currentContextTokens !== null
										? `${currentContextPercent.toFixed(1)}%`
										: "待首轮计算"}
								</span>
							</div>

							{/* Progress bar with reserveTokens auto-compaction marker */}
							<div className="relative mt-2.5">
								<div className="h-3 w-full overflow-hidden rounded-full bg-zinc-200/90 dark:bg-zinc-800">
									<div
										className={`h-full rounded-full transition-all duration-300 ${
											currentContextPercent >= autoCompactThresholdPercent
												? "bg-rose-500"
												: currentContextPercent >= autoCompactThresholdPercent * 0.75
													? "bg-amber-500"
													: "bg-indigo-500"
										}`}
										style={{
											width: `${Math.min(100, Math.max(0, currentContextPercent))}%`,
										}}
									/>
								</div>

								{/* Threshold Watermark Line */}
								<div
									title={`自动压缩触发线: ${autoCompactThresholdTokens.toLocaleString()} tok (预留 reserveTokens=${reserveTokens.toLocaleString()})`}
									className="pointer-events-none absolute -top-1 bottom-0 w-0.5 bg-amber-500 dark:bg-amber-400"
									style={{ left: `${autoCompactThresholdPercent}%` }}
								/>
							</div>

							<div className="mt-2 flex flex-wrap items-center justify-between gap-1 font-mono text-[10px] text-zinc-500">
								<span>
									当前:{" "}
									<strong className="text-zinc-800 dark:text-zinc-200">
										{currentContextTokens !== null
											? currentContextTokens.toLocaleString()
											: "0"}
									</strong>{" "}
									/ {formatCompactTokens(contextWindow)}
								</span>
								<span className="text-amber-700 dark:text-amber-300/90">
									触发线 {formatCompactTokens(autoCompactThresholdTokens)} (预留{" "}
									{formatCompactTokens(reserveTokens)})
								</span>
							</div>

							{/* Manual /compact Controls */}
							<div className="mt-3 space-y-2 border-t border-zinc-200/80 pt-3 dark:border-zinc-800/80">
								<input
									type="text"
									value={customCompactInstructions}
									disabled={!canManualCompact}
									onChange={(e) => setCustomCompactInstructions(e.target.value)}
									placeholder="可选：自定义压缩指令（如“重点保留接口定义”）"
									className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11px] text-zinc-800 placeholder:text-zinc-400 focus:border-indigo-500 focus:outline-none disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200 dark:placeholder:text-zinc-500"
								/>

								<button
									type="button"
									disabled={!canManualCompact}
									onClick={() => void handleManualCompact()}
									className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-45 dark:text-emerald-200"
								>
									{isCompacting ? (
										<>
											<Loader2 className="h-3.5 w-3.5 animate-spin" />
											<span>正在生成压缩摘要...</span>
										</>
									) : (
										<>
											<RefreshCcw className="h-3.5 w-3.5" />
											<span>立即手动压缩 (/compact)</span>
										</>
									)}
								</button>
							</div>

							{/* Compaction Before/After Reduction Comparison */}
							{compactionHistory.length > 0 && (
								<div className="mt-3 space-y-1.5 border-t border-zinc-200/80 pt-2.5 dark:border-zinc-800/80">
									<div className="text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
										Compaction 削减记录 ({compactionHistory.length})
									</div>
									{compactionHistory.map((item) => {
										const isOpen = expandedCompactionId === item.id;
										return (
											<div
												key={item.id}
												className="rounded-xl border border-emerald-500/25 bg-emerald-50/50 p-2 dark:bg-emerald-950/15"
											>
												<button
													type="button"
													onClick={() =>
														setExpandedCompactionId(isOpen ? null : item.id)
													}
													className="flex w-full items-center justify-between gap-2 text-left"
												>
													<span className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-800 dark:text-zinc-200">
														{isOpen ? (
															<ChevronDown className="h-3 w-3 shrink-0" />
														) : (
															<ChevronRight className="h-3 w-3 shrink-0" />
														)}
														<Layers className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
														<span>
															{formatCompactTokens(item.tokensBefore)} →{" "}
															{item.estimatedTokensAfter !== null
																? formatCompactTokens(item.estimatedTokensAfter)
																: "?"}
														</span>
													</span>
													{item.reductionPercent !== null && (
														<span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
															-{item.reductionPercent.toFixed(0)}%
														</span>
													)}
												</button>
												{isOpen && (
													<pre className="mt-2 max-h-40 overflow-auto rounded-lg bg-white/90 p-2 font-mono text-[10px] leading-relaxed whitespace-pre-wrap text-zinc-700 dark:bg-zinc-950/80 dark:text-zinc-300">
														{item.summary}
													</pre>
												)}
											</div>
										);
									})}
								</div>
							)}
						</section>

						{/* Section 2: Prefix Cache Hit Rate KPI & Turn-by-Turn Stacked Bar Chart */}
						<section className="rounded-2xl border border-zinc-200/90 bg-zinc-50/70 p-3.5 dark:border-zinc-800/90 dark:bg-zinc-900/45">
							<div className="flex items-center justify-between">
								<span className="inline-flex items-center gap-1.5 font-semibold text-zinc-800 dark:text-zinc-200">
									<Zap className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
									<span>Prefix Cache 命中趋势</span>
								</span>
								<span
									title="cacheRead / (cacheRead + cacheWrite + input)"
									className="rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono text-xs font-bold text-emerald-700 dark:text-emerald-300"
								>
									{cacheAnalytics.sessionCacheHitPercent.toFixed(1)}%
								</span>
							</div>

							{/* 4-cell Token & Cost KPI Summary */}
							<div className="mt-2.5 grid grid-cols-2 gap-2 font-mono text-[11px]">
								<div className="rounded-xl border border-zinc-200/80 bg-white p-2 dark:border-zinc-800/80 dark:bg-zinc-950/70">
									<div className="flex items-center gap-1 text-[10px] text-zinc-500">
										<span className="h-2 w-2 rounded-xs bg-emerald-500" />
										Cache Read
									</div>
									<div className="mt-0.5 font-semibold text-emerald-700 dark:text-emerald-300">
										{stats.tokens.cacheRead.toLocaleString()}
									</div>
								</div>

								<div className="rounded-xl border border-zinc-200/80 bg-white p-2 dark:border-zinc-800/80 dark:bg-zinc-950/70">
									<div className="flex items-center gap-1 text-[10px] text-zinc-500">
										<span className="h-2 w-2 rounded-xs bg-amber-500" />
										Cache Write
									</div>
									<div className="mt-0.5 font-semibold text-amber-700 dark:text-amber-300">
										{stats.tokens.cacheWrite.toLocaleString()}
									</div>
								</div>

								<div className="rounded-xl border border-zinc-200/80 bg-white p-2 dark:border-zinc-800/80 dark:bg-zinc-950/70">
									<div className="flex items-center gap-1 text-[10px] text-zinc-500">
										<span className="h-2 w-2 rounded-xs bg-sky-500" />
										Uncached Input
									</div>
									<div className="mt-0.5 font-semibold text-sky-700 dark:text-sky-300">
										{stats.tokens.input.toLocaleString()}
									</div>
								</div>

								<div className="rounded-xl border border-zinc-200/80 bg-white p-2 dark:border-zinc-800/80 dark:bg-zinc-950/70">
									<div className="flex items-center gap-1 text-[10px] text-zinc-500">
										<span className="h-2 w-2 rounded-xs bg-indigo-500" />
										Output
									</div>
									<div className="mt-0.5 font-semibold text-indigo-700 dark:text-indigo-300">
										{stats.tokens.output.toLocaleString()}
									</div>
								</div>
							</div>

							{/* Turn-by-Turn Stacked Bar Chart */}
							{cacheAnalytics.turns.length === 0 ? (
								<div className="mt-3 rounded-xl border border-dashed border-zinc-200 p-3 text-center text-[11px] text-zinc-500 dark:border-zinc-800">
									完成首轮模型回复后，此处将渲染每轮请求的 Token 堆叠分布与缓存命中曲线。
								</div>
							) : (
								<div className="mt-3 space-y-2">
									<div className="flex items-center justify-between text-[10px] text-zinc-500">
										<span>当前分支各轮次堆叠分布（点击柱条查看明细）</span>
										<span>共 {cacheAnalytics.turns.length} 轮</span>
									</div>

									<div className="space-y-1.5 rounded-xl border border-zinc-200/80 bg-white p-2.5 dark:border-zinc-800/80 dark:bg-zinc-950/70">
										{cacheAnalytics.turns.map((turn) => {
											const maxTokens = Math.max(1, cacheAnalytics.maxTurnTokens);
											const readWidth = (turn.cacheRead / maxTokens) * 100;
											const writeWidth = (turn.cacheWrite / maxTokens) * 100;
											const inWidth = (turn.input / maxTokens) * 100;
											const outWidth = (turn.output / maxTokens) * 100;
											const isSelected =
												activeTurnDetail?.turnNumber === turn.turnNumber;

											return (
												<button
													key={`turn-bar-${turn.turnNumber}-${turn.timestamp}`}
													type="button"
													onClick={() => setSelectedTurnIndex(turn.turnNumber)}
													className={`group flex w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left transition ${
														isSelected
															? "bg-indigo-500/10 ring-1 ring-indigo-500/30"
															: "hover:bg-zinc-100 dark:hover:bg-zinc-900"
													}`}
												>
													<span className="w-7 shrink-0 font-mono text-[10px] text-zinc-500">
														#{turn.turnNumber}
													</span>

													<div className="flex h-3.5 flex-1 overflow-hidden rounded-sm bg-zinc-100 dark:bg-zinc-900">
														{readWidth > 0 && (
															<div
																style={{ width: `${readWidth}%` }}
																className="h-full bg-emerald-500"
																title={`cacheRead: ${turn.cacheRead.toLocaleString()}`}
															/>
														)}
														{writeWidth > 0 && (
															<div
																style={{ width: `${writeWidth}%` }}
																className="h-full bg-amber-500"
																title={`cacheWrite: ${turn.cacheWrite.toLocaleString()}`}
															/>
														)}
														{inWidth > 0 && (
															<div
																style={{ width: `${inWidth}%` }}
																className="h-full bg-sky-500"
																title={`input: ${turn.input.toLocaleString()}`}
															/>
														)}
														{outWidth > 0 && (
															<div
																style={{ width: `${outWidth}%` }}
																className="h-full bg-indigo-500"
																title={`output: ${turn.output.toLocaleString()}`}
															/>
														)}
													</div>

													<span className="w-11 shrink-0 text-right font-mono text-[10px] text-emerald-700 dark:text-emerald-400">
														{turn.cacheHitPercent.toFixed(0)}%
													</span>
												</button>
											);
										})}
									</div>

									{/* Selected Turn Detail Footer */}
									{activeTurnDetail && (
										<div className="rounded-xl border border-zinc-200/80 bg-white/90 p-2.5 font-mono text-[10px] text-zinc-600 dark:border-zinc-800/80 dark:bg-zinc-950/60 dark:text-zinc-400">
											<div className="flex items-center justify-between font-sans text-[11px] font-semibold text-zinc-800 dark:text-zinc-200">
												<span>
													第 #{activeTurnDetail.turnNumber} 轮明细 ({activeTurnDetail.model})
												</span>
												<span className="font-mono text-emerald-600 dark:text-emerald-400">
													命中率 {activeTurnDetail.cacheHitPercent.toFixed(1)}%
												</span>
											</div>
											<div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5">
												<span>Read: {activeTurnDetail.cacheRead.toLocaleString()}</span>
												<span>Write: {activeTurnDetail.cacheWrite.toLocaleString()}</span>
												<span>Input: {activeTurnDetail.input.toLocaleString()}</span>
												<span>Output: {activeTurnDetail.output.toLocaleString()}</span>
											</div>
										</div>
									)}
								</div>
							)}

							{/* Cumulative Session Cost */}
							<div className="mt-3 flex items-center justify-between border-t border-zinc-200/80 pt-2.5 text-[11px] text-zinc-600 dark:border-zinc-800/80 dark:text-zinc-400">
								<span className="inline-flex items-center gap-1.5">
									<Coins className="h-3.5 w-3.5 text-amber-500" />
									整场会话累计成本
								</span>
								<span className="font-mono font-semibold text-zinc-900 dark:text-zinc-100">
									${cacheAnalytics.totalSessionCost.toFixed(4)}
								</span>
							</div>
						</section>
					</>
				) : (
					/* Tab 2: SystemMessage Baseline & Incremental Patch Inspector */
					<section className="space-y-3">
						<div className="rounded-2xl border border-zinc-200/90 bg-zinc-50/70 p-3 dark:border-zinc-800/90 dark:bg-zinc-900/45">
							<div className="flex items-center justify-between">
								<span className="inline-flex items-center gap-1.5 font-semibold text-zinc-800 dark:text-zinc-200">
									<Sparkles className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400" />
									<span>SystemMessage 增量补丁链</span>
								</span>
								<span className="font-mono text-[10px] text-zinc-500">
									共 {systemDiffNodes.length} 个节点
								</span>
							</div>
							<p className="mt-1 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
								Pi 将系统提示词与工具声明编码为首条基线消息与后续增量补丁（`sections` / `toolsAdded` / `toolsRemoved`），避免破坏历史前缀缓存。
							</p>
						</div>

						{systemDiffNodes.length === 0 ? (
							<div className="rounded-2xl border border-dashed border-zinc-200 p-4 text-center text-[11px] text-zinc-500 dark:border-zinc-800">
								发送首条消息启动运行后，首条基线 `SystemMessage` 与工具集声明将在此记录。
							</div>
						) : (
							systemDiffNodes.map((node) => {
								const isExpanded = expandedSystemIdx === node.index;
								return (
									<div
										key={`sys-node-${node.index}-${node.timestamp}`}
										className="overflow-hidden rounded-2xl border border-zinc-200/90 bg-white dark:border-zinc-800/90 dark:bg-zinc-900/50"
									>
										<button
											type="button"
											onClick={() =>
												setExpandedSystemIdx(isExpanded ? null : node.index)
											}
											className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-zinc-50 dark:hover:bg-zinc-800/40"
										>
											<div className="flex items-center gap-2">
												{isExpanded ? (
													<ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
												) : (
													<ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
												)}
												<span
													className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
														node.isBaseline
															? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
															: "bg-violet-500/15 text-violet-700 dark:text-violet-300"
													}`}
												>
													{node.isBaseline
														? "#0 基线 (Baseline)"
														: `#${node.index} 增量补丁`}
												</span>
											</div>

											<div className="flex items-center gap-1.5 font-mono text-[10px]">
												{node.toolsAdded.length > 0 && (
													<span className="text-emerald-600 dark:text-emerald-400">
														+{node.toolsAdded.length} tools
													</span>
												)}
												{node.toolsRemoved.length > 0 && (
													<span className="text-rose-600 dark:text-rose-400">
														-{node.toolsRemoved.length} tools
													</span>
												)}
												{node.sectionChanges.length > 0 && (
													<span className="text-amber-600 dark:text-amber-400">
														Δ{node.sectionChanges.length} sec
													</span>
												)}
											</div>
										</button>

										{isExpanded && (
											<div className="space-y-2.5 border-t border-zinc-200/80 bg-zinc-50/60 p-3 text-[11px] dark:border-zinc-800/80 dark:bg-zinc-950/60">
												{/* Tools Added / Removed */}
												{(node.toolsAdded.length > 0 ||
													node.toolsRemoved.length > 0) && (
													<div>
														<div className="mb-1 flex items-center gap-1 text-[10px] font-semibold text-zinc-500 uppercase">
															<Wrench className="h-3 w-3" />
															<span>工具集变更 (Tool Declarations)</span>
														</div>
														<div className="flex flex-wrap gap-1.5">
															{node.toolsAdded.map((t) => (
																<span
																	key={`add-${t.name}`}
																	title={t.description}
																	className="inline-flex items-center gap-0.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-300"
																>
																	<Plus className="h-2.5 w-2.5" />
																	{t.name}
																</span>
															))}
															{node.toolsRemoved.map((name) => (
																<span
																	key={`rem-${name}`}
																	className="inline-flex items-center gap-0.5 rounded-md border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 font-mono text-[10px] text-rose-700 line-through dark:text-rose-300"
																>
																	<Minus className="h-2.5 w-2.5" />
																	{name}
																</span>
															))}
														</div>
													</div>
												)}

												{/* Sections Diff */}
												{node.sectionChanges.length > 0 && (
													<div>
														<div className="mb-1 text-[10px] font-semibold text-zinc-500 uppercase">
															命名段落变更 (Sections)
														</div>
														<div className="space-y-1">
															{node.sectionChanges.map((sec) => (
																<div
																	key={sec.name}
																	className="rounded-lg border border-zinc-200/80 bg-white p-2 dark:border-zinc-800 dark:bg-zinc-900"
																>
																	<div className="flex items-center justify-between font-mono text-[10px]">
																		<span className="font-semibold text-zinc-800 dark:text-zinc-200">
																			{sec.name}
																		</span>
																		<span
																			className={
																				sec.changeType === "added"
																					? "text-emerald-600 dark:text-emerald-400"
																					: sec.changeType === "removed"
																						? "text-rose-600 dark:text-rose-400"
																						: "text-amber-600 dark:text-amber-400"
																			}
																		>
																			{sec.changeType === "added"
																				? `+新增 (${sec.nextLength} chars)`
																				: sec.changeType === "removed"
																					? `-移除 (null)`
																					: `~更新 (${sec.prevLength} → ${sec.nextLength})`}
																		</span>
																	</div>
																	{sec.contentPreview && (
																		<pre className="mt-1 line-clamp-3 font-mono text-[10px] whitespace-pre-wrap text-zinc-500 dark:text-zinc-400">
																			{sec.contentPreview}
																		</pre>
																	)}
																</div>
															))}
														</div>
													</div>
												)}

												{/* Instruction Content */}
												{node.instructionText && (
													<div>
														<div className="mb-1 text-[10px] font-semibold text-zinc-500 uppercase">
															{node.isBaseline
																? "基线指令文本 (Base Content)"
																: "追加指令文本 (Additional Content)"}
														</div>
														<pre className="max-h-36 overflow-auto rounded-lg border border-zinc-200/80 bg-white p-2 font-mono text-[10px] leading-relaxed whitespace-pre-wrap text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
															{node.instructionText}
														</pre>
													</div>
												)}

												<div className="text-[10px] text-zinc-500">
													生效工具集 ({node.activeToolNamesAfter.length}):{" "}
													<span className="font-mono text-zinc-700 dark:text-zinc-300">
														{node.activeToolNamesAfter.join(", ") || "(无)"}
													</span>
												</div>
											</div>
										)}
									</div>
								);
							})
						)}

						{/* Effective Full System Prompt */}
						<div className="rounded-2xl border border-zinc-200/90 bg-zinc-50/70 p-3 dark:border-zinc-800/90 dark:bg-zinc-900/45">
							<button
								type="button"
								onClick={() => setShowFullPrompt((prev) => !prev)}
								className="flex w-full items-center justify-between text-left"
							>
								<span className="font-semibold text-zinc-800 dark:text-zinc-200">
									当前合成生效 System Prompt
								</span>
								<span className="font-mono text-[10px] text-zinc-500">
									{systemPrompt.length.toLocaleString()} chars{" "}
									{showFullPrompt ? "▲" : "▼"}
								</span>
							</button>
							{showFullPrompt && (
								<pre className="mt-2 max-h-60 overflow-auto rounded-xl border border-zinc-200 bg-white p-2.5 font-mono text-[10px] leading-relaxed whitespace-pre-wrap text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
									{systemPrompt || "(空)"}
								</pre>
							)}
						</div>
					</section>
				)}
			</div>
		</aside>
	);
}
