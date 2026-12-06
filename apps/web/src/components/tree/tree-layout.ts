import type { SessionEntry, SessionTreeNode } from "@pi-studio/shared";

export type VisualNodeKind = "user" | "assistant" | "compaction" | "branch_summary";

export interface VisualTreeNodeData extends Record<string, unknown> {
	/** Visual node ID (primary SessionEntry.id) */
	entryId: string;
	/** Target entryId used for navigate_tree / fork_session (absorbs trailing linear toolResult ids for toolUse turns) */
	navigationEntryId: string;
	kind: VisualNodeKind;
	title: string;
	preview: string;
	timestamp: string;
	label?: string;
	modelBadge?: string;
	toolCallCount: number;
	tokensBefore?: number;
	fromId?: string;
	foldedMetaCount: number;
	isOnActiveBranch: boolean;
	isCurrentLeaf: boolean;
}

export interface LayoutTreeNode {
	id: string;
	position: { x: number; y: number };
	data: VisualTreeNodeData;
}

export interface LayoutTreeEdge {
	id: string;
	source: string;
	target: string;
	isActive: boolean;
}

export interface ProjectedTreeLayout {
	nodes: LayoutTreeNode[];
	edges: LayoutTreeEdge[];
	activeVisualLeafId: string | null;
	totalRawEntries: number;
	foldedEntriesCount: number;
}

export const TREE_NODE_WIDTH = 224;
export const TREE_NODE_HEIGHT = 86;
const TREE_X_GAP = 32;
const TREE_Y_GAP = 48;
const SLOT_WIDTH = TREE_NODE_WIDTH + TREE_X_GAP;
const LEVEL_HEIGHT = TREE_NODE_HEIGHT + TREE_Y_GAP;

interface IntermediateVisualNode {
	id: string;
	data: VisualTreeNodeData;
	rawIds: Set<string>;
	children: IntermediateVisualNode[];
	leafSpan: number;
	centerX: number;
	y: number;
}

function extractTextParts(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const typed = block as { type?: string; text?: string; thinking?: string; name?: string };
		if (typed.type === "text" && typeof typed.text === "string" && typed.text.trim()) {
			parts.push(typed.text.trim());
		}
	}
	return parts.join(" ");
}

function truncateClean(text: string, maxLen = 64): string {
	const singleLine = text.replace(/\s+/g, " ").trim();
	if (!singleLine) return "(无文本内容)";
	return singleLine.length > maxLen ? `${singleLine.slice(0, maxLen)}…` : singleLine;
}

function classifyEntry(entry: SessionEntry): VisualNodeKind | null {
	if (entry.type === "compaction") return "compaction";
	if (entry.type === "branch_summary") return "branch_summary";
	if (entry.type === "custom_message" && entry.display) return "user";
	if (entry.type === "message") {
		if (entry.message.role === "user") return "user";
		if (entry.message.role === "assistant") return "assistant";
		if (entry.message.role === "branchSummary") return "branch_summary";
		if (entry.message.role === "compactionSummary") return "compaction";
	}
	return null;
}

function isToolResultEntry(entry: SessionEntry): boolean {
	return entry.type === "message" && entry.message.role === "toolResult";
}

function buildRawAncestorSet(roots: SessionTreeNode[], leafId: string | null): Set<string> {
	if (!leafId) return new Set();
	const parentById = new Map<string, string | null>();

	function indexNode(node: SessionTreeNode): void {
		parentById.set(node.entry.id, node.entry.parentId);
		for (const child of node.children) {
			indexNode(child);
		}
	}
	for (const root of roots) {
		indexNode(root);
	}

	const activeSet = new Set<string>();
	let cursor: string | null | undefined = leafId;
	while (cursor && parentById.has(cursor) && !activeSet.has(cursor)) {
		activeSet.add(cursor);
		cursor = parentById.get(cursor) ?? null;
	}
	return activeSet;
}

function buildNodeSummary(
	node: SessionTreeNode,
	kind: VisualNodeKind,
	navigationEntryId: string,
	foldedMetaCount: number,
): VisualTreeNodeData {
	const { entry } = node;
	let title = "节点";
	let preview = "";
	let modelBadge: string | undefined;
	let toolCallCount = 0;
	let tokensBefore: number | undefined;
	let fromId: string | undefined;

	if (kind === "user") {
		title = "User";
		if (entry.type === "message" && entry.message.role === "user") {
			preview = truncateClean(extractTextParts(entry.message.content));
		} else if (entry.type === "custom_message") {
			preview = truncateClean(extractTextParts(entry.content));
		}
	} else if (kind === "assistant" && entry.type === "message" && entry.message.role === "assistant") {
		title = "Assistant";
		modelBadge = entry.message.model;
		for (const block of entry.message.content) {
			if (block.type === "toolCall") toolCallCount++;
		}
		const textBody = extractTextParts(entry.message.content);
		if (textBody) {
			preview = truncateClean(textBody);
		} else if (toolCallCount > 0) {
			const toolNames = entry.message.content
				.filter((b) => b.type === "toolCall")
				.map((b) => b.name)
				.join(", ");
			preview = truncateClean(`调用工具: ${toolNames}`);
		} else {
			const thinkingBlock = entry.message.content.find((b) => b.type === "thinking");
			preview =
				thinkingBlock && thinkingBlock.type === "thinking"
					? truncateClean(thinkingBlock.thinking)
					: "(空回复)";
		}
	} else if (kind === "compaction") {
		title = "Compaction";
		if (entry.type === "compaction") {
			tokensBefore = entry.tokensBefore;
			preview = truncateClean(entry.summary);
		} else if (entry.type === "message" && entry.message.role === "compactionSummary") {
			tokensBefore = entry.message.tokensBefore;
			preview = truncateClean(entry.message.summary);
		}
	} else if (kind === "branch_summary") {
		title = "Branch Summary";
		if (entry.type === "branch_summary") {
			fromId = entry.fromId;
			preview = truncateClean(entry.summary);
		} else if (entry.type === "message" && entry.message.role === "branchSummary") {
			fromId = entry.message.fromId ?? undefined;
			preview = truncateClean(entry.message.summary);
		}
	}

	return {
		entryId: entry.id,
		navigationEntryId,
		kind,
		title,
		preview,
		timestamp: entry.timestamp,
		label: node.label,
		modelBadge,
		toolCallCount,
		tokensBefore,
		fromId,
		foldedMetaCount,
		isOnActiveBranch: false,
		isCurrentLeaf: false,
	};
}

export function projectAndLayoutSessionTree(
	roots: SessionTreeNode[],
	leafId: string | null,
): ProjectedTreeLayout {
	const rawActiveIds = buildRawAncestorSet(roots, leafId);
	let totalRawEntries = 0;
	let foldedEntriesCount = 0;

	/**
	 * Recursively contract metadata nodes while preserving branching structure.
	 * Returns visual roots produced by `rawNode` (1 node if visible, or >=0 lifted children if folded).
	 */
	function projectSubtree(
		rawNode: SessionTreeNode,
		pendingFoldedCount: number,
	): IntermediateVisualNode[] {
		totalRawEntries++;
		const kind = classifyEntry(rawNode.entry);

		if (kind === null) {
			foldedEntriesCount++;
			// Fold metadata entry (system, model_change, thinking_level_change, toolResult, etc.)
			const lifted: IntermediateVisualNode[] = [];
			let carryFolded = pendingFoldedCount + 1;
			for (const child of rawNode.children) {
				const projectedChildren = projectSubtree(child, carryFolded);
				lifted.push(...projectedChildren);
				carryFolded = 0;
			}
			return lifted;
		}

		const rawIds = new Set<string>([rawNode.entry.id]);
		let navigationEntryId = rawNode.entry.id;
		let effectiveChildren = rawNode.children;

		// For an assistant turn with linear toolResult entries underneath it,
		// absorb the linear toolResult chain so navigating to this assistant node
		// lands cleanly AFTER its paired toolResult messages.
		if (kind === "assistant") {
			while (
				effectiveChildren.length === 1 &&
				isToolResultEntry(effectiveChildren[0].entry)
			) {
				const trNode = effectiveChildren[0];
				totalRawEntries++;
				foldedEntriesCount++;
				rawIds.add(trNode.entry.id);
				navigationEntryId = trNode.entry.id;
				effectiveChildren = trNode.children;
			}
		}

		// Also absorb trailing single-child metadata (like model_change right after assistant) into rawIds
		// if it has no further children, so active-leaf detection highlights this visual node!
		const data = buildNodeSummary(rawNode, kind, navigationEntryId, pendingFoldedCount);

		const childVisuals: IntermediateVisualNode[] = [];
		for (const child of effectiveChildren) {
			childVisuals.push(...projectSubtree(child, 0));
		}

		// Check if any rawId in this visual node (or a folded descendant leaf with no visual children) is on active branch
		let isOnActiveBranch = false;
		for (const id of rawIds) {
			if (rawActiveIds.has(id)) {
				isOnActiveBranch = true;
				break;
			}
		}
		if (!isOnActiveBranch && childVisuals.some((c) => c.data.isOnActiveBranch)) {
			isOnActiveBranch = true;
		}

		data.isOnActiveBranch = isOnActiveBranch;

		return [
			{
				id: rawNode.entry.id,
				data,
				rawIds,
				children: childVisuals,
				leafSpan: 1,
				centerX: 0,
				y: 0,
			},
		];
	}

	const visualRoots: IntermediateVisualNode[] = [];
	for (const root of roots) {
		visualRoots.push(...projectSubtree(root, 0));
	}

	// Determine the single deepest visual node along the active branch
	let activeVisualLeafId: string | null = null;
	function findDeepestActive(nodes: IntermediateVisualNode[]): void {
		for (const n of nodes) {
			if (n.data.isOnActiveBranch) {
				activeVisualLeafId = n.id;
				findDeepestActive(n.children);
			}
		}
	}
	findDeepestActive(visualRoots);

	// Pass 1: Compute subtree leaf span (post-order)
	function computeSpan(node: IntermediateVisualNode): number {
		if (node.children.length === 0) {
			node.leafSpan = 1;
			return 1;
		}
		let sum = 0;
		for (const child of node.children) {
			sum += computeSpan(child);
		}
		node.leafSpan = Math.max(1, sum);
		return node.leafSpan;
	}

	let totalRootSpan = 0;
	for (const root of visualRoots) {
		totalRootSpan += computeSpan(root);
	}

	// Pass 2: Assign X (centered by subtree leaf width) and Y (by depth)
	const layoutNodes: LayoutTreeNode[] = [];
	const layoutEdges: LayoutTreeEdge[] = [];

	function assignCoordinates(
		node: IntermediateVisualNode,
		depth: number,
		startSlot: number,
	): void {
		const reservedIndex = layoutNodes.length;
		layoutNodes.push(null as unknown as LayoutTreeNode);
		node.y = depth * LEVEL_HEIGHT;

		if (node.children.length === 0) {
			node.centerX = (startSlot + 0.5) * SLOT_WIDTH;
		} else {
			let childSlot = startSlot;
			for (const child of node.children) {
				assignCoordinates(child, depth + 1, childSlot);
				childSlot += child.leafSpan;
			}
			const firstChild = node.children[0];
			const lastChild = node.children[node.children.length - 1];
			node.centerX = (firstChild.centerX + lastChild.centerX) / 2;
		}

		node.data.isCurrentLeaf = node.id === activeVisualLeafId;

		layoutNodes[reservedIndex] = {
			id: node.id,
			position: {
				x: Math.round(node.centerX - TREE_NODE_WIDTH / 2),
				y: node.y,
			},
			data: node.data,
		};

		for (const child of node.children) {
			layoutEdges.push({
				id: `edge-${node.id}-${child.id}`,
				source: node.id,
				target: child.id,
				isActive: node.data.isOnActiveBranch && child.data.isOnActiveBranch,
			});
		}
	}

	// Center the entire forest around X = 0
	let rootCursorSlot = -totalRootSpan / 2;
	for (const root of visualRoots) {
		assignCoordinates(root, 0, rootCursorSlot);
		rootCursorSlot += root.leafSpan;
	}

	return {
		nodes: layoutNodes,
		edges: layoutEdges,
		activeVisualLeafId,
		totalRawEntries,
		foldedEntriesCount,
	};
}
