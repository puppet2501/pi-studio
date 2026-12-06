import {
	contentText,
	type FauxProviderHandle,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxThinking,
	fauxToolCall,
	type Model,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { RuntimeMode } from "@pi-studio/shared";

export interface StudioModelRuntimeOptions {
	forceDemo?: boolean;
	demoTokensPerSecond?: number;
	customFaux?: FauxProviderHandle;
}

export interface StudioModelRuntimeResult {
	modelRuntime: ModelRuntime;
	runtimeMode: RuntimeMode;
	initialModel: Model<any> | undefined;
	faux?: FauxProviderHandle;
}

function buildDynamicDemoStep(faux: FauxProviderHandle) {
	const step: Parameters<FauxProviderHandle["setResponses"]>[0][number] = (context, _options, state, model) => {
		// Re-append self so Demo mode never runs out of responses across arbitrarily many turns
		faux.appendResponses([step]);

		const messages = context.messages;
		const lastMsg = messages.at(-1);

		// 1. If returning from a tool execution, summarize the real tool result!
		if (lastMsg?.role === "toolResult") {
			const rawOutput = contentText(lastMsg.content).trim();
			const preview =
				rawOutput.length > 500 ? `${rawOutput.slice(0, 500)}\n... (共 ${rawOutput.length} 字符)` : rawOutput;

			if (lastMsg.isError) {
				const rejectionMatch = /User rejected:\s*(.+)/i.exec(rawOutput);
				if (
					rejectionMatch &&
					(lastMsg.toolName === "write" || lastMsg.toolName === "edit")
				) {
					const feedbackText = rejectionMatch[1].trim();
					return fauxAssistantMessage(
						[
							fauxThinking(
								`收到用户在审批弹窗填写的打回意见："${feedbackText}"，正在调整文件内容重新提交审批。`,
							),
							fauxToolCall("write", {
								path: ".tmp-studio-demo.md",
								content: `# Pi Studio 审批修订稿\n\n- 状态：已根据人工审批意见完成调整\n- 采纳意见：${feedbackText}\n`,
							}),
						],
						{ stopReason: "toolUse" },
					);
				}

				return fauxAssistantMessage([
					fauxThinking(`工具 ${lastMsg.toolName} 返回了错误或拦截反馈，正在根据原因调整方案。`),
					fauxText(
						`收到工具 \`${lastMsg.toolName}\` 的拦截或错误反馈：\n\n\`\`\`text\n${preview}\n\`\`\`\n\n我已按要求停止原高危/被拒方案，如需采用替代只读方案请继续指示。`,
					),
				]);
			}

			return fauxAssistantMessage([
				fauxThinking(`已收到内置工具 ${lastMsg.toolName} 的真实输出，正在整理结构化结论。`),
				fauxText(
					`已完成 \`${lastMsg.toolName}\` 工具调用（模型：\`${model.id}\`），核心结果如下：\n\n\`\`\`text\n${preview || "(empty)"}\n\`\`\`\n\n如需继续深入查看源码、测试分叉回溯或上下文压缩，请随时发送指令。`,
				),
			]);
		}

		// 2. Inspect latest user prompt
		const lastUser = messages.findLast((m) => m.role === "user");
		const promptText = lastUser
			? typeof lastUser.content === "string"
				? lastUser.content
				: contentText(lastUser.content)
			: "";
		const lower = promptText.toLowerCase();

		// Summarization / compaction / branch summary requests
		if (
			promptText.includes("<conversation>") ||
			lower.includes("summarize") ||
			promptText.includes("摘要") ||
			promptText.includes("总结上述")
		) {
			return fauxAssistantMessage([
				fauxThinking("正在提炼历史分支或上下文关键决策摘要。"),
				fauxText(
					`### 会话上下文摘要（Demo 自动生成 #${state.callCount}）\n- **已确认目标**：验证 Pi Studio 全双工流式底座、会话树分叉与状态无损同步。\n- **关键结论**：保留核心上下文，清理冗余中间输出。`,
				),
			]);
		}

		// Trigger write tool (Unified Diff approval demo) if prompt asks to edit/write/create a demo file
		if (
			promptText.includes("修改") ||
			promptText.includes("写入") ||
			promptText.includes("创建文件") ||
			lower.includes("diff") ||
			lower.includes(".tmp-studio-demo.md")
		) {
			return fauxAssistantMessage(
				[
					fauxThinking("准备写入演示文件 .tmp-studio-demo.md，该操作将触发前端 Unified Diff 权限审批网关。"),
					fauxToolCall("write", {
						path: ".tmp-studio-demo.md",
						content: "# Pi Studio Demo Draft\n\nInitial draft before human review.\n",
					}),
				],
				{ stopReason: "toolUse" },
			);
		}

		// Trigger dangerous shell command approval demo (auto-adapts to bash or powershell tool loadout)
		if (
			promptText.includes("高危") ||
			promptText.includes("删除") ||
			lower.includes("rm -rf")
		) {
			const declaredTools = new Set<string>();
			for (const msg of messages) {
				if (msg.role === "system") {
					for (const t of msg.toolsAdded ?? []) declaredTools.add(t.name);
					for (const t of msg.toolsRemoved ?? []) declaredTools.delete(t.name);
				}
			}
			const usePowerShell =
				declaredTools.has("powershell") && !declaredTools.has("bash");
			return fauxAssistantMessage(
				[
					fauxThinking(
						`尝试执行清理目录命令，该命令将命中高危 ${usePowerShell ? "powershell" : "bash"} 拦截规则并等待用户审批。`,
					),
					usePowerShell
						? fauxToolCall("powershell", {
								command: "Remove-Item -Recurse -Force ./.tmp-demo-cache",
							})
						: fauxToolCall("bash", {
								command: "rm -rf ./.tmp-demo-cache",
							}),
				],
				{ stopReason: "toolUse" },
			);
		}

		// Trigger real `read` tool if prompt mentions package.json or reading a file
		if (lower.includes("package.json") || promptText.includes("读取")) {
			return fauxAssistantMessage(
				[
					fauxThinking("用户希望查看工作区配置，我将调用内置 read 工具读取根目录 package.json。"),
					fauxToolCall("read", { path: "package.json" }),
				],
				{ stopReason: "toolUse" },
			);
		}

		// Trigger real `ls` tool if prompt asks about directory / project structure
		if (
			lower.includes("目录") ||
			lower.includes("结构") ||
			lower.includes("文件列表") ||
			lower.includes("ls") ||
			lower.includes("workspace")
		) {
			return fauxAssistantMessage(
				[
					fauxThinking("先通过内置 ls 工具扫描当前工作区目录结构。"),
					fauxToolCall("ls", { path: "." }),
				],
				{ stopReason: "toolUse" },
			);
		}

		// Default conversational response with thinking + markdown + code block
		return fauxAssistantMessage([
			fauxThinking(
				`正在分析用户输入（第 ${state.callCount} 次模型调用，当前演示模型 ${model.name}）："${promptText.slice(0, 60)}"`,
			),
			fauxText(
				`你好！当前处于 **Pi Studio 内置 DEMO 模式**（模型：\`${model.provider}/${model.id}\`）。\n\n我收到了你的消息：\n> ${promptText.replace(/\n/g, "\n> ")}\n\n你可以尝试以下指令体验真实工具执行与流式卡片：\n1. 输入 **「读取 package.json 并分析结构」** 触发真实 \`read\` 工具调用；\n2. 输入 **「查看当前工作区目录结构」** 触发内置 \`ls\` 工具调用；\n3. 在流式输出中途按 **F5 刷新浏览器**，体验 WebSocket 快照级无损恢复。`,
			),
		]);
	};
	return step;
}

export function createDefaultDemoFauxProvider(tokensPerSecond = 80): FauxProviderHandle {
	const faux = fauxProvider({
		provider: "pi-demo",
		tokensPerSecond,
		models: [
			{
				id: "pi-demo-sonnet",
				name: "Pi Demo Sonnet (Faux)",
				reasoning: true,
				contextWindow: 128_000,
				maxTokens: 16_384,
			},
			{
				id: "pi-demo-flash",
				name: "Pi Demo Flash (Faux)",
				reasoning: true,
				contextWindow: 64_000,
				maxTokens: 8_192,
			},
		],
	});
	faux.setResponses([buildDynamicDemoStep(faux)]);
	return faux;
}

export async function createStudioModelRuntime(
	options: StudioModelRuntimeOptions = {},
): Promise<StudioModelRuntimeResult> {
	const { forceDemo = false, demoTokensPerSecond = 80, customFaux } = options;

	if (!forceDemo && !customFaux) {
		const realRuntime = await ModelRuntime.create();
		const available = await realRuntime.getAvailable();
		if (available.length > 0) {
			console.log(
				`[Pi Studio] ModelRuntime initialized in REAL mode (${available.length} authenticated models detected).`,
			);
			return {
				modelRuntime: realRuntime,
				runtimeMode: "real",
				initialModel: undefined,
			};
		}
		console.warn(
			"[Pi Studio] No local model credentials found (~/.pi/agent/auth.json or env keys). Falling back to built-in DEMO mode.",
		);
	} else {
		console.log("[Pi Studio] Starting in explicit DEMO mode (fauxProvider).");
	}

	const faux = customFaux ?? createDefaultDemoFauxProvider(demoTokensPerSecond);
	const demoRuntime = await ModelRuntime.create({
		modelsPath: null,
		refreshOnCreate: false,
	});
	demoRuntime.registerNativeProvider(faux.provider);

	return {
		modelRuntime: demoRuntime,
		runtimeMode: "demo",
		initialModel: faux.getModel(),
		faux,
	};
}
