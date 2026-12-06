import type { ThinkingLevel } from "@pi-studio/shared";
import {
	Activity,
	BrainCircuit,
	Cpu,
	FolderGit2,
	Monitor,
	Moon,
	PanelLeft,
	PanelRight,
	Plus,
	ShieldAlert,
	ShieldCheck,
	Sparkles,
	Sun,
	Wifi,
	WifiOff,
} from "lucide-react";
import { type ThemeMode, useTheme } from "../../lib/theme.ts";
import { useStudioStore } from "../../store/studio-store.ts";

function formatContextWindow(tokens: number): string {
	if (tokens >= 1_000_000) {
		return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
	}
	if (tokens >= 1_000) {
		return `${Math.round(tokens / 1_000)}K`;
	}
	return String(tokens);
}

const THEME_OPTIONS: ReadonlyArray<{
	mode: ThemeMode;
	label: string;
	icon: typeof Sun;
}> = [
	{ mode: "light", label: "亮色", icon: Sun },
	{ mode: "dark", label: "暗色", icon: Moon },
	{ mode: "system", label: "跟随系统", icon: Monitor },
];

export function TopBar() {
	const { themeMode, setThemeMode } = useTheme();
	const connectionState = useStudioStore((s) => s.connectionState);
	const runtimeMode = useStudioStore((s) => s.runtimeMode);
	const cwd = useStudioStore((s) => s.cwd);
	const model = useStudioStore((s) => s.model);
	const availableModels = useStudioStore((s) => s.availableModels);
	const thinkingLevel = useStudioStore((s) => s.thinkingLevel);
	const availableThinkingLevels = useStudioStore((s) => s.availableThinkingLevels);
	const isStreaming = useStudioStore((s) => s.isStreaming);
	const strictWriteProtection = useStudioStore((s) => s.strictWriteProtection);
	const pendingApprovalsCount = useStudioStore((s) => s.pendingApprovals.length);
	const leftSidebarOpen = useStudioStore((s) => s.leftSidebarOpen);
	const rightDrawerOpen = useStudioStore((s) => s.rightDrawerOpen);
	const toggleLeftSidebar = useStudioStore((s) => s.toggleLeftSidebar);
	const toggleRightDrawer = useStudioStore((s) => s.toggleRightDrawer);
	const sendCommand = useStudioStore((s) => s.sendCommand);

	const selectedModelKey = model ? `${model.provider}::${model.id}` : "";

	const handleModelChange = (value: string) => {
		const sepIndex = value.indexOf("::");
		if (sepIndex === -1) return;
		const provider = value.slice(0, sepIndex);
		const modelId = value.slice(sepIndex + 2);
		void sendCommand({ type: "set_model", provider, modelId });
	};

	const handleThinkingChange = (value: string) => {
		void sendCommand({
			type: "set_thinking_level",
			level: value as ThinkingLevel,
		});
	};

	const handleNewSession = () => {
		void sendCommand({ type: "new_session" });
	};

	return (
		<header className="flex h-13 shrink-0 items-center justify-between gap-3 border-b border-zinc-200/90 bg-white/90 px-3 backdrop-blur dark:border-zinc-800/80 dark:bg-zinc-950/90">
			{/* Left: Sidebar toggle + Brand + Runtime mode + CWD */}
			<div className="flex min-w-0 items-center gap-2.5">
				<button
					type="button"
					onClick={toggleLeftSidebar}
					title={leftSidebarOpen ? "收起左侧会话栏" : "展开左侧会话栏"}
					className={`rounded-md p-1.5 transition-colors ${
						leftSidebarOpen
							? "bg-zinc-200/80 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
							: "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-200"
					}`}
				>
					<PanelLeft className="h-4 w-4" />
				</button>

				<div className="flex items-center gap-2">
					<div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-500/10 text-indigo-600 ring-1 ring-indigo-500/25 dark:bg-indigo-500/15 dark:text-indigo-400 dark:ring-indigo-500/30">
						<Sparkles className="h-4 w-4" />
					</div>
					<span className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
						Pi Studio
					</span>
				</div>

				{/* Runtime Mode Badge */}
				<span
					title={
						runtimeMode === "real"
							? "已连接本地真实模型凭证"
							: "当前运行于内置免 Key 演示模式 (fauxProvider)"
					}
					className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold tracking-wide ring-1 ${
						runtimeMode === "real"
							? "bg-emerald-50 text-emerald-700 ring-emerald-600/25 dark:bg-emerald-500/10 dark:text-emerald-400 dark:ring-emerald-500/30"
							: "bg-amber-50 text-amber-700 ring-amber-600/25 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/30"
					}`}
				>
					<span
						className={`h-1.5 w-1.5 rounded-full ${
							runtimeMode === "real"
								? "bg-emerald-500 dark:bg-emerald-400"
								: "bg-amber-500 dark:bg-amber-400"
						}`}
					/>
					{runtimeMode === "real" ? "REAL" : "DEMO"}
				</span>

				{/* Connection Status */}
				<span
					className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] ${
						connectionState === "connected"
							? "text-zinc-500 dark:text-zinc-400"
							: connectionState === "reconnecting" || connectionState === "connecting"
								? "bg-amber-500/10 text-amber-700 dark:text-amber-300"
								: "bg-rose-500/10 text-rose-600 dark:text-rose-400"
					}`}
				>
					{connectionState === "connected" ? (
						<Wifi className="h-3.5 w-3.5 text-emerald-500 dark:text-emerald-400" />
					) : (
						<WifiOff className="h-3.5 w-3.5" />
					)}
					<span className="hidden sm:inline">
						{connectionState === "connected"
							? "已同步"
							: connectionState === "reconnecting"
								? "重连中..."
								: connectionState === "connecting"
									? "连接中..."
									: "已断开"}
					</span>
				</span>

				{/* Workspace CWD */}
				{cwd && (
					<div
						title={cwd}
						className="hidden max-w-xs items-center gap-1.5 truncate rounded-md border border-zinc-200/90 bg-zinc-100/70 px-2 py-1 text-xs text-zinc-600 xl:flex dark:border-zinc-800/80 dark:bg-zinc-900/60 dark:text-zinc-400"
					>
						<FolderGit2 className="h-3.5 w-3.5 shrink-0 text-zinc-400 dark:text-zinc-500" />
						<span className="truncate font-mono text-[11px]">{cwd}</span>
					</div>
				)}
			</div>

			{/* Right: Model selector + Thinking level + Theme Switcher + New Session + Inspector */}
			<div className="flex items-center gap-2">
				{/* Model Selector */}
				<div className="flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-2 py-1 dark:border-zinc-800 dark:bg-zinc-900/80">
					<Cpu className="h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
					<select
						aria-label="选择模型"
						value={selectedModelKey}
						disabled={availableModels.length === 0 || isStreaming}
						onChange={(e) => handleModelChange(e.target.value)}
						className="max-w-[210px] cursor-pointer truncate bg-transparent text-xs font-medium text-zinc-800 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 dark:text-zinc-200"
					>
						{availableModels.length === 0 && model && (
							<option
								value={`${model.provider}::${model.id}`}
								className="bg-white text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100"
							>
								{model.provider} / {model.name} ({formatContextWindow(model.contextWindow)})
							</option>
						)}
						{availableModels.map((item) => {
							const key = `${item.provider}::${item.id}`;
							return (
								<option
									key={key}
									value={key}
									className="bg-white text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100"
								>
									{item.provider} / {item.name} ({formatContextWindow(item.contextWindow)})
								</option>
							);
						})}
					</select>
				</div>

				{/* Thinking Level Selector */}
				<div className="hidden items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-2 py-1 md:flex dark:border-zinc-800 dark:bg-zinc-900/80">
					<BrainCircuit className="h-3.5 w-3.5 shrink-0 text-violet-600 dark:text-violet-400" />
					<select
						aria-label="思考深度"
						value={thinkingLevel}
						disabled={availableThinkingLevels.length === 0 || isStreaming}
						onChange={(e) => handleThinkingChange(e.target.value)}
						className="cursor-pointer bg-transparent text-xs font-medium text-zinc-800 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 dark:text-zinc-200"
					>
						{availableThinkingLevels.map((lvl) => (
							<option
								key={lvl}
								value={lvl}
								className="bg-white text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100"
							>
								Thinking: {lvl}
							</option>
						))}
					</select>
				</div>

				{/* One-Click Theme Switcher: 亮色 / 暗色 / 跟随系统 */}
				<div
					role="radiogroup"
					aria-label="主题切换"
					className="inline-flex items-center rounded-lg border border-zinc-200 bg-zinc-100/90 p-0.5 dark:border-zinc-800 dark:bg-zinc-900/90"
				>
					{THEME_OPTIONS.map((opt) => {
						const Icon = opt.icon;
						const active = themeMode === opt.mode;
						return (
							<button
								key={opt.mode}
								type="button"
								role="radio"
								aria-checked={active}
								title={`切换为「${opt.label}」主题`}
								onClick={() => setThemeMode(opt.mode)}
								className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-all ${
									active
										? "bg-white text-indigo-600 shadow-xs ring-1 ring-zinc-200/80 dark:bg-zinc-800 dark:text-indigo-300 dark:ring-zinc-700"
										: "text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
								}`}
							>
								<Icon className="h-3.5 w-3.5" />
								<span className="hidden lg:inline">{opt.label}</span>
							</button>
						);
					})}
				</div>

				{/* Strict Permission Gate Toggle */}
				<button
					type="button"
					disabled={connectionState !== "connected"}
					onClick={() =>
						void sendCommand({
							type: "set_strict_write_protection",
							enabled: !strictWriteProtection,
						})
					}
					title={
						strictWriteProtection
							? "严格拦截模式已开启：所有 bash/powershell 命令及文件修改均需人工审批"
							: "标准拦截模式：自动放行只读命令，拦截高危 bash 命令与全部 edit/write 文件修改"
					}
					className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50 ${
						strictWriteProtection
							? "border-amber-500/45 bg-amber-500/15 text-amber-800 dark:text-amber-200"
							: "border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700/80 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
					}`}
				>
					{strictWriteProtection ? (
						<ShieldAlert className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
					) : (
						<ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
					)}
					<span className="hidden xl:inline">
						{strictWriteProtection ? "严格拦截" : "标准审批"}
					</span>
					{pendingApprovalsCount > 0 && (
						<span className="rounded-full bg-amber-500 px-1.5 py-0.2 text-[10px] font-bold text-zinc-950">
							{pendingApprovalsCount}
						</span>
					)}
				</button>

				{/* New Session Button */}
				<button
					type="button"
					onClick={handleNewSession}
					disabled={connectionState !== "connected"}
					className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-800 shadow-2xs transition hover:border-zinc-300 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700/80 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-zinc-600 dark:hover:bg-zinc-800"
				>
					<Plus className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
					<span className="hidden sm:inline">新建会话</span>
				</button>

				{/* Right Inspector Drawer Toggle */}
				<button
					type="button"
					onClick={toggleRightDrawer}
					title={rightDrawerOpen ? "收起观测面板" : "展开观测面板"}
					className={`inline-flex items-center gap-1 rounded-md p-1.5 transition-colors ${
						rightDrawerOpen
							? "bg-zinc-200/80 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
							: "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-200"
					}`}
				>
					<Activity className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
					<PanelRight className="h-4 w-4" />
				</button>
			</div>
		</header>
	);
}
