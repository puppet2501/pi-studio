import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const serverPort = process.env.PORT ?? "3001";

export default defineConfig({
	plugins: [react(), tailwindcss()],
	server: {
		port: 5173,
		proxy: {
			"/api": {
				target: `http://127.0.0.1:${serverPort}`,
				changeOrigin: true,
			},
			"/ws": {
				target: `ws://127.0.0.1:${serverPort}`,
				ws: true,
			},
		},
	},
});
