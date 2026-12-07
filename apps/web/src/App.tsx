import { useEffect } from "react";
import { ApprovalModal } from "./components/approval/ApprovalModal.tsx";
import { ChatViewport } from "./components/chat/ChatViewport.tsx";
import { Composer } from "./components/chat/Composer.tsx";
import { TopBar } from "./components/chat/TopBar.tsx";
import { ContextCacheDrawer } from "./components/inspector/ContextCacheDrawer.tsx";
import { SessionSidebar } from "./components/sidebar/SessionSidebar.tsx";
import { useTheme } from "./lib/theme.ts";
import { useStudioStore } from "./store/studio-store.ts";

export function App() {
	// Ensure theme listener is active from root mount
	useTheme();

	const connect = useStudioStore((s) => s.connect);
	const disconnect = useStudioStore((s) => s.disconnect);
	const leftSidebarOpen = useStudioStore((s) => s.leftSidebarOpen);
	const rightDrawerOpen = useStudioStore((s) => s.rightDrawerOpen);

	useEffect(() => {
		connect();
		return () => {
			disconnect();
		};
	}, [connect, disconnect]);

	return (
		<div className="flex h-screen w-screen flex-col overflow-hidden bg-zinc-50 text-zinc-900 transition-colors duration-150 dark:bg-zinc-950 dark:text-zinc-100">
			<TopBar />

			<div className="flex min-h-0 flex-1 overflow-hidden">
				{leftSidebarOpen && <SessionSidebar />}

				<main className="flex min-w-0 flex-1 flex-col overflow-hidden">
					<ChatViewport />
					<Composer />
				</main>

				{rightDrawerOpen && <ContextCacheDrawer />}
			</div>

			<ApprovalModal />
		</div>
	);
}
