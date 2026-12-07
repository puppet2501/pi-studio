import type {
	AgentMessage,
	SessionEntry,
	SessionStats,
	SessionTreeNode,
	SystemMessage,
} from "@pi-studio/shared";

export interface TurnUsageBarPoint {
	turnNumber: number;
	model: string;
	provider: string;
	input: number;
	cacheRead: number;
	cacheWrite: number;
	output: number;
	totalTokens: number;
	promptTokens: number;
	cacheHitPercent: number;
	cost: number;
	toolCallCount: number;
	timestamp: number;
}

export interface PrefixCacheAnalytics {
	turns: TurnUsageBarPoint[];
	branchPromptTokens: number;
	branchCacheRead: number;
	branchCacheWrite: number;
	branchUncachedInput: number;
	branchOutput: number;
	branchCacheHitPercent: number;
	sessionCacheHitPercent: number;
	totalSessionCost: number;
	maxTurnTokens: number;
}

export interface CompactionRecordItem {
	id: string;
	timestamp: string;
	tokensBefore: number;
	estimatedTokensAfter: number | null;
	reductionPercent: number | null;
	summary: string;
	isOnActiveBranch: boolean;
}

export interface SystemSectionChange {
	name: string;
	changeType: "added" | "updated" | "removed";
	prevLength: number;
	nextLength: number;
	contentPreview: string;
}

export interface SystemMessageDiffNode {
	index: number;
	isBaseline: boolean;
	timestamp: number;
	instructionText: string;
	sectionChanges: SystemSectionChange[];
	toolsAdded: Array<{ name: string; description: string }>;
	toolsRemoved: string[];
	activeToolNamesAfter: string[];
}

function extractSystemText(content: SystemMessage["content"]): string {
	if (typeof content === "string") return content;
	return content
		.map((part) => (part.type === "text" ? part.text : ""))
		.join("\n");
}

export function computePrefixCacheAnalytics(
	messages: readonly AgentMessage[],
	stats: SessionStats,
): PrefixCacheAnalytics {
	const turns: TurnUsageBarPoint[] = [];
	let branchCacheRead = 0;
	let branchCacheWrite = 0;
	let branchUncachedInput = 0;
	let branchOutput = 0;
	let maxTurnTokens = 0;

	let turnNumber = 0;
	for (const msg of messages) {
		if (msg.role !== "assistant") continue;
		if (msg.stopReason === "error" && (msg.usage?.totalTokens ?? 0) === 0) continue;

		turnNumber++;
		const input = msg.usage?.input ?? 0;
		const cacheRead = msg.usage?.cacheRead ?? 0;
		const cacheWrite = msg.usage?.cacheWrite ?? 0;
		const output = msg.usage?.output ?? 0;
		const promptTokens = input + cacheRead + cacheWrite;
		const totalTokens = promptTokens + output;
		const cacheHitPercent =
			promptTokens > 0 ? (cacheRead / promptTokens) * 100 : 0;
		const cost = msg.usage?.cost?.total ?? 0;
		const toolCallCount = msg.content.filter((b) => b.type === "toolCall").length;

		branchUncachedInput += input;
		branchCacheRead += cacheRead;
		branchCacheWrite += cacheWrite;
		branchOutput += output;
		if (totalTokens > maxTurnTokens) {
			maxTurnTokens = totalTokens;
		}

		turns.push({
			turnNumber,
			model: msg.model,
			provider: msg.provider,
			input,
			cacheRead,
			cacheWrite,
			output,
			totalTokens,
			promptTokens,
			cacheHitPercent,
			cost,
			toolCallCount,
			timestamp: msg.timestamp,
		});
	}

	const branchPromptTokens =
		branchUncachedInput + branchCacheRead + branchCacheWrite;
	const branchCacheHitPercent =
		branchPromptTokens > 0
			? (branchCacheRead / branchPromptTokens) * 100
			: 0;

	const sessionPromptTokens =
		stats.tokens.input + stats.tokens.cacheRead + stats.tokens.cacheWrite;
	const sessionCacheHitPercent =
		sessionPromptTokens > 0
			? (stats.tokens.cacheRead / sessionPromptTokens) * 100
			: 0;

	return {
		turns,
		branchPromptTokens,
		branchCacheRead,
		branchCacheWrite,
		branchUncachedInput,
		branchOutput,
		branchCacheHitPercent,
		sessionCacheHitPercent,
		totalSessionCost: stats.cost,
		maxTurnTokens,
	};
}

export function extractCompactionHistory(
	roots: readonly SessionTreeNode[],
	leafId: string | null,
	currentContextTokens: number | null | undefined,
	lastCompactionResult: {
		tokensBefore: number;
		estimatedTokensAfter?: number;
	} | null,
): CompactionRecordItem[] {
	const parentMap = new Map<string, string | null>();
	const allEntries: SessionEntry[] = [];

	function walk(node: SessionTreeNode): void {
		parentMap.set(node.entry.id, node.entry.parentId);
		allEntries.push(node.entry);
		for (const child of node.children) {
			walk(child);
		}
	}
	for (const root of roots) {
		walk(root);
	}

	const activeIds = new Set<string>();
	let cursor = leafId;
	while (cursor && parentMap.has(cursor) && !activeIds.has(cursor)) {
		activeIds.add(cursor);
		cursor = parentMap.get(cursor) ?? null;
	}

	const compactions = allEntries.filter(
		(e): e is Extract<SessionEntry, { type: "compaction" }> =>
			e.type === "compaction",
	);

	return compactions.map((entry, idx) => {
		const isLatest = idx === compactions.length - 1;
		const isOnActiveBranch = activeIds.has(entry.id);
		let estimatedAfter: number | null = null;

		if (
			isLatest &&
			lastCompactionResult &&
			lastCompactionResult.tokensBefore === entry.tokensBefore &&
			lastCompactionResult.estimatedTokensAfter !== undefined
		) {
			estimatedAfter = lastCompactionResult.estimatedTokensAfter;
		} else if (
			isLatest &&
			isOnActiveBranch &&
			typeof currentContextTokens === "number" &&
			currentContextTokens > 0 &&
			currentContextTokens <= entry.tokensBefore
		) {
			estimatedAfter = currentContextTokens;
		} else {
			// Conservative fallback estimate from summary token count when historical after-token wasn't persisted
			estimatedAfter = Math.min(
				entry.tokensBefore,
				Math.max(1, Math.ceil(entry.summary.length / 4)),
			);
		}

		const reductionPercent =
			entry.tokensBefore > 0 && estimatedAfter !== null
				? Math.max(
						0,
						((entry.tokensBefore - estimatedAfter) / entry.tokensBefore) * 100,
					)
				: null;

		return {
			id: entry.id,
			timestamp: entry.timestamp,
			tokensBefore: entry.tokensBefore,
			estimatedTokensAfter: estimatedAfter,
			reductionPercent,
			summary: entry.summary,
			isOnActiveBranch,
		};
	});
}

export function analyzeSystemMessages(
	messages: readonly AgentMessage[],
): SystemMessageDiffNode[] {
	const systemMsgs = messages.filter(
		(m): m is SystemMessage => m.role === "system",
	);

	const runningSections = new Map<string, string>();
	const activeTools = new Set<string>();
	const result: SystemMessageDiffNode[] = [];

	systemMsgs.forEach((msg, index) => {
		const isBaseline = index === 0;
		const instructionText = extractSystemText(msg.content).trim();
		const sectionChanges: SystemSectionChange[] = [];

		if (msg.sections) {
			for (const [name, nextVal] of Object.entries(msg.sections)) {
				const prevVal = runningSections.get(name);
				if (nextVal === null) {
					if (prevVal !== undefined) {
						sectionChanges.push({
							name,
							changeType: "removed",
							prevLength: prevVal.length,
							nextLength: 0,
							contentPreview: "",
						});
						runningSections.delete(name);
					}
				} else if (prevVal === undefined) {
					runningSections.set(name, nextVal);
					sectionChanges.push({
						name,
						changeType: "added",
						prevLength: 0,
						nextLength: nextVal.length,
						contentPreview: nextVal.slice(0, 240),
					});
				} else if (prevVal !== nextVal) {
					runningSections.set(name, nextVal);
					sectionChanges.push({
						name,
						changeType: "updated",
						prevLength: prevVal.length,
						nextLength: nextVal.length,
						contentPreview: nextVal.slice(0, 240),
					});
				}
			}
		}

		const toolsAdded = (msg.toolsAdded ?? []).map((t) => {
			activeTools.add(t.name);
			return {
				name: t.name,
				description: t.description ?? "",
			};
		});

		const toolsRemoved = (msg.toolsRemoved ?? []).map((t) => {
			activeTools.delete(t.name);
			return t.name;
		});

		result.push({
			index,
			isBaseline,
			timestamp: msg.timestamp,
			instructionText,
			sectionChanges,
			toolsAdded,
			toolsRemoved,
			activeToolNamesAfter: Array.from(activeTools),
		});
	});

	return result;
}
