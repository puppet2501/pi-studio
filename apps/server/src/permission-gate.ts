import { randomUUID } from "node:crypto";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { ApprovalRequestPayload } from "@pi-studio/shared";

export interface ApprovalDecision {
	approved: boolean;
	feedback?: string;
}

interface PendingApprovalEntry {
	payload: ApprovalRequestPayload;
	resolve: (decision: ApprovalDecision) => void;
	cleanup: () => void;
}

export interface ApprovalBrokerCallbacks {
	onRequested?: (approval: ApprovalRequestPayload) => void;
	onResolved?: (requestId: string) => void;
}

/**
 * Coordinates pending Human-in-the-Loop tool approval requests between
 * the Pi Extension `tool_call` hook and connected WebSocket Studio clients.
 * (Interface established in M1; full bash policy + Unified Diff interception deepened in M3.)
 */
export class ApprovalBroker {
	private readonly pending = new Map<string, PendingApprovalEntry>();
	private strictWriteProtection = false;
	private callbacks: ApprovalBrokerCallbacks = {};

	setCallbacks(callbacks: ApprovalBrokerCallbacks): void {
		this.callbacks = callbacks;
	}

	isStrictWriteProtection(): boolean {
		return this.strictWriteProtection;
	}

	setStrictWriteProtection(enabled: boolean): void {
		this.strictWriteProtection = enabled;
	}

	getPendingPayloads(): ApprovalRequestPayload[] {
		return Array.from(this.pending.values(), (item) => item.payload);
	}

	requestApproval(
		params: Omit<ApprovalRequestPayload, "requestId" | "createdAt">,
		signal?: AbortSignal,
	): Promise<ApprovalDecision> {
		if (signal?.aborted) {
			return Promise.resolve({ approved: false, feedback: "Aborted" });
		}

		const requestId = randomUUID();
		const payload: ApprovalRequestPayload = {
			...params,
			requestId,
			createdAt: Date.now(),
		};

		return new Promise<ApprovalDecision>((resolve) => {
			const onAbort = () => {
				this.resolveEntry(requestId, { approved: false, feedback: "Operation aborted" });
			};

			const cleanup = () => {
				signal?.removeEventListener("abort", onAbort);
			};

			signal?.addEventListener("abort", onAbort, { once: true });
			this.pending.set(requestId, { payload, resolve, cleanup });
			this.callbacks.onRequested?.(payload);
		});
	}

	decide(requestId: string, decision: ApprovalDecision): boolean {
		return this.resolveEntry(requestId, decision);
	}

	cancelAll(reason = "Cancelled"): void {
		for (const requestId of Array.from(this.pending.keys())) {
			this.resolveEntry(requestId, { approved: false, feedback: reason });
		}
	}

	private resolveEntry(requestId: string, decision: ApprovalDecision): boolean {
		const entry = this.pending.get(requestId);
		if (!entry) return false;
		this.pending.delete(requestId);
		entry.cleanup();
		this.callbacks.onResolved?.(requestId);
		entry.resolve(decision);
		return true;
	}
}

export function createPermissionGateExtension(_broker: ApprovalBroker): ExtensionFactory {
	return (pi) => {
		// M1 reserves the extension hook lifecycle; M3 enriches bash/edit/write Unified Diff interception.
		pi.on("session_shutdown", () => {
			_broker.cancelAll("Session shutdown");
		});
	};
}
