import { Coins, Database, FileText, Gauge } from "lucide-react";
import { useStudioStore } from "../../store/studio-store.ts";

export function QuickStatsPanel() {
	const stats = useStudioStore((s) => s.stats);
	const model = useStudioStore((s) => s.model);
	const systemPrompt = useStudioStore((s) => s.systemPrompt);

	const promptTotal =
		stats.tokens.input + stats.tokens.cacheRead + stats.tokens.cacheWrite;
	const cacheHitRate =
		promptTotal > 0 ? Math.round((stats.tokens.cacheRead / promptTotal) * 100) : 0;

	const contextPercent = stats.contextUsage?.percent ?? null;

	return (
		<aside className="flex h-full w-80 shrink-0 flex-col border-l border-zinc-200/90 bg-white/75 p-3.5 text-xs dark:border-zinc-800/80 dark:bg-zinc-950/70">
			<div className="mb-3 flex items-center gap-2 font-semibold text-zinc-800 dark:text-zinc-200">
				<Gauge className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
				<span>会话指标实时快照</span>
			</div>

			<div className="space-y-3 overflow-y-auto">
				{/* Context Window Usage */}
				<div className="rounded-xl border border-zinc-200/90 bg-zinc-50/70 p-3 dark:border-zinc-800/90 dark:bg-zinc-900/50">
					<div className="flex items-center justify-between text-zinc-500 dark:text-zinc-400">
						<span>上下文窗口占用</span>
						<span className="font-mono text-zinc-800 dark:text-zinc-200">
							{contextPercent !== null ? `${contextPercent.toFixed(1)}%` : "待首轮计算"}
						</span>
					</div>
					<div className="mt-2 h-2 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
						<div
							className="h-full rounded-full bg-indigo-500 transition-all"
							style={{ width: `${Math.min(100, Math.max(0, contextPercent ?? 0))}%` }}
						/>
					</div>
					<div className="mt-1.5 flex justify-between font-mono text-[10px] text-zinc-500">
						<span>
							{stats.contextUsage?.tokens !== null && stats.contextUsage?.tokens !== undefined
								? `${stats.contextUsage.tokens.toLocaleString()} tok`
								: "0 tok"}
						</span>
						<span>
							上限 {(model?.contextWindow ?? stats.contextUsage?.contextWindow ?? 0).toLocaleString()} tok
						</span>
					</div>
				</div>

				{/* Prefix Cache & Token Breakdown */}
				<div className="rounded-xl border border-zinc-200/90 bg-zinc-50/70 p-3 dark:border-zinc-800/90 dark:bg-zinc-900/50">
					<div className="mb-2 flex items-center justify-between">
						<span className="inline-flex items-center gap-1.5 text-zinc-600 dark:text-zinc-400">
							<Database className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
							Prefix Cache 命中率
						</span>
						<span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">
							{cacheHitRate}%
						</span>
					</div>

					<div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
						<div className="rounded-lg border border-zinc-200/70 bg-white p-2 dark:border-transparent dark:bg-zinc-950/70">
							<div className="text-[10px] text-zinc-500">Input</div>
							<div className="text-zinc-800 dark:text-zinc-200">
								{stats.tokens.input.toLocaleString()}
							</div>
						</div>
						<div className="rounded-lg border border-zinc-200/70 bg-white p-2 dark:border-transparent dark:bg-zinc-950/70">
							<div className="text-[10px] text-zinc-500">Cache Read</div>
							<div className="text-emerald-600 dark:text-emerald-300">
								{stats.tokens.cacheRead.toLocaleString()}
							</div>
						</div>
						<div className="rounded-lg border border-zinc-200/70 bg-white p-2 dark:border-transparent dark:bg-zinc-950/70">
							<div className="text-[10px] text-zinc-500">Cache Write</div>
							<div className="text-amber-600 dark:text-amber-300">
								{stats.tokens.cacheWrite.toLocaleString()}
							</div>
						</div>
						<div className="rounded-lg border border-zinc-200/70 bg-white p-2 dark:border-transparent dark:bg-zinc-950/70">
							<div className="text-[10px] text-zinc-500">Output</div>
							<div className="text-indigo-600 dark:text-indigo-300">
								{stats.tokens.output.toLocaleString()}
							</div>
						</div>
					</div>

					<div className="mt-2.5 flex items-center justify-between border-t border-zinc-200/80 pt-2 text-[11px] text-zinc-500 dark:border-zinc-800/80 dark:text-zinc-400">
						<span className="inline-flex items-center gap-1">
							<Coins className="h-3.5 w-3.5 text-amber-500 dark:text-amber-400" />
							累计估算成本
						</span>
						<span className="font-mono text-zinc-800 dark:text-zinc-200">
							${stats.cost.toFixed(4)}
						</span>
					</div>
				</div>

				{/* System Prompt Preview */}
				<div className="rounded-xl border border-zinc-200/90 bg-zinc-50/70 p-3 dark:border-zinc-800/90 dark:bg-zinc-900/50">
					<div className="mb-1.5 flex items-center justify-between text-zinc-600 dark:text-zinc-400">
						<span className="inline-flex items-center gap-1.5">
							<FileText className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400" />
							System Prompt
						</span>
						<span className="font-mono text-[10px] text-zinc-500">
							{systemPrompt.length.toLocaleString()} chars
						</span>
					</div>
					<pre className="max-h-48 overflow-auto rounded-lg border border-zinc-200/70 bg-white p-2 font-mono text-[10px] leading-relaxed whitespace-pre-wrap text-zinc-600 dark:border-transparent dark:bg-zinc-950/80 dark:text-zinc-400">
						{systemPrompt || "(空)"}
					</pre>
				</div>
			</div>
		</aside>
	);
}
