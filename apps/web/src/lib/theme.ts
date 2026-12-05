import { useSyncExternalStore } from "react";

export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "pi-studio-theme";

function readStoredThemeMode(): ThemeMode {
	if (typeof window === "undefined") return "system";
	try {
		const raw = window.localStorage.getItem(STORAGE_KEY);
		if (raw === "light" || raw === "dark" || raw === "system") {
			return raw;
		}
	} catch {
		// Ignore storage access errors
	}
	return "system";
}

function getSystemPrefersDark(): boolean {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
		return true;
	}
	return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
	if (mode === "system") {
		return getSystemPrefersDark() ? "dark" : "light";
	}
	return mode;
}

function applyThemeToDom(resolved: ResolvedTheme): void {
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	root.classList.toggle("dark", resolved === "dark");
	root.style.colorScheme = resolved;
}

interface ThemeSnapshot {
	mode: ThemeMode;
	resolved: ResolvedTheme;
}

let currentMode: ThemeMode = readStoredThemeMode();
let currentSnapshot: ThemeSnapshot = {
	mode: currentMode,
	resolved: resolveTheme(currentMode),
};

const listeners = new Set<() => void>();
let mediaListenerInitialized = false;

function notifyListeners(): void {
	for (const listener of listeners) {
		listener();
	}
}

function refreshSnapshot(): void {
	const resolved = resolveTheme(currentMode);
	applyThemeToDom(resolved);
	if (currentSnapshot.mode !== currentMode || currentSnapshot.resolved !== resolved) {
		currentSnapshot = { mode: currentMode, resolved };
		notifyListeners();
	}
}

function ensureMediaQueryListener(): void {
	if (mediaListenerInitialized || typeof window === "undefined" || typeof window.matchMedia !== "function") {
		return;
	}
	mediaListenerInitialized = true;
	applyThemeToDom(currentSnapshot.resolved);

	const mql = window.matchMedia("(prefers-color-scheme: dark)");
	mql.addEventListener("change", () => {
		if (currentMode === "system") {
			refreshSnapshot();
		}
	});

	window.addEventListener("storage", (e) => {
		if (e.key === STORAGE_KEY) {
			currentMode = readStoredThemeMode();
			refreshSnapshot();
		}
	});
}

export function setThemeMode(mode: ThemeMode): void {
	currentMode = mode;
	if (typeof window !== "undefined") {
		try {
			window.localStorage.setItem(STORAGE_KEY, mode);
		} catch {
			// Ignore storage errors
		}
	}
	refreshSnapshot();
}

export function cycleThemeMode(): void {
	const order: ThemeMode[] = ["light", "dark", "system"];
	const next = order[(order.indexOf(currentMode) + 1) % order.length] ?? "system";
	setThemeMode(next);
}

function subscribeTheme(listener: () => void): () => void {
	ensureMediaQueryListener();
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function getThemeSnapshot(): ThemeSnapshot {
	ensureMediaQueryListener();
	return currentSnapshot;
}

const SERVER_SNAPSHOT: ThemeSnapshot = { mode: "system", resolved: "dark" };

export function useTheme() {
	const snapshot = useSyncExternalStore(
		subscribeTheme,
		getThemeSnapshot,
		() => SERVER_SNAPSHOT,
	);

	return {
		themeMode: snapshot.mode,
		resolvedTheme: snapshot.resolved,
		setThemeMode,
		cycleThemeMode,
	};
}
