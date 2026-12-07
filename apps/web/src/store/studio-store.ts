import type {
	ActiveToolExecutionSnapshot,
	AgentMessage,
	AgentSessionEvent,
	ApprovalRequestPayload,
	CompactionConfigSummary,
	ModelSummary,
	RuntimeMode,
	SerializedSessionInfo,
	ServerPacket,
	SessionStats,
	SessionTreeNode,
	StudioSnapshot,
	ThinkingLevel,
} from "@pi-studio/shared";
import { create } from "zustand";
import {
	type ClientCommandPayload,
	type ConnectionState,
	StudioWSClient,
} from "../lib/ws-client.ts";

function extractPartialResultText(partialResult: unknown): string {
	if (!partialResult || typeof partialResult !== "object") return "";
	const content = (partialResult as { content?: unknown }).content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) => {
			if (part && typeof part === "object" && (part as { type?: unknown }).type === "text") {
				return String((part as { text?: unknown }).text ?? "");
			}
			return "";
		})
		.join("");
}

function isSameFinalizedMessage(a: AgentMessage | undefined, b: AgentMessage): boolean {
	if (!a || a.role !== b.role) return false;
	if ("timestamp" in a && "timestamp" in b && a.timestamp !== b.timestamp) {
		return false;
	}
	if (a.role === "toolResult" && b.role === "toolResult") {
		return a.toolCallId === b.toolCallId;
	}
	if (a.role === "assistant" && b.role === "assistant") {
		return a.timestamp === b.timestamp && a.model === b.model;
	}
	return "timestamp" in a && "timestamp" in b && a.timestamp === b.timestamp;
}

const EMPTY_STATS: SessionStats = {
	sessionFile: undefined,
	sessionId: "",
	userMessages: 0,
	assistantMessages: 0,
	toolCalls: 0,
	toolResults: 0,
	totalMessages: 0,
	tokens: {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		total: 0,
	},
	cost: 0,
};

export interface StudioState {
	connectionState: ConnectionState;
	hasSnapshot: boolean;
	runtimeMode: RuntimeMode;
	sessionId: string;
	sessionFile?: string;
	sessionName?: string;
	cwd: string;
	model: ModelSummary | null;
	availableModels: ModelSummary[];
	availableThinkingLevels: ThinkingLevel[];
	thinkingLevel: ThinkingLevel;
	isStreaming: boolean;
	isCompacting: boolean;
	messages: AgentMessage[];
	streamingMessage?: AgentMessage;
	pendingToolCallIds: string[];
	activeToolExecutions: Record<string, ActiveToolExecutionSnapshot>;
	queues: {
		steering: readonly string[];
		followUp: readonly string[];
	};
	pendingApprovals: ApprovalRequestPayload[];
	strictWriteProtection: boolean;
	tree: SessionTreeNode[];
	leafId: string | null;
	stats: SessionStats;
	compactionSettings?: CompactionConfigSummary;
	lastCompactionResult: {
		reason: "manual" | "threshold" | "overflow";
		tokensBefore: number;
		estimatedTokensAfter?: number;
		timestamp: number;
	} | null;
	systemPrompt: string;
	sessionsList: SerializedSessionInfo[];
	editorPrefill: { text: string; seq: number } | null;
	lastError: string | null;

	// UI layout toggles
	leftSidebarOpen: boolean;
	leftSidebarWide: boolean;
	rightDrawerOpen: boolean;
	rightDrawerWide: boolean;

	// Actions
	connect: () => void;
	disconnect: () => void;
	sendCommand: (command: ClientCommandPayload, timeoutMs?: number) => Promise<void>;
	clearError: () => void;
	consumeEditorPrefill: () => void;
	toggleLeftSidebar: () => void;
	toggleLeftSidebarWide: () => void;
	toggleRightDrawer: () => void;
	toggleRightDrawerWide: () => void;
	applyPacket: (packet: ServerPacket) => void;
}

let singletonClient: StudioWSClient | null = null;

function buildActiveToolMap(
	items: ActiveToolExecutionSnapshot[],
): Record<string, ActiveToolExecutionSnapshot> {
	const map: Record<string, ActiveToolExecutionSnapshot> = {};
	for (const item of items) {
		map[item.toolCallId] = item;
	}
	return map;
}

function applySnapshotToState(
	prevSessionId: string,
	prevLastCompaction: StudioState["lastCompactionResult"],
	snapshot: StudioSnapshot,
): Partial<StudioState> {
	return {
		hasSnapshot: true,
		runtimeMode: snapshot.runtimeMode,
		sessionId: snapshot.sessionId,
		sessionFile: snapshot.sessionFile,
		sessionName: snapshot.sessionName,
		cwd: snapshot.cwd,
		model: snapshot.model,
		availableModels: snapshot.availableModels,
		availableThinkingLevels: snapshot.availableThinkingLevels,
		thinkingLevel: snapshot.thinkingLevel,
		isStreaming: snapshot.isStreaming,
		isCompacting: snapshot.isCompacting,
		messages: snapshot.messages,
		streamingMessage: snapshot.streamingMessage,
		pendingToolCallIds: snapshot.pendingToolCallIds,
		activeToolExecutions: buildActiveToolMap(snapshot.activeToolExecutions),
		queues: {
			steering: [...snapshot.queues.steering],
			followUp: [...snapshot.queues.followUp],
		},
		pendingApprovals: snapshot.pendingApprovals,
		strictWriteProtection: snapshot.strictWriteProtection,
		tree: snapshot.tree,
		leafId: snapshot.leafId,
		stats: snapshot.stats,
		compactionSettings: snapshot.compactionSettings,
		lastCompactionResult:
			prevSessionId === snapshot.sessionId ? prevLastCompaction : null,
		systemPrompt: snapshot.systemPrompt,
	};
}

function reduceSessionEvent(
	state: StudioState,
	event: AgentSessionEvent,
): Partial<StudioState> {
	switch (event.type) {
		case "agent_start":
			return {
				isStreaming: true,
				lastError: null,
			};

		case "message_start": {
			if (event.message.role === "assistant") {
				return {
					isStreaming: true,
					streamingMessage: event.message,
				};
			}
			return {};
		}

		case "message_update": {
			return {
				isStreaming: true,
				streamingMessage: event.message,
			};
		}

		case "message_end": {
			const lastMsg = state.messages.at(-1);
			const nextMessages = isSameFinalizedMessage(lastMsg, event.message)
				? [...state.messages.slice(0, -1), event.message]
				: [...state.messages, event.message];

			const maybeAssistantError =
				event.message.role === "assistant" &&
				event.message.stopReason === "error" &&
				event.message.errorMessage
					? event.message.errorMessage
					: state.lastError;

			return {
				messages: nextMessages,
				streamingMessage:
					event.message.role === "assistant" ? undefined : state.streamingMessage,
				lastError: maybeAssistantError,
			};
		}

		case "tool_execution_start": {
			const nextPending = state.pendingToolCallIds.includes(event.toolCallId)
				? state.pendingToolCallIds
				: [...state.pendingToolCallIds, event.toolCallId];
			return {
				isStreaming: true,
				pendingToolCallIds: nextPending,
				activeToolExecutions: {
					...state.activeToolExecutions,
					[event.toolCallId]: {
						toolCallId: event.toolCallId,
						toolName: event.toolName,
						args: event.args,
						partialOutput: "",
						startedAt: Date.now(),
						parentToolCallId: event.parentToolCallId,
					},
				},
			};
		}

		case "tool_execution_update": {
			const prev = state.activeToolExecutions[event.toolCallId];
			const partialOutput = extractPartialResultText(event.partialResult);
			return {
				activeToolExecutions: {
					...state.activeToolExecutions,
					[event.toolCallId]: {
						toolCallId: event.toolCallId,
						toolName: event.toolName,
						args: event.args,
						partialOutput,
						startedAt: prev?.startedAt ?? Date.now(),
						parentToolCallId: event.parentToolCallId,
					},
				},
			};
		}

		case "tool_execution_end": {
			const nextActive = { ...state.activeToolExecutions };
			delete nextActive[event.toolCallId];
			return {
				pendingToolCallIds: state.pendingToolCallIds.filter((id) => id !== event.toolCallId),
				activeToolExecutions: nextActive,
			};
		}

		case "queue_update": {
			return {
				queues: {
					steering: [...event.steering],
					followUp: [...event.followUp],
				},
			};
		}

		case "compaction_start":
			return { isCompacting: true };

		case "compaction_end":
			return {
				isCompacting: false,
				...(event.result
					? {
							lastCompactionResult: {
								reason: event.reason,
								tokensBefore: event.result.tokensBefore,
								estimatedTokensAfter: event.result.estimatedTokensAfter,
								timestamp: Date.now(),
							},
						}
					: {}),
				...(event.errorMessage ? { lastError: event.errorMessage } : {}),
			};

		case "thinking_level_changed":
			return { thinkingLevel: event.level };

		case "session_info_changed":
			return { sessionName: event.name };

		case "agent_settled":
			return {
				isStreaming: false,
				streamingMessage: undefined,
				pendingToolCallIds: [],
				activeToolExecutions: {},
			};

		default:
			return {};
	}
}

export const useStudioStore = create<StudioState>((set, get) => ({
	connectionState: "disconnected",
	hasSnapshot: false,
	runtimeMode: "demo",
	sessionId: "",
	sessionFile: undefined,
	sessionName: undefined,
	cwd: "",
	model: null,
	availableModels: [],
	availableThinkingLevels: ["off", "low", "medium", "high"],
	thinkingLevel: "medium",
	isStreaming: false,
	isCompacting: false,
	messages: [],
	streamingMessage: undefined,
	pendingToolCallIds: [],
	activeToolExecutions: {},
	queues: {
		steering: [],
		followUp: [],
	},
	pendingApprovals: [],
	strictWriteProtection: false,
	tree: [],
	leafId: null,
	stats: EMPTY_STATS,
	compactionSettings: undefined,
	lastCompactionResult: null,
	systemPrompt: "",
	sessionsList: [],
	editorPrefill: null,
	lastError: null,
	leftSidebarOpen: true,
	leftSidebarWide: false,
	rightDrawerOpen: true,
	rightDrawerWide: false,

	connect: () => {
		if (!singletonClient) {
			singletonClient = new StudioWSClient({
				onConnectionChange: (connectionState) => {
					set({ connectionState });
				},
				onPacket: (packet) => {
					get().applyPacket(packet);
				},
			});
		}
		singletonClient.connect();
	},

	disconnect: () => {
		singletonClient?.disconnect();
	},

	sendCommand: async (command, timeoutMs) => {
		if (!singletonClient) {
			throw new Error("WebSocket 客户端尚未初始化");
		}
		try {
			await singletonClient.send(command, timeoutMs);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			set({ lastError: message });
			throw err;
		}
	},

	clearError: () => set({ lastError: null }),

	consumeEditorPrefill: () => set({ editorPrefill: null }),

	toggleLeftSidebar: () => set((s) => ({ leftSidebarOpen: !s.leftSidebarOpen })),

	toggleLeftSidebarWide: () => set((s) => ({ leftSidebarWide: !s.leftSidebarWide })),

	toggleRightDrawer: () => set((s) => ({ rightDrawerOpen: !s.rightDrawerOpen })),

	toggleRightDrawerWide: () => set((s) => ({ rightDrawerWide: !s.rightDrawerWide })),

	applyPacket: (packet) => {
		switch (packet.type) {
			case "snapshot": {
				const cur = get();
				set(applySnapshotToState(cur.sessionId, cur.lastCompactionResult, packet.data));
				return;
			}
			case "session_event": {
				const current = get();
				if (current.sessionId && packet.sessionId !== current.sessionId) {
					return;
				}
				set((state) => reduceSessionEvent(state, packet.event));
				return;
			}
			case "tree_updated": {
				const current = get();
				if (current.sessionId && packet.sessionId !== current.sessionId) return;
				set({ tree: packet.tree, leafId: packet.leafId });
				return;
			}
			case "stats_updated": {
				const current = get();
				if (current.sessionId && packet.sessionId !== current.sessionId) return;
				set({ stats: packet.stats, systemPrompt: packet.systemPrompt });
				return;
			}
			case "approval_requested": {
				const current = get();
				if (current.sessionId && packet.sessionId !== current.sessionId) return;
				set((state) => ({
					pendingApprovals: state.pendingApprovals.some(
						(a) => a.requestId === packet.approval.requestId,
					)
						? state.pendingApprovals
						: [...state.pendingApprovals, packet.approval],
				}));
				return;
			}
			case "approval_resolved": {
				set((state) => ({
					pendingApprovals: state.pendingApprovals.filter(
						(a) => a.requestId !== packet.requestId,
					),
				}));
				return;
			}
			case "sessions_list": {
				set({ sessionsList: packet.sessions });
				return;
			}
			case "editor_prefill": {
				set((state) => ({
					editorPrefill: {
						text: packet.text,
						seq: (state.editorPrefill?.seq ?? 0) + 1,
					},
				}));
				return;
			}
			case "command_error": {
				set({ lastError: packet.error });
				return;
			}
			case "command_ack":
				return;
		}
	},
}));
