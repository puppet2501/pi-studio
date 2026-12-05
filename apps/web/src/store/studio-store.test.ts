import type { AssistantMessage, StudioSnapshot } from "@pi-studio/shared";
import { describe, expect, it } from "vitest";
import { useStudioStore } from "./studio-store.ts";

function createMockSnapshot(overrides: Partial<StudioSnapshot> = {}): StudioSnapshot {
	return {
		runtimeMode: "demo",
		sessionId: "sess_test_1",
		cwd: "/repo",
		model: {
			provider: "pi-demo",
			id: "pi-demo-sonnet",
			name: "Pi Demo Sonnet",
			contextWindow: 128_000,
			reasoning: true,
		},
		availableModels: [],
		availableThinkingLevels: ["off", "medium", "high"],
		thinkingLevel: "medium",
		isStreaming: false,
		isCompacting: false,
		messages: [],
		streamingMessage: undefined,
		pendingToolCallIds: [],
		activeToolExecutions: [],
		queues: { steering: [], followUp: [] },
		pendingApprovals: [],
		strictWriteProtection: false,
		tree: [],
		leafId: null,
		stats: {
			sessionFile: undefined,
			sessionId: "sess_test_1",
			userMessages: 0,
			assistantMessages: 0,
			toolCalls: 0,
			toolResults: 0,
			totalMessages: 0,
			tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			cost: 0,
		},
		systemPrompt: "You are Pi.",
		...overrides,
	};
}

describe("useStudioStore packet convergence", () => {
	it("replaces full state on mid-stream snapshot and converges on message_end + agent_settled", () => {
		const partialAssistant: AssistantMessage = {
			role: "assistant",
			content: [{ type: "text", text: "Hello " }],
			api: "faux",
			provider: "pi-demo",
			model: "pi-demo-sonnet",
			usage: {
				input: 10,
				output: 2,
				cacheRead: 0,
				cacheWrite: 10,
				totalTokens: 12,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "pending",
			timestamp: 1000,
		};

		const store = useStudioStore.getState();

		// 1. Apply mid-stream snapshot (e.g. right after browser F5 reload)
		store.applyPacket({
			type: "snapshot",
			data: createMockSnapshot({
				isStreaming: true,
				messages: [{ role: "user", content: "Hi", timestamp: 900 }],
				streamingMessage: partialAssistant,
				activeToolExecutions: [
					{
						toolCallId: "call_1",
						toolName: "bash",
						args: { command: "echo test" },
						partialOutput: "test\n",
						startedAt: 950,
					},
				],
				pendingToolCallIds: ["call_1"],
			}),
		});

		expect(useStudioStore.getState().isStreaming).toBe(true);
		expect(useStudioStore.getState().activeToolExecutions.call_1?.partialOutput).toBe("test\n");

		// 2. Subsequent streaming update + completion
		const finalAssistant: AssistantMessage = {
			...partialAssistant,
			content: [{ type: "text", text: "Hello world!" }],
			stopReason: "stop",
		};

		store.applyPacket({
			type: "session_event",
			sessionId: "sess_test_1",
			event: {
				type: "message_end",
				message: finalAssistant,
			},
		});

		store.applyPacket({
			type: "session_event",
			sessionId: "sess_test_1",
			event: {
				type: "agent_settled",
				aborted: false,
			},
		});

		const finalState = useStudioStore.getState();
		expect(finalState.isStreaming).toBe(false);
		expect(finalState.streamingMessage).toBeUndefined();
		expect(finalState.pendingToolCallIds).toHaveLength(0);
		expect(Object.keys(finalState.activeToolExecutions)).toHaveLength(0);
		expect(finalState.messages).toHaveLength(2);
	});
});
