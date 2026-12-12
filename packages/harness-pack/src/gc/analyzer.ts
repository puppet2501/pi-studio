import { isAbsolute, relative, resolve } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { contentText, type TextContent, type ToolResultMessage } from "@earendil-works/pi-ai";
import {
	type ContextEditEntry,
	type CustomEntry,
	type CustomMessageEntry,
	estimateTokens,
	type ProjectedSessionEntry,
	type SessionEntry,
	type SessionProjection,
} from "@earendil-works/pi-coding-agent";
import {
	CUSTOM_TYPES,
	type HarnessGcConfig,
	type VerifyFailureDetails,
	type VerifyStateData,
} from "../types.ts";

export type GcCandidateKind =
	| "superseded_read"
	| "stale_command"
	| "resolved_verify_failure";

export interface GcEditCandidate {
	targetId: string;
	kind: GcCandidateKind;
	entryIndex: number;
	replacement: ContextEditEntry["replacement"];
	originalTokens: number;
	replacementTokens: number;
	reclaimedTokens: number;
	toolCallId?: string;
	verifyId?: string;
	customType?: string;
	reason: string;
}

export interface GcAnalysisResult {
	candidates: GcEditCandidate[];
	totalContextTokens: number;
	reclaimableTokens: number;
	dirtySuffixTokens: number;
	redundancyRatio: number;
}

export interface AnalyzeSessionContextInput {
	projection: SessionProjection;
	branch: readonly SessionEntry[];
	cwd: string;
	config: HarnessGcConfig;
}

interface ToolCallMeta {
	name: string;
	arguments: Record<string, unknown>;
}

interface ReadSpan {
	entryIndex: number;
	targetId: string;
	toolCallId: string;
	normalizedPath: string;
	displayPath: string;
	startLine: number;
	endLine: number;
	message: ToolResultMessage;
	turnIndex: number;
}

interface CommandResultMeta {
	entryIndex: number;
	targetId: string;
	toolCallId: string;
	toolName: string;
	message: ToolResultMessage;
	turnIndex: number;
}

const GC_STUB_PREFIX = "[GC: ";
const COMMAND_TOOL_NAMES = new Set(["bash", "powershell", "grep"]);

function normalizeToolPath(cwd: string, rawPath: string): { normalized: string; display: string } {
	const cleaned = rawPath.startsWith("@") ? rawPath.slice(1) : rawPath;
	const abs = isAbsolute(cleaned) ? resolve(cleaned) : resolve(cwd, cleaned);
	const rel = relative(cwd, abs);
	const display =
		rel && !rel.startsWith("..") && !isAbsolute(rel)
			? rel.replace(/\\/g, "/")
			: abs.replace(/\\/g, "/");
	const forward = abs.replace(/\\/g, "/");
	const normalized = process.platform === "win32" ? forward.toLowerCase() : forward;
	return { normalized, display };
}

function estimateTextTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

function extractStringArg(args: Record<string, unknown>, key: string): string | undefined {
	const value = args[key];
	return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function extractNumberArg(args: Record<string, unknown>, key: string): number | undefined {
	const value = args[key];
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function extractMessageText(message: AgentMessage): string {
	if (message.role === "custom") {
		return typeof message.content === "string"
			? message.content
			: contentText(message.content);
	}
	if (message.role === "toolResult") {
		return contentText(message.content);
	}
	return "";
}

function isAlreadyGcStub(message: AgentMessage): boolean {
	return extractMessageText(message).trimStart().startsWith(GC_STUB_PREFIX);
}

function foldStaleCommandOutput(
	text: string,
	toolName: string,
	isError: boolean,
): string | null {
	const lines = text.split(/\r?\n/);
	if (lines.length > 20) {
		const head = lines.slice(0, 5);
		const tail = lines.slice(-10);
		const omitted = lines.length - head.length - tail.length;
		if (omitted <= 0) return null;
		const marker = `[GC: omitted ${omitted} middle lines from stale ${toolName} output${isError ? " (error)" : ""}]`;
		return [...head, marker, ...tail].join("\n");
	}

	if (text.length > 1200) {
		const head = text.slice(0, 400);
		const tail = text.slice(-400);
		const omittedChars = text.length - 800;
		return `${head}\n[GC: omitted ${omittedChars} chars from stale ${toolName} output${isError ? " (error)" : ""}]\n${tail}`;
	}

	return null;
}

/**
 * Assign logical turn numbers across projected entries.
 * Each user message or assistant response advances turn numbering so `keepRecentTurns`
 * consistently protects the most recent turns across both single-prompt tool loops and
 * multi-prompt conversations.
 */
function assignTurnIndices(entries: readonly ProjectedSessionEntry[]): {
	turnByEntryIndex: number[];
	maxTurn: number;
} {
	const turnByEntryIndex: number[] = [];
	let currentTurn = 0;
	let sawAssistantInCurrentTurn = false;

	for (let i = 0; i < entries.length; i++) {
		const messages = entries[i].messages;
		const firstRole = messages[0]?.role;

		if (firstRole === "user" && sawAssistantInCurrentTurn) {
			currentTurn++;
			sawAssistantInCurrentTurn = false;
		} else if (firstRole === "assistant") {
			if (sawAssistantInCurrentTurn) {
				currentTurn++;
			}
			sawAssistantInCurrentTurn = true;
		}

		turnByEntryIndex.push(currentTurn);
	}

	return { turnByEntryIndex, maxTurn: currentTurn };
}

function findLatestPassedVerifyBranchIndex(branch: readonly SessionEntry[]): number {
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry.type === "custom" && entry.customType === CUSTOM_TYPES.VERIFY_STATE) {
			const data = (entry as CustomEntry<VerifyStateData>).data;
			if (data?.passed === true) {
				return i;
			}
		}
	}
	return -1;
}

export function analyzeSessionContext(input: AnalyzeSessionContextInput): GcAnalysisResult {
	const { projection, branch, cwd, config } = input;
	const entries = projection.entries;

	const entryTokenTotals = new Array<number>(entries.length).fill(0);
	let totalContextTokens = 0;
	const toolCallsById = new Map<string, ToolCallMeta>();

	for (let i = 0; i < entries.length; i++) {
		let entryTokens = 0;
		for (const msg of entries[i].messages) {
			entryTokens += estimateTokens(msg);
			if (msg.role === "assistant" && Array.isArray(msg.content)) {
				for (const block of msg.content) {
					if (block.type === "toolCall") {
						toolCallsById.set(block.id, {
							name: block.name,
							arguments:
								block.arguments && typeof block.arguments === "object"
									? (block.arguments as Record<string, unknown>)
									: {},
						});
					}
				}
			}
		}
		entryTokenTotals[i] = entryTokens;
		totalContextTokens += entryTokens;
	}

	const { turnByEntryIndex, maxTurn } = assignTurnIndices(entries);
	const cutoffTurn = maxTurn - config.keepRecentTurns;

	const branchIndexById = new Map<string, number>();
	for (let i = 0; i < branch.length; i++) {
		branchIndexById.set(branch[i].id, i);
	}
	const latestPassedVerifyIdx = findLatestPassedVerifyBranchIndex(branch);

	const reads: ReadSpan[] = [];
	const writeOrEditEvents: Array<{ entryIndex: number; normalizedPath: string; toolName: "edit" | "write" }> = [];
	const commandResults: CommandResultMeta[] = [];
	const candidateMap = new Map<string, GcEditCandidate>();

	for (let i = 0; i < entries.length; i++) {
		const projected = entries[i];
		if (projected.messages.length === 0) continue;

		const source = projected.sourceEntry;
		const turnIndex = turnByEntryIndex[i];

		// 3. Resolved Auto-Verify failure custom messages
		// Replace with a compact tombstone stub instead of `replacement: null` so the `user` role
		// slot is preserved (preventing consecutive `assistant` turns on strict-alternation APIs
		// such as Gemini/Bedrock or Extended Thinking block-ordering failures, while maintaining
		// causal coherence for the subsequent self-healing edit).
		if (
			source.type === "custom_message" &&
			source.customType === CUSTOM_TYPES.VERIFY_FAILURE_MSG &&
			latestPassedVerifyIdx >= 0
		) {
			const branchIdx = branchIndexById.get(source.id) ?? -1;
			const projectedMsg = projected.messages[0];
			if (
				branchIdx >= 0 &&
				branchIdx < latestPassedVerifyIdx &&
				projectedMsg &&
				!isAlreadyGcStub(projectedMsg)
			) {
				const customEntry = source as CustomMessageEntry<VerifyFailureDetails>;
				const originalTokens = entryTokenTotals[i];
				const checksLabel =
					customEntry.details?.failedChecks &&
					customEntry.details.failedChecks.length > 0
						? ` (${customEntry.details.failedChecks.map((c) => c.name).join(", ")})`
						: "";
				const stubText = `[GC: resolved verify failure${checksLabel} omitted; verified passing in later turn]`;
				const replacementTokens = estimateTextTokens(stubText);
				const reclaimedTokens = Math.max(0, originalTokens - replacementTokens);

				if (reclaimedTokens > 0) {
					candidateMap.set(source.id, {
						targetId: source.id,
						kind: "resolved_verify_failure",
						entryIndex: i,
						replacement: { content: stubText },
						originalTokens,
						replacementTokens,
						reclaimedTokens,
						verifyId: customEntry.details?.verifyId,
						customType: customEntry.customType,
						reason: "Resolved verify failure message replaced with tombstone stub after passing verification",
					});
				}
			}
			continue;
		}

		// Tool results
		if (source.type === "message" && projected.messages.length === 1) {
			const msg = projected.messages[0];
			if (msg.role !== "toolResult") continue;
			if (isAlreadyGcStub(msg)) continue;

			const callMeta = toolCallsById.get(msg.toolCallId);
			const toolName = msg.toolName || callMeta?.name || "";

			if (toolName === "read" && !msg.isError) {
				const rawPath = callMeta ? extractStringArg(callMeta.arguments, "path") : undefined;
				if (rawPath) {
					const { normalized, display } = normalizeToolPath(cwd, rawPath);
					const offset = callMeta ? extractNumberArg(callMeta.arguments, "offset") : undefined;
					const limit = callMeta ? extractNumberArg(callMeta.arguments, "limit") : undefined;
					const startLine = offset !== undefined && offset >= 1 ? Math.floor(offset) : 1;
					const endLine =
						limit !== undefined && limit > 0
							? startLine + Math.floor(limit) - 1
							: Number.POSITIVE_INFINITY;
					reads.push({
						entryIndex: i,
						targetId: source.id,
						toolCallId: msg.toolCallId,
						normalizedPath: normalized,
						displayPath: display,
						startLine,
						endLine,
						message: msg,
						turnIndex,
					});
				}
				continue;
			}

			if ((toolName === "edit" || toolName === "write") && !msg.isError) {
				const rawPath = callMeta ? extractStringArg(callMeta.arguments, "path") : undefined;
				if (rawPath) {
					const { normalized } = normalizeToolPath(cwd, rawPath);
					writeOrEditEvents.push({
						entryIndex: i,
						normalizedPath: normalized,
						toolName,
					});
				}
				continue;
			}

			if (COMMAND_TOOL_NAMES.has(toolName)) {
				commandResults.push({
					entryIndex: i,
					targetId: source.id,
					toolCallId: msg.toolCallId,
					toolName,
					message: msg,
					turnIndex,
				});
			}
		}
	}

	// 1. Superseded file reads
	for (let r = 0; r < reads.length; r++) {
		const current = reads[r];
		if (current.turnIndex > cutoffTurn) continue;

		const originalTokens = entryTokenTotals[current.entryIndex];
		if (originalTokens < config.minReadTokens) continue;

		let supersededBy: "read" | "edit" | "write" | undefined;

		for (let next = r + 1; next < reads.length; next++) {
			const later = reads[next];
			if (
				later.normalizedPath === current.normalizedPath &&
				later.startLine <= current.startLine &&
				later.endLine >= current.endLine
			) {
				supersededBy = "read";
				break;
			}
		}

		if (!supersededBy) {
			for (const mutation of writeOrEditEvents) {
				if (
					mutation.entryIndex > current.entryIndex &&
					mutation.normalizedPath === current.normalizedPath
				) {
					supersededBy = mutation.toolName;
					break;
				}
			}
		}

		if (!supersededBy) continue;

		const rawText = contentText(current.message.content);
		const lineCount = rawText.length > 0 ? rawText.split(/\r?\n/).length : 0;
		const stubText = `[GC: stale read of ${current.displayPath} (${lineCount} lines) omitted; superseded by later ${supersededBy} in session]`;
		const replacementContent: TextContent[] = [{ type: "text", text: stubText }];
		const replacementTokens = estimateTextTokens(stubText);
		const reclaimedTokens = Math.max(0, originalTokens - replacementTokens);

		if (reclaimedTokens > 0) {
			candidateMap.set(current.targetId, {
				targetId: current.targetId,
				kind: "superseded_read",
				entryIndex: current.entryIndex,
				replacement: { content: replacementContent },
				originalTokens,
				replacementTokens,
				reclaimedTokens,
				toolCallId: current.toolCallId,
				reason: `Superseded read of ${current.displayPath}`,
			});
		}
	}

	// 2. Stale command outputs (bash / powershell / grep)
	const latestCommandEntryIndex =
		commandResults.length > 0
			? commandResults[commandResults.length - 1].entryIndex
			: -1;

	for (const cmd of commandResults) {
		if (cmd.turnIndex > cutoffTurn) continue;
		if (cmd.entryIndex >= latestCommandEntryIndex) continue;

		const originalTokens = entryTokenTotals[cmd.entryIndex];
		if (originalTokens < config.minCommandTokens) continue;

		const rawText = contentText(cmd.message.content);
		const folded = foldStaleCommandOutput(rawText, cmd.toolName, cmd.message.isError);
		if (!folded) continue;

		const replacementTokens = estimateTextTokens(folded);
		const reclaimedTokens = Math.max(0, originalTokens - replacementTokens);
		if (reclaimedTokens <= 0) continue;

		candidateMap.set(cmd.targetId, {
			targetId: cmd.targetId,
			kind: "stale_command",
			entryIndex: cmd.entryIndex,
			replacement: { content: [{ type: "text", text: folded }] },
			originalTokens,
			replacementTokens,
			reclaimedTokens,
			toolCallId: cmd.toolCallId,
			reason: `Stale ${cmd.toolName} output`,
		});
	}

	const candidates = Array.from(candidateMap.values()).sort(
		(a, b) => a.entryIndex - b.entryIndex,
	);
	const reclaimableTokens = candidates.reduce((sum, item) => sum + item.reclaimedTokens, 0);

	let dirtySuffixTokens = 0;
	if (candidates.length > 0) {
		const firstEditedIndex = candidates[0].entryIndex;
		for (let i = firstEditedIndex; i < entryTokenTotals.length; i++) {
			dirtySuffixTokens += entryTokenTotals[i];
		}
	}

	const redundancyRatio =
		totalContextTokens > 0 ? reclaimableTokens / totalContextTokens : 0;

	return {
		candidates,
		totalContextTokens,
		reclaimableTokens,
		dirtySuffixTokens,
		redundancyRatio,
	};
}

/**
 * Apply GC edit candidates to an in-memory `AgentMessage[]` array for Phase 1 (`context` hook),
 * producing a byte-for-byte identical projection to Phase 2 (`ContextEditEntry` commit).
 */
export function applyCandidatesToMessages(
	messages: readonly AgentMessage[],
	candidates: readonly GcEditCandidate[],
): AgentMessage[] {
	if (candidates.length === 0) {
		return [...messages];
	}

	const byToolCallId = new Map<string, GcEditCandidate>();
	const byVerifyId = new Map<string, GcEditCandidate>();
	let dropAnyResolvedVerifyFailure = false;

	for (const candidate of candidates) {
		if (candidate.toolCallId) {
			byToolCallId.set(candidate.toolCallId, candidate);
		}
		if (candidate.kind === "resolved_verify_failure") {
			if (candidate.verifyId) {
				byVerifyId.set(candidate.verifyId, candidate);
			} else {
				dropAnyResolvedVerifyFailure = true;
			}
		}
	}

	const next: AgentMessage[] = [];
	for (const message of messages) {
		if (message.role === "toolResult") {
			const candidate = byToolCallId.get(message.toolCallId);
			if (candidate) {
				if (candidate.replacement === null) {
					continue;
				}
				const replacementContent =
					typeof candidate.replacement.content === "string"
						? ([{ type: "text", text: candidate.replacement.content }] as TextContent[])
						: (candidate.replacement.content as ToolResultMessage["content"]);
				next.push({
					...message,
					content: replacementContent,
				});
				continue;
			}
		}

		if (
			message.role === "custom" &&
			message.customType === CUSTOM_TYPES.VERIFY_FAILURE_MSG
		) {
			const details = message.details as VerifyFailureDetails | undefined;
			const candidate =
				(details?.verifyId ? byVerifyId.get(details.verifyId) : undefined) ??
				(dropAnyResolvedVerifyFailure ? candidates.find((c) => c.kind === "resolved_verify_failure") : undefined);
			if (candidate) {
				if (candidate.replacement === null) {
					continue;
				}
				next.push({
					...message,
					content: candidate.replacement.content as typeof message.content,
				});
				continue;
			}
		}

		next.push(message);
	}

	return next;
}
