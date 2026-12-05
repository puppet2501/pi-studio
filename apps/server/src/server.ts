import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { serve } from "@hono/node-server";
import type { ClientCommand, ServerPacket } from "@pi-studio/shared";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { type WebSocket, WebSocketServer } from "ws";
import { StudioSessionHost, type StudioSessionHostOptions } from "./session-host.ts";

export interface CreateStudioServerOptions extends StudioSessionHostOptions {
	port?: number;
	hostname?: string;
}

export interface StudioServerInstance {
	host: StudioSessionHost;
	port: number;
	close: () => Promise<void>;
}

function sendJson(ws: WebSocket, packet: ServerPacket): void {
	if (ws.readyState === ws.OPEN) {
		ws.send(JSON.stringify(packet));
	}
}

export async function createStudioServer(
	options: CreateStudioServerOptions = {},
): Promise<StudioServerInstance> {
	const host = await StudioSessionHost.create(options);

	const app = new Hono();
	app.use("/api/*", cors());

	app.get("/api/health", (c) => {
		return c.json({
			ok: true,
			runtimeMode: host.runtimeMode,
			cwd: host.cwd,
			sessionId: host.session.sessionId,
			model: host.session.model
				? `${host.session.model.provider}/${host.session.model.id}`
				: null,
		});
	});

	const wss = new WebSocketServer({ noServer: true });

	wss.on("connection", (ws: WebSocket) => {
		// 1. Immediately push full atomic snapshot on connect
		sendJson(ws, {
			type: "snapshot",
			data: host.getSnapshot(),
		});

		// Also proactively push historical sessions list if persisted
		if (host.session.sessionManager.isPersisted()) {
			void host
				.handleCommand({ id: "init_sessions", type: "list_sessions" }, (packet) => {
					sendJson(ws, packet);
				})
				.catch(() => {
					// Ignore initial session list errors
				});
		}

		// 2. Subscribe to real-time packets from StudioSessionHost
		const unsubscribe = host.subscribe((packet) => {
			sendJson(ws, packet);
		});

		ws.on("message", async (rawData) => {
			let command: ClientCommand;
			try {
				const text = typeof rawData === "string" ? rawData : rawData.toString("utf8");
				command = JSON.parse(text) as ClientCommand;
			} catch (err) {
				sendJson(ws, {
					type: "command_error",
					id: "invalid_json",
					error: err instanceof Error ? err.message : "Invalid JSON payload",
				});
				return;
			}

			if (!command || typeof command !== "object" || typeof command.id !== "string" || typeof command.type !== "string") {
				sendJson(ws, {
					type: "command_error",
					id: "invalid_command",
					error: "Missing command id or type",
				});
				return;
			}

			try {
				await host.handleCommand(command, (packet) => sendJson(ws, packet));
				sendJson(ws, {
					type: "command_ack",
					id: command.id,
					ok: true,
				});
			} catch (err) {
				sendJson(ws, {
					type: "command_error",
					id: command.id,
					error: err instanceof Error ? err.message : String(err),
				});
			}
		});

		ws.on("close", () => {
			unsubscribe();
		});

		ws.on("error", () => {
			unsubscribe();
		});
	});

	const requestedPort = options.port ?? 3001;
	const hostname = options.hostname ?? "127.0.0.1";

	const httpServer = await new Promise<ReturnType<typeof serve>>((resolve) => {
		const srv = serve(
			{
				fetch: app.fetch,
				port: requestedPort,
				hostname,
			},
			() => {
				resolve(srv);
			},
		);
	});

	httpServer.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
		const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
		if (url.pathname === "/ws") {
			wss.handleUpgrade(req, socket, head, (ws) => {
				wss.emit("connection", ws, req);
			});
		} else {
			socket.destroy();
		}
	});

	const address = httpServer.address() as AddressInfo | string | null;
	const resolvedPort =
		typeof address === "object" && address !== null ? address.port : requestedPort;

	let closed = false;
	const close = async (): Promise<void> => {
		if (closed) return;
		closed = true;

		for (const client of wss.clients) {
			client.terminate();
		}

		await new Promise<void>((resolve) => {
			wss.close(() => resolve());
		});

		await new Promise<void>((resolve, reject) => {
			httpServer.close((err) => {
				if (err) reject(err);
				else resolve();
			});
		});

		await host.dispose();
	};

	return {
		host,
		port: resolvedPort,
		close,
	};
}
