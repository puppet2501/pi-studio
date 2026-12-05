import type { ClientCommand, ServerPacket } from "@pi-studio/shared";

export type ConnectionState = "connecting" | "connected" | "reconnecting" | "disconnected";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type ClientCommandPayload = DistributiveOmit<ClientCommand, "id">;

interface PendingCommand {
	resolve: () => void;
	reject: (err: Error) => void;
	timer: ReturnType<typeof setTimeout>;
}

export interface StudioWSClientOptions {
	url?: string;
	onPacket: (packet: ServerPacket) => void;
	onConnectionChange: (state: ConnectionState) => void;
}

function resolveDefaultWsUrl(): string {
	const envUrl = import.meta.env.VITE_WS_URL as string | undefined;
	if (envUrl) return envUrl;
	const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
	return `${protocol}//${window.location.host}/ws`;
}

export class StudioWSClient {
	private ws: WebSocket | null = null;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	private reconnectAttempts = 0;
	private manuallyClosed = false;
	private commandSeq = 0;
	private readonly pendingCommands = new Map<string, PendingCommand>();
	private readonly options: StudioWSClientOptions;

	constructor(options: StudioWSClientOptions) {
		this.options = options;
	}

	connect(): void {
		this.manuallyClosed = false;
		this.clearReconnectTimer();
		if (
			this.ws &&
			(this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
		) {
			return;
		}

		this.options.onConnectionChange(this.reconnectAttempts > 0 ? "reconnecting" : "connecting");

		const ws = new WebSocket(this.options.url ?? resolveDefaultWsUrl());
		this.ws = ws;

		ws.addEventListener("open", () => {
			if (this.ws !== ws) return;
			this.reconnectAttempts = 0;
			this.options.onConnectionChange("connected");
		});

		ws.addEventListener("message", (ev) => {
			if (this.ws !== ws) return;
			if (typeof ev.data !== "string") return;
			try {
				const packet = JSON.parse(ev.data) as ServerPacket;
				if (packet.type === "command_ack") {
					const pending = this.pendingCommands.get(packet.id);
					if (pending) {
						clearTimeout(pending.timer);
						this.pendingCommands.delete(packet.id);
						pending.resolve();
					}
					return;
				}
				if (packet.type === "command_error") {
					const pending = this.pendingCommands.get(packet.id);
					if (pending) {
						clearTimeout(pending.timer);
						this.pendingCommands.delete(packet.id);
						pending.reject(new Error(packet.error));
					}
					this.options.onPacket(packet);
					return;
				}
				this.options.onPacket(packet);
			} catch (err) {
				console.error("[Pi Studio WS] Failed to parse server packet:", err);
			}
		});

		ws.addEventListener("close", () => {
			if (this.ws !== ws) return;
			this.ws = null;
			this.rejectAllPending("WebSocket connection closed");

			if (this.manuallyClosed) {
				this.options.onConnectionChange("disconnected");
				return;
			}

			this.options.onConnectionChange("reconnecting");
			this.scheduleReconnect();
		});

		ws.addEventListener("error", () => {
			// Browser fires `close` right after `error`, which handles reconnect backoff
		});
	}

	disconnect(): void {
		this.manuallyClosed = true;
		this.clearReconnectTimer();
		this.rejectAllPending("Client disconnected");
		if (this.ws) {
			this.ws.close();
			this.ws = null;
		}
		this.options.onConnectionChange("disconnected");
	}

	send(payload: ClientCommandPayload, timeoutMs = 30_000): Promise<void> {
		if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
			return Promise.reject(new Error("WebSocket 尚未连接，请稍候重试"));
		}

		const id = `cmd_${Date.now()}_${++this.commandSeq}`;
		const command = { ...payload, id } as ClientCommand;

		return new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pendingCommands.delete(id);
				reject(new Error(`指令超时 (${payload.type})`));
			}, timeoutMs);

			this.pendingCommands.set(id, { resolve, reject, timer });
			this.ws?.send(JSON.stringify(command));
		});
	}

	private scheduleReconnect(): void {
		this.clearReconnectTimer();
		const delayMs = Math.min(4000, 350 * 2 ** Math.min(this.reconnectAttempts, 4));
		this.reconnectAttempts++;
		this.reconnectTimer = setTimeout(() => {
			this.connect();
		}, delayMs);
	}

	private clearReconnectTimer(): void {
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
	}

	private rejectAllPending(reason: string): void {
		for (const [id, pending] of this.pendingCommands) {
			clearTimeout(pending.timer);
			pending.reject(new Error(reason));
			this.pendingCommands.delete(id);
		}
	}
}
