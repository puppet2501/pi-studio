import { resolve } from "node:path";
import { createStudioServer } from "./server.ts";

const forceDemo = process.argv.includes("--demo") || process.env.STUDIO_DEMO === "1";
const port = Number.parseInt(process.env.PORT ?? "3001", 10);
const defaultRepoRoot = resolve(import.meta.dirname, "../../..");
const cwd = process.env.STUDIO_CWD
	? resolve(process.env.STUDIO_CWD)
	: process.env.INIT_CWD
		? resolve(process.env.INIT_CWD)
		: defaultRepoRoot;

const studioServer = await createStudioServer({
	cwd,
	port,
	forceDemo,
});

console.log(
	`[Pi Studio] Server listening on http://127.0.0.1:${studioServer.port} (WS ws://127.0.0.1:${studioServer.port}/ws) | mode=${studioServer.host.runtimeMode.toUpperCase()} | cwd=${studioServer.host.cwd}`,
);

let shuttingDown = false;
async function gracefulShutdown(signal: string): Promise<void> {
	if (shuttingDown) return;
	shuttingDown = true;
	console.log(`\n[Pi Studio] Received ${signal}, shutting down gracefully...`);
	try {
		await studioServer.close();
	} finally {
		process.exit(0);
	}
}

process.on("SIGINT", () => void gracefulShutdown("SIGINT"));
process.on("SIGTERM", () => void gracefulShutdown("SIGTERM"));
