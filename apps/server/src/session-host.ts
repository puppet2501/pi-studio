import { contentText, type FauxProviderHandle, type Model } from "@earendil-works/pi-ai";
import {
	type AgentSession,
	type AgentSessionEvent,
	type AgentSessionRuntime,
	type CreateAgentSessionRuntimeFactory,
	createAgentSessionFromServices,
	createAgentSessionRuntime,
	createAgentSessionServices,
	estimateTokens,
	type ExtensionFactory,
	getAgentDir,
	type ModelRuntime,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
	createHarnessExtension,
	type HarnessExtensionOptions,
} from "@pi-studio/harness-pack";
import type {
	ActiveToolExecutionSnapshot,
	ClientCommand,
	ModelSummary,
	RuntimeMode,
	ServerPacket,
	StudioSnapshot,
} from "@pi-studio/shared";
import { createStudioModelRuntime } from "./model-runtime-factory.ts";
import { ApprovalBroker, createPermissionGateExtension } from "./permission-gate.ts";

export interface StudioSessionHostOptions {
	cwd?: string;
	agentDir?: string;
	sessionDir?: string;
	forceDemo?: boolean;
	demoTokensPerSecond?: number;
	customFaux?: FauxProviderHandle;
	inMemorySession?: boolean;
	/** Options for `@pi-studio/harness-pack`, or `false` to disable. Enabled by default. */
	harness?: HarnessExtensionOptions | false;
}

export type PacketListener = (packet: ServerPacket) => void;

function toModelSummary(model: Model<any>): ModelSummary {
	return {
		provider: model.provider,
		id: model.id,
		name: model.name,
		contextWindow: model.contextWindow,
		reasoning: model.reasoning,
	};
}

function extractPartialToolOutput(partialResult: unknown): string {
	if (!partialResult || typeof partialResult !== "object") return "";
	const content = (partialResult as { content?: unknown }).content;
	if (!Array.isArray(content)) return "";
	return contentText(content);
}

export class StudioSessionHost {
	readonly runtimeMode: RuntimeMode;
	readonly modelRuntime: ModelRuntime;
	readonly runtime: AgentSessionRuntime;
	readonly approvalBroker: ApprovalBroker;
	readonly faux?: FauxProviderHandle;

	private readonly sessionDir?: string;
	private readonly listeners = new Set<PacketListener>();
	private readonly activeToolExecutions = new Map<string, ActiveToolExecutionSnapshot>();
	private cachedAvailableModels: ModelSummary[] = [];
	private unsubscribeSession?: () => void;

	private constructor(params: {
		runtimeMode: RuntimeMode;
		modelRuntime: ModelRuntime;
		runtime: AgentSessionRuntime;
		approvalBroker: ApprovalBroker;
		sessionDir?: string;
		faux?: FauxProviderHandle;
	}) {
		this.runtimeMode = params.runtimeMode;
		this.modelRuntime = params.modelRuntime;
		this.runtime = params.runtime;
		this.approvalBroker = params.approvalBroker;
		this.sessionDir = params.sessionDir;
		this.faux = params.faux;

		this.approvalBroker.setCallbacks({
			onRequested: (approval) => {
				this.broadcast({
					type: "approval_requested",
					sessionId: this.session.sessionId,
					approval,
				});
			},
			onResolved: (requestId) => {
				this.broadcast({
					type: "approval_resolved",
					sessionId: this.session.sessionId,
					requestId,
				});
			},
		});
	}

	static async create(options: StudioSessionHostOptions = {}): Promise<StudioSessionHost> {
		const cwd = options.cwd ?? process.cwd();
		const agentDir = options.agentDir ?? getAgentDir();

		const { modelRuntime, runtimeMode, initialModel, faux } = await createStudioModelRuntime({
			forceDemo: options.forceDemo,
			demoTokensPerSecond: options.demoTokensPerSecond,
			customFaux: options.customFaux,
		});

		const approvalBroker = new ApprovalBroker();
		const permissionExtension = createPermissionGateExtension(approvalBroker);

		const createRuntime: CreateAgentSessionRuntimeFactory = async ({
			cwd: targetCwd,
			agentDir: targetAgentDir,
			sessionManager,
			sessionStartEvent,
		}) => {
			const extensionFactories: ExtensionFactory[] = [permissionExtension];
			if (options.harness !== false) {
				extensionFactories.push(createHarnessExtension(options.harness));
			}

			const services = await createAgentSessionServices({
				cwd: targetCwd,
				agentDir: targetAgentDir,
				modelRuntime,
				resourceLoaderOptions: {
					extensionFactories,
				},
			});

			const restoredModelRef = sessionManager.buildSessionContext().model;
			const resolvedRestoredModel = restoredModelRef
				? modelRuntime.getModel(restoredModelRef.provider, restoredModelRef.modelId)
				: undefined;

			const created = await createAgentSessionFromServices({
				services,
				sessionManager,
				sessionStartEvent,
				model: resolvedRestoredModel ?? initialModel,
			});

			return {
				...created,
				services,
				diagnostics: services.diagnostics,
			};
		};

		const sessionManager = options.inMemorySession
			? SessionManager.inMemory(cwd)
			: SessionManager.create(cwd, options.sessionDir);

		const runtime = await createAgentSessionRuntime(createRuntime, {
			cwd,
			agentDir,
			sessionManager,
		});

		const host = new StudioSessionHost({
			runtimeMode,
			modelRuntime,
			runtime,
			approvalBroker,
			sessionDir: options.sessionDir,
			faux,
		});

		runtime.setBeforeSessionInvalidate(() => {
			host.approvalBroker.cancelAll("Session invalidated");
			host.unsubscribeSession?.();
			host.unsubscribeSession = undefined;
			host.activeToolExecutions.clear();
		});

		runtime.setRebindSession(async (nextSession) => {
			await host.bindActiveSession(nextSession, true);
		});

		await host.bindActiveSession(runtime.session, false);
		return host;
	}

	get session(): AgentSession {
		return this.runtime.session;
	}

	get cwd(): string {
		return this.runtime.cwd;
	}

	subscribe(listener: PacketListener): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	private broadcast(packet: ServerPacket): void {
		for (const listener of this.listeners) {
			listener(packet);
		}
	}

	broadcastSnapshot(): void {
		this.broadcast({
			type: "snapshot",
			data: this.getSnapshot(),
		});
	}

	private async refreshAvailableModels(): Promise<void> {
		const models =
			this.runtimeMode === "demo" && this.faux
				? await this.modelRuntime.getAvailable(this.faux.provider.id)
				: await this.modelRuntime.getAvailable();
		this.cachedAvailableModels = models.map((m) => toModelSummary(m));
	}

	private async bindActiveSession(session: AgentSession, emitSnapshot: boolean): Promise<void> {
		this.unsubscribeSession?.();
		this.activeToolExecutions.clear();
		this.approvalBroker.cancelAll("Session switched");

		await session.bindExtensions({ mode: "rpc" });
		await this.refreshAvailableModels();

		this.unsubscribeSession = session.subscribe((event) => {
			this.handleSessionEvent(session, event);
		});

		if (emitSnapshot) {
			this.broadcastSnapshot();
		}
	}

	private handleSessionEvent(session: AgentSession, event: AgentSessionEvent): void {
		switch (event.type) {
			case "tool_execution_start": {
				this.activeToolExecutions.set(event.toolCallId, {
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					args: event.args,
					partialOutput: "",
					startedAt: Date.now(),
					parentToolCallId: event.parentToolCallId,
				});
				break;
			}
			case "tool_execution_update": {
				const existing = this.activeToolExecutions.get(event.toolCallId);
				const partialOutput = extractPartialToolOutput(event.partialResult);
				if (existing) {
					existing.partialOutput = partialOutput;
				} else {
					this.activeToolExecutions.set(event.toolCallId, {
						toolCallId: event.toolCallId,
						toolName: event.toolName,
						args: event.args,
						partialOutput,
						startedAt: Date.now(),
						parentToolCallId: event.parentToolCallId,
					});
				}
				break;
			}
			case "tool_execution_end": {
				this.activeToolExecutions.delete(event.toolCallId);
				break;
			}
			case "agent_settled": {
				this.activeToolExecutions.clear();
				void this.broadcastSessionsList().catch(() => {});
				break;
			}
		}

		this.broadcast({
			type: "session_event",
			sessionId: session.sessionId,
			event,
		});

		if (
			event.type === "entry_appended" ||
			event.type === "compaction_end" ||
			event.type === "agent_settled"
		) {
			this.broadcast({
				type: "tree_updated",
				sessionId: session.sessionId,
				tree: session.sessionManager.getTree(),
				leafId: session.sessionManager.getLeafId(),
			});
			this.broadcast({
				type: "stats_updated",
				sessionId: session.sessionId,
				stats: session.getSessionStats(),
				systemPrompt: session.systemPrompt,
			});
		}
	}

	getSnapshot(): StudioSnapshot {
		const session = this.session;
		return {
			runtimeMode: this.runtimeMode,
			sessionId: session.sessionId,
			sessionFile: session.sessionFile,
			sessionName: session.sessionName,
			cwd: this.runtime.cwd,
			model: session.model ? toModelSummary(session.model) : null,
			availableModels: this.cachedAvailableModels,
			availableThinkingLevels: session.getAvailableThinkingLevels(),
			thinkingLevel: session.thinkingLevel,
			isStreaming: session.isStreaming,
			isCompacting: session.isCompacting,
			messages: session.messages,
			streamingMessage: session.state.streamingMessage,
			pendingToolCallIds: Array.from(session.state.pendingToolCalls),
			activeToolExecutions: Array.from(this.activeToolExecutions.values()),
			queues: {
				steering: [...session.getSteeringMessages()],
				followUp: [...session.getFollowUpMessages()],
			},
			pendingApprovals: this.approvalBroker.getPendingPayloads(),
			strictWriteProtection: this.approvalBroker.isStrictWriteProtection(),
			tree: session.sessionManager.getTree(),
			leafId: session.sessionManager.getLeafId(),
			stats: session.getSessionStats(),
			compactionSettings: session.settingsManager.getCompactionSettings(session.model),
			systemPrompt: session.systemPrompt,
		};
	}

	private async dispatchPrompt(text: string): Promise<void> {
		const trimmed = text.trim();
		if (!trimmed) {
			throw new Error("Prompt text must not be empty.");
		}

		await new Promise<void>((resolve, reject) => {
			let settled = false;
			const finishOk = () => {
				if (!settled) {
					settled = true;
					resolve();
				}
			};

			this.session
				.prompt(trimmed, {
					source: "rpc",
					preflightResult: () => finishOk(),
				})
				.then(finishOk)
				.catch((err: unknown) => {
					if (!settled) {
						settled = true;
						reject(err);
					} else {
						console.error("[Pi Studio] Error during active agent run:", err);
					}
				});
		});
	}

	async handleCommand(
		command: ClientCommand,
		sendToCaller?: (packet: ServerPacket) => void,
	): Promise<void> {
		switch (command.type) {
			case "prompt": {
				await this.dispatchPrompt(command.text);
				return;
			}
			case "steer": {
				await this.session.steer(command.text, undefined, { source: "rpc" });
				return;
			}
			case "follow_up": {
				await this.session.followUp(command.text, undefined, { source: "rpc" });
				return;
			}
			case "clear_queue": {
				this.session.clearQueue();
				return;
			}
			case "abort": {
				this.approvalBroker.cancelAll("Aborted by user");
				await this.session.abort();
				return;
			}
			case "compact": {
				await this.runManualCompaction(command.customInstructions);
				this.broadcastSnapshot();
				return;
			}
			case "navigate_tree": {
				const result = await this.session.navigateTree(command.entryId, {
					summarize: command.summarize,
				});
				if (!result.cancelled) {
					this.broadcastSnapshot();
					if (result.editorText !== undefined && sendToCaller) {
						sendToCaller({
							type: "editor_prefill",
							text: result.editorText,
						});
					}
				}
				return;
			}
			case "new_session": {
				await this.runtime.newSession();
				await this.broadcastSessionsList();
				return;
			}
			case "switch_session": {
				await this.runtime.switchSession(command.sessionPath);
				await this.broadcastSessionsList();
				return;
			}
			case "fork_session": {
				await this.runtime.fork(command.entryId, { position: "at" });
				await this.broadcastSessionsList();
				return;
			}
			case "set_model": {
				const target = this.modelRuntime.getModel(command.provider, command.modelId);
				if (!target) {
					throw new Error(`Model not found: ${command.provider}/${command.modelId}`);
				}
				await this.session.setModel(target);
				this.broadcastSnapshot();
				return;
			}
			case "set_thinking_level": {
				this.session.setThinkingLevel(command.level);
				this.broadcastSnapshot();
				return;
			}
			case "set_strict_write_protection": {
				this.approvalBroker.setStrictWriteProtection(command.enabled);
				this.broadcastSnapshot();
				return;
			}
			case "approval_decide": {
				this.approvalBroker.decide(command.requestId, {
					approved: command.approved,
					feedback: command.feedback,
					terminate: command.terminate,
				});
				return;
			}
			case "list_sessions": {
				const sessions = await SessionManager.list(
					this.runtime.cwd,
					this.sessionDir ?? this.session.sessionManager.getSessionDir(),
				);
				const packet: ServerPacket = { type: "sessions_list", sessions };
				if (sendToCaller) {
					sendToCaller(packet);
				} else {
					this.broadcast(packet);
				}
				return;
			}
		}
	}

	private async runManualCompaction(customInstructions?: string): Promise<void> {
		const msgs = this.session.messages;
		const userTurnCount = msgs.filter((m) => m.role === "user").length;
		const effectiveCompaction = this.session.settingsManager.getCompactionSettings(
			this.session.model,
		);
		const totalMsgTokens = msgs.reduce((sum, item) => sum + estimateTokens(item), 0);

		// Default keepRecentTokens (20k) skips short multi-turn sessions; when the user
		// explicitly triggers manual /compact in Web Studio and >=2 user turns exist,
		// temporarily lower keepRecentTokens to the latest turn's size so earlier turns compact cleanly in one pass.
		if (userTurnCount >= 2 && totalMsgTokens <= effectiveCompaction.keepRecentTokens) {
			let lastUserIdx = -1;
			for (let i = msgs.length - 1; i >= 0; i--) {
				if (msgs[i].role === "user") {
					lastUserIdx = i;
					break;
				}
			}
			const lastTurnTokens =
				lastUserIdx > 0
					? Math.max(
							1,
							msgs
								.slice(lastUserIdx)
								.reduce((sum, item) => sum + estimateTokens(item), 0),
						)
					: 1;

			const prevCompaction = this.session.settingsManager.getSettings().compaction;
			this.session.settingsManager.applyOverrides({
				compaction: {
					...prevCompaction,
					keepRecentTokens: lastTurnTokens,
				},
			});
			try {
				await this.session.compact(customInstructions);
				return;
			} finally {
				this.session.settingsManager.applyOverrides({
					compaction: prevCompaction,
				});
			}
		}

		await this.session.compact(customInstructions);
	}

	async broadcastSessionsList(): Promise<void> {
		if (!this.session.sessionManager.isPersisted()) return;
		const sessions = await SessionManager.list(
			this.runtime.cwd,
			this.sessionDir ?? this.session.sessionManager.getSessionDir(),
		);
		this.broadcast({ type: "sessions_list", sessions });
	}

	async dispose(): Promise<void> {
		this.approvalBroker.cancelAll("Host disposed");
		this.unsubscribeSession?.();
		this.unsubscribeSession = undefined;
		this.listeners.clear();
		await this.runtime.dispose();
	}
}
