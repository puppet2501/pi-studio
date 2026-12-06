import {
	AlertTriangle,
	Check,
	FileDiff,
	MessageSquareReply,
	OctagonX,
	ShieldAlert,
	Terminal,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useState } from "react";
import { useStudioStore } from "../../store/studio-store.ts";

interface ParsedDiffLine {
	kind: "header" | "hunk" | "add" | "del" | "context";
	oldLine: number | null;
	newLine: number | null;
	text: string;
}

function parseUnifiedDiff(patch: string): {
	lines: ParsedDiffLine[];
	additions: number;
	deletions: number;
} {
	const rawLines = patch.split(/\r?\n/);
	// Trim trailing empty newline produced by Diff.createTwoFilesPatch
	if (rawLines.length > 0 && rawLines.at(-1) === "") {
		rawLines.pop();
	}

	const lines: ParsedDiffLine[] = [];
	let additions = 0;
	let deletions = 0;
	let oldCursor = 0;
	let newCursor = 0;

	for (const line of rawLines) {
		if (
			line.startsWith("--- ") ||
			line.startsWith("+++ ") ||
			line.startsWith("Index: ") ||
			line.startsWith("===")
		) {
			lines.push({ kind: "header", oldLine: null, newLine: null, text: line });
			continue;
		}

		const hunkMatch = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line);
		if (hunkMatch) {
			oldCursor = Number.parseInt(hunkMatch[1], 10);
			newCursor = Number.parseInt(hunkMatch[2], 10);
			lines.push({ kind: "hunk", oldLine: null, newLine: null, text: line });
			continue;
		}

		if (line.startsWith("+")) {
			additions++;
			lines.push({
				kind: "add",
				oldLine: null,
				newLine: newCursor > 0 ? newCursor++ : null,
				text: line,
			});
			continue;
		}

		if (line.startsWith("-")) {
			deletions++;
			lines.push({
				kind: "del",
				oldLine: oldCursor > 0 ? oldCursor++ : null,
				newLine: null,
				text: line,
			});
			continue;
		}

		if (line.startsWith("\\")) {
			lines.push({ kind: "header", oldLine: null, newLine: null, text: line });
			continue;
		}

		lines.push({
			kind: "context",
			oldLine: oldCursor > 0 ? oldCursor++ : null,
			newLine: newCursor > 0 ? newCursor++ : null,
			text: line,
		});
	}

	return { lines, additions, deletions };
}

const FEEDBACK_PRESETS_DIFF = [
	"缩小修改范围，保留原有结构与注释",
	"请补充中文注释并改为更安全的实现",
	"先用 read 查看上下文确认无误后再修改",
];

const FEEDBACK_PRESETS_CMD = [
	"改用只读命令排查，不要删除或覆盖文件",
	"缩小命令作用目录，避免影响其他文件",
	"请先向我说明该命令的副作用再执行",
];

export function ApprovalModal() {
	const pendingApprovals = useStudioStore((s) => s.pendingApprovals);
	const sendCommand = useStudioStore((s) => s.sendCommand);

	const active = pendingApprovals[0] ?? null;
	const [feedback, setFeedback] = useState("");
	const [submitting, setSubmitting] = useState<
		"approve" | "retry" | "terminate" | null
	>(null);

	useEffect(() => {
		setFeedback("");
		setSubmitting(null);
	}, [active?.requestId]);

	const isDiff =
		active !== null &&
		(active.previewKind === "diff" ||
			active.toolName === "edit" ||
			active.toolName === "write");

	const parsedDiff = useMemo(() => {
		if (!active || !isDiff) return null;
		return parseUnifiedDiff(active.preview);
	}, [active, isDiff]);

	if (!active) {
		return null;
	}

	const decide = async (
		mode: "approve" | "retry" | "terminate",
	): Promise<void> => {
		if (submitting) return;
		setSubmitting(mode);
		try {
			await sendCommand({
				type: "approval_decide",
				requestId: active.requestId,
				approved: mode === "approve",
				terminate: mode === "terminate",
				feedback:
					mode === "approve"
						? undefined
						: feedback.trim() ||
							(mode === "retry"
								? "请调整方案，避免当前风险或修改方式"
								: undefined),
			});
		} finally {
			setSubmitting(null);
		}
	};

	const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
			e.preventDefault();
			void decide("retry");
		}
	};

	const presets = isDiff ? FEEDBACK_PRESETS_DIFF : FEEDBACK_PRESETS_CMD;

	return (
		<div
			role="dialog"
			aria-modal="true"
			aria-label="工具执行权限审批"
			className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/65 p-4 backdrop-blur-xs"
		>
			<div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-amber-500/40 bg-white shadow-2xl dark:border-amber-500/35 dark:bg-zinc-900">
				{/* Modal Header */}
				<div className="flex shrink-0 items-start justify-between gap-3 border-b border-zinc-200/90 bg-amber-50/70 px-5 py-3.5 dark:border-zinc-800 dark:bg-amber-950/20">
					<div className="flex min-w-0 items-start gap-3">
						<div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 ring-1 ring-amber-500/30 dark:text-amber-300">
							<ShieldAlert className="h-5 w-5" />
						</div>
						<div className="min-w-0">
							<div className="flex flex-wrap items-center gap-2">
								<h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
									Human-in-the-Loop 权限审批网关
								</h3>
								<span className="rounded-md bg-zinc-900 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-300 dark:bg-zinc-800">
									{active.toolName}
								</span>
								{pendingApprovals.length > 1 && (
									<span className="rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
										队列 1 / {pendingApprovals.length}
									</span>
								)}
							</div>
							<p className="mt-0.5 truncate text-xs text-zinc-600 dark:text-zinc-300">
								{active.summary}
							</p>
						</div>
					</div>
				</div>

				{/* Preview Body */}
				<div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5">
					{isDiff && parsedDiff ? (
						<div>
							<div className="mb-2 flex items-center justify-between text-xs">
								<span className="inline-flex items-center gap-1.5 font-medium text-zinc-700 dark:text-zinc-300">
									<FileDiff className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
									<span>Unified Diff 变更预览</span>
									{active.targetPath && (
										<code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
											{active.targetPath}
										</code>
									)}
								</span>
								<span className="inline-flex items-center gap-2 font-mono text-xs font-semibold">
									<span className="text-emerald-600 dark:text-emerald-400">
										+{parsedDiff.additions}
									</span>
									<span className="text-rose-600 dark:text-rose-400">
										-{parsedDiff.deletions}
									</span>
								</span>
							</div>

							<div className="max-h-72 overflow-auto rounded-xl border border-zinc-200 bg-zinc-950 font-mono text-[11px] leading-5 dark:border-zinc-800">
								{parsedDiff.lines.map((line, idx) => {
									if (line.kind === "header") {
										return (
											<div
												key={`d-${idx}`}
												className="border-b border-zinc-800/70 bg-zinc-900/90 px-3 py-0.5 text-zinc-400 whitespace-pre"
											>
												{line.text}
											</div>
										);
									}
									if (line.kind === "hunk") {
										return (
											<div
												key={`d-${idx}`}
												className="bg-indigo-950/45 px-3 py-0.5 text-indigo-300 whitespace-pre"
											>
												{line.text}
											</div>
										);
									}
									return (
										<div
											key={`d-${idx}`}
											className={`flex whitespace-pre ${
												line.kind === "add"
													? "bg-emerald-500/15 text-emerald-200"
													: line.kind === "del"
														? "bg-rose-500/15 text-rose-200"
														: "text-zinc-300"
											}`}
										>
											<span className="w-10 shrink-0 border-r border-zinc-800/70 px-1.5 text-right text-[10px] text-zinc-500 select-none">
												{line.oldLine ?? ""}
											</span>
											<span className="w-10 shrink-0 border-r border-zinc-800/70 px-1.5 text-right text-[10px] text-zinc-500 select-none">
												{line.newLine ?? ""}
											</span>
											<span className="px-2.5">{line.text || " "}</span>
										</div>
									);
								})}
							</div>
						</div>
					) : (
						<div className="space-y-2.5">
							{active.riskReason && (
								<div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-200">
									<AlertTriangle className="h-4 w-4 shrink-0 text-rose-500 dark:text-rose-400" />
									<span>触发策略：{active.riskReason}</span>
								</div>
							)}

							<div>
								<div className="mb-1.5 inline-flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300">
									<Terminal className="h-4 w-4 text-amber-600 dark:text-amber-400" />
									<span>待执行终端命令预览</span>
								</div>
								<pre className="max-h-60 overflow-auto rounded-xl border border-zinc-200 bg-zinc-950 p-3.5 font-mono text-xs leading-relaxed whitespace-pre-wrap text-amber-200 dark:border-zinc-800">
									$ {active.preview}
								</pre>
							</div>
						</div>
					)}

					{/* Feedback Box */}
					<div className="rounded-xl border border-zinc-200/90 bg-zinc-50/80 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
						<div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
							<label
								htmlFor="approval-feedback"
								className="text-xs font-medium text-zinc-700 dark:text-zinc-300"
							>
								打回修改意见（填写后点击「打回重做」，Agent 将收到原因并自动换方案）
							</label>
							<span className="text-[10px] text-zinc-400">
								Ctrl+Enter 快捷打回重做
							</span>
						</div>

						<div className="mb-2 flex flex-wrap gap-1.5">
							{presets.map((preset) => (
								<button
									key={preset}
									type="button"
									onClick={() => setFeedback(preset)}
									className="rounded-full border border-zinc-200 bg-white px-2.5 py-0.5 text-[11px] text-zinc-600 transition hover:border-indigo-400 hover:text-indigo-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:border-indigo-500/50 dark:hover:text-indigo-300"
								>
									{preset}
								</button>
							))}
						</div>

						<textarea
							id="approval-feedback"
							rows={2}
							value={feedback}
							onChange={(e) => setFeedback(e.target.value)}
							onKeyDown={handleKeyDown}
							placeholder="例如：请保留原有导出签名，或改用只读命令检查..."
							className="w-full resize-none rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:border-indigo-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500"
						/>
					</div>
				</div>

				{/* Action Footer */}
				<div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-zinc-200/90 bg-zinc-50/90 px-5 py-3.5 dark:border-zinc-800 dark:bg-zinc-950/80">
					<button
						type="button"
						disabled={submitting !== null}
						onClick={() => void decide("terminate")}
						className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-300"
					>
						<OctagonX className="h-4 w-4" />
						<span>拒绝并终止</span>
					</button>

					<div className="flex items-center gap-2.5">
						<button
							type="button"
							disabled={submitting !== null}
							onClick={() => void decide("retry")}
							className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-800 transition hover:bg-amber-500/25 disabled:opacity-50 dark:text-amber-200"
						>
							<MessageSquareReply className="h-4 w-4" />
							<span>填写修改意见打回重做</span>
						</button>

						<button
							type="button"
							disabled={submitting !== null}
							onClick={() => void decide("approve")}
							className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-500 disabled:opacity-50"
						>
							<Check className="h-4 w-4" />
							<span>批准执行</span>
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
