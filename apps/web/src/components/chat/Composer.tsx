import {
	CornerDownRight,
	FastForward,
	ListEnd,
	Send,
	Square,
	Trash2,
	X,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useStudioStore } from "../../store/studio-store.ts";

export function Composer() {
	const [text, setText] = useState("");
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);

	const connectionState = useStudioStore((s) => s.connectionState);
	const isStreaming = useStudioStore((s) => s.isStreaming);
	const isCompacting = useStudioStore((s) => s.isCompacting);
	const queues = useStudioStore((s) => s.queues);
	const editorPrefill = useStudioStore((s) => s.editorPrefill);
	const consumeEditorPrefill = useStudioStore((s) => s.consumeEditorPrefill);
	const lastError = useStudioStore((s) => s.lastError);
	const clearError = useStudioStore((s) => s.clearError);
	const sendCommand = useStudioStore((s) => s.sendCommand);

	useEffect(() => {
		if (!editorPrefill) return;
		setText(editorPrefill.text);
		consumeEditorPrefill();
		requestAnimationFrame(() => {
			const el = textareaRef.current;
			if (!el) return;
			el.focus();
			el.style.height = "auto";
			el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
		});
	}, [editorPrefill, consumeEditorPrefill]);

	const isConnected = connectionState === "connected";
	const totalQueued = queues.steering.length + queues.followUp.length;

	const resetHeight = () => {
		if (textareaRef.current) {
			textareaRef.current.style.height = "auto";
		}
	};

	const handleSendPrompt = async () => {
		const trimmed = text.trim();
		if (!trimmed || !isConnected || isStreaming || isCompacting) return;
		setText("");
		resetHeight();
		try {
			await sendCommand({ type: "prompt", text: trimmed });
		} catch {
			// Restore draft if preflight failed
			setText(trimmed);
		}
	};

	const handleSteer = async () => {
		const trimmed = text.trim();
		if (!trimmed || !isConnected || !isStreaming) return;
		setText("");
		resetHeight();
		await sendCommand({ type: "steer", text: trimmed });
	};

	const handleFollowUp = async () => {
		const trimmed = text.trim();
		if (!trimmed || !isConnected || !isStreaming) return;
		setText("");
		resetHeight();
		await sendCommand({ type: "follow_up", text: trimmed });
	};

	const handleAbort = () => {
		if (!isConnected) return;
		void sendCommand({ type: "abort" });
	};

	const handleClearQueue = () => {
		if (!isConnected) return;
		void sendCommand({ type: "clear_queue" });
	};

	const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.key === "Escape" && isStreaming) {
			e.preventDefault();
			handleAbort();
			return;
		}

		if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
			e.preventDefault();
			if (!isStreaming) {
				void handleSendPrompt();
			} else if (e.altKey) {
				void handleFollowUp();
			} else {
				void handleSteer();
			}
		}
	};

	return (
		<div className="shrink-0 border-t border-zinc-200/90 bg-white/95 px-4 pt-2.5 pb-4 backdrop-blur sm:px-6 dark:border-zinc-800/80 dark:bg-zinc-950/95">
			<div className="mx-auto max-w-4xl space-y-2">
				{/* Error Banner */}
				{lastError && (
					<div className="flex items-center justify-between gap-2 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200">
						<span className="truncate">{lastError}</span>
						<button
							type="button"
							onClick={clearError}
							className="rounded p-0.5 text-rose-600 hover:bg-rose-200/60 dark:text-rose-300 dark:hover:bg-rose-500/20"
						>
							<X className="h-3.5 w-3.5" />
						</button>
					</div>
				)}

				{/* Queued Steering / Follow-up Capsules */}
				{totalQueued > 0 && (
					<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900/70">
						<div className="flex flex-wrap items-center gap-1.5">
							{queues.steering.map((msg, idx) => (
								<span
									key={`steer-${idx}-${msg.slice(0, 12)}`}
									className="inline-flex max-w-xs items-center gap-1 truncate rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
								>
									<FastForward className="h-3 w-3 shrink-0 text-amber-600 dark:text-amber-400" />
									<span className="font-semibold">Steer:</span>
									<span className="truncate">{msg}</span>
								</span>
							))}
							{queues.followUp.map((msg, idx) => (
								<span
									key={`follow-${idx}-${msg.slice(0, 12)}`}
									className="inline-flex max-w-xs items-center gap-1 truncate rounded-full border border-indigo-300 bg-indigo-50 px-2.5 py-0.5 text-[11px] text-indigo-800 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-200"
								>
									<ListEnd className="h-3 w-3 shrink-0 text-indigo-600 dark:text-indigo-400" />
									<span className="font-semibold">Follow-up:</span>
									<span className="truncate">{msg}</span>
								</span>
							))}
						</div>

						<button
							type="button"
							onClick={handleClearQueue}
							className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
						>
							<Trash2 className="h-3 w-3" />
							<span>清空队列</span>
						</button>
					</div>
				)}

				{/* Input Box */}
				<div
					className={`rounded-2xl border bg-zinc-50/90 p-2.5 shadow-2xs transition-colors dark:bg-zinc-900/70 dark:shadow-inner ${
						isStreaming
							? "border-indigo-400/70 focus-within:border-indigo-500 dark:border-indigo-500/35 dark:focus-within:border-indigo-400/60"
							: "border-zinc-200 focus-within:border-zinc-400 dark:border-zinc-800 dark:focus-within:border-zinc-600"
					}`}
				>
					<textarea
						ref={textareaRef}
						rows={2}
						value={text}
						disabled={!isConnected}
						placeholder={
							!isConnected
								? "正在连接 Pi Studio 服务端..."
								: isStreaming
									? "Agent 正在运行中：输入文本按 Enter 立即纠偏 (Steer)，Alt+Enter 完成后追加 (Follow-up)..."
									: "输入编程任务或问题（Enter 发送，Shift+Enter 换行）..."
						}
						onChange={(e) => {
							setText(e.target.value);
							e.target.style.height = "auto";
							e.target.style.height = `${Math.min(e.target.scrollHeight, 180)}px`;
						}}
						onKeyDown={handleKeyDown}
						className="w-full resize-none bg-transparent px-1.5 py-1 text-sm leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 dark:text-zinc-100 dark:placeholder:text-zinc-500"
					/>

					<div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200/80 pt-2 dark:border-zinc-800/70">
						<div className="flex items-center gap-2 text-[11px] text-zinc-500">
							<CornerDownRight className="h-3 w-3" />
							{isStreaming ? (
								<span>
									运行态支持{" "}
									<strong className="text-amber-700 dark:text-amber-300">Steer</strong>{" "}
									轮间插队纠偏与{" "}
									<strong className="text-indigo-700 dark:text-indigo-300">
										Follow-up
									</strong>{" "}
									空闲追加
								</span>
							) : (
								<span>Enter 发送 · Shift+Enter 换行 · 刷新页面无损恢复</span>
							)}
						</div>

						<div className="flex items-center gap-2">
							{isStreaming ? (
								<>
									<button
										type="button"
										disabled={!text.trim() || !isConnected}
										onClick={() => void handleSteer()}
										title="当前轮次工具执行完立即注入 (Enter)"
										className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 transition hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-amber-500/35 dark:bg-amber-500/15 dark:text-amber-200 dark:hover:bg-amber-500/25"
									>
										<FastForward className="h-3.5 w-3.5" />
										<span>立即纠偏 (Steer)</span>
									</button>

									<button
										type="button"
										disabled={!text.trim() || !isConnected}
										onClick={() => void handleFollowUp()}
										title="等待当前任务全部结束后追加执行 (Alt+Enter)"
										className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-800 transition hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-indigo-500/35 dark:bg-indigo-500/15 dark:text-indigo-200 dark:hover:bg-indigo-500/25"
									>
										<ListEnd className="h-3.5 w-3.5" />
										<span>完成后追加 (Follow-up)</span>
									</button>

									<button
										type="button"
										onClick={handleAbort}
										title="立即终止当前运行 (Esc)"
										className="inline-flex items-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 dark:border-rose-500/40 dark:bg-rose-500/20 dark:text-rose-200 dark:hover:bg-rose-500/30"
									>
										<Square className="h-3.5 w-3.5 fill-current" />
										<span>终止运行</span>
									</button>
								</>
							) : (
								<button
									type="button"
									disabled={!text.trim() || !isConnected || isCompacting}
									onClick={() => void handleSendPrompt()}
									className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-400 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500"
								>
									<Send className="h-3.5 w-3.5" />
									<span>发送指令</span>
								</button>
							)}
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}
