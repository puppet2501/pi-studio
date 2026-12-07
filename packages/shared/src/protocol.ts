import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type {
	AssistantMessage,
	ImageContent,
	SystemMessage,
	TextContent,
	ThinkingContent,
	ToolCall,
	ToolResultMessage,
	Usage,
	UserMessage,
} from "@earendil-works/pi-ai";
import type {
	AgentSessionEvent,
	BranchSummaryEntry,
	CompactionEntry,
	ContextUsage,
	SessionEntry,
	SessionInfo,
	SessionStats,
	SessionTreeNode,
} from "@earendil-works/pi-coding-agent";

export type {
	AgentMessage,
	AgentSessionEvent,
	AssistantMessage,
	BranchSummaryEntry,
	CompactionEntry,
	ContextUsage,
	ImageContent,
	SessionEntry,
	SessionInfo,
	SessionStats,
	SessionTreeNode,
	SystemMessage,
	TextContent,
	ThinkingContent,
	ThinkingLevel,
	ToolCall,
	ToolResultMessage,
	Usage,
	UserMessage,
};

export type RuntimeMode = "real" | "demo";

export interface ApprovalRequestPayload {
	requestId: string;
	toolCallId: string;
	toolName: string;
	summary: string;
	/** bash 命令文本，或 edit/write 预计算的 Unified Diff */
	preview: string;
	previewKind?: "diff" | "command";
	targetPath?: string;
	riskReason?: string;
	createdAt: number;
}

export interface ModelSummary {
	provider: string;
	id: string;
	name: string;
	contextWindow: number;
	reasoning?: boolean;
}

export interface CompactionConfigSummary {
	enabled: boolean;
	reserveTokens: number;
	keepRecentTokens: number;
}

export interface ActiveToolExecutionSnapshot {
	toolCallId: string;
	toolName: string;
	args: unknown;
	partialOutput: string;
	startedAt: number;
	parentToolCallId?: string;
}

export interface SerializedSessionInfo extends Omit<SessionInfo, "created" | "modified"> {
	created: string | Date;
	modified: string | Date;
}

export interface StudioSnapshot {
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
	activeToolExecutions: ActiveToolExecutionSnapshot[];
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
	systemPrompt: string;
}

export type ClientCommand =
	| { id: string; type: "prompt"; text: string }
	| { id: string; type: "steer"; text: string }
	| { id: string; type: "follow_up"; text: string }
	| { id: string; type: "clear_queue" }
	| { id: string; type: "abort" }
	| { id: string; type: "compact"; customInstructions?: string }
	| { id: string; type: "navigate_tree"; entryId: string; summarize: boolean }
	| { id: string; type: "new_session" }
	| { id: string; type: "switch_session"; sessionPath: string }
	| { id: string; type: "fork_session"; entryId: string }
	| { id: string; type: "set_model"; provider: string; modelId: string }
	| { id: string; type: "set_thinking_level"; level: ThinkingLevel }
	| { id: string; type: "set_strict_write_protection"; enabled: boolean }
	| {
			id: string;
			type: "approval_decide";
			requestId: string;
			approved: boolean;
			feedback?: string;
			terminate?: boolean;
	  }
	| { id: string; type: "list_sessions" };

export type ServerPacket =
	| { type: "snapshot"; data: StudioSnapshot }
	| { type: "session_event"; sessionId: string; event: AgentSessionEvent }
	| { type: "tree_updated"; sessionId: string; tree: SessionTreeNode[]; leafId: string | null }
	| { type: "stats_updated"; sessionId: string; stats: SessionStats; systemPrompt: string }
	| { type: "approval_requested"; sessionId: string; approval: ApprovalRequestPayload }
	| { type: "approval_resolved"; sessionId: string; requestId: string }
	| { type: "sessions_list"; sessions: SerializedSessionInfo[] }
	| { type: "editor_prefill"; text: string }
	| { type: "command_ack"; id: string; ok: true }
	| { type: "command_error"; id: string; error: string };
