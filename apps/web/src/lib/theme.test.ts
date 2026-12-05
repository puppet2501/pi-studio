import { describe, expect, it } from "vitest";
import { resolveTheme, setThemeMode } from "./theme.ts";

describe("theme mode resolution", () => {
	it("resolves explicit light and dark modes deterministically", () => {
		expect(resolveTheme("light")).toBe("light");
		expect(resolveTheme("dark")).toBe("dark");
		setThemeMode("light");
		expect(resolveTheme("light")).toBe("light");
		setThemeMode("system");
	});
});
