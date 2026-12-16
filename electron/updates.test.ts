import { describe, expect, it, vi } from "vitest";
import { newerRelease } from "./updates";
vi.mock("electron", () => ({ app: {}, ipcMain: {}, shell: {}, dialog: {} }));

describe("jshow release selection", () => {
	it("accepts only an upgrade to a stable release", () => {
		expect(newerRelease({ tag_name: "v3.0.1" }, "3.0.0")).toBe("v3.0.1");
		expect(newerRelease({ tag_name: "v3.0.0" }, "3.0.0")).toBeNull();
		expect(newerRelease({ tag_name: "v2.0.0" }, "3.0.0")).toBeNull();
		expect(newerRelease({ tag_name: "v4.0.0", draft: true }, "3.0.0")).toBeNull();
		expect(newerRelease({ tag_name: "v4.0.0", prerelease: true }, "3.0.0")).toBeNull();
	});
	it.each([
		"https://other.test",
		"v4.0.0/../",
		"v4.0.0\n",
		"v9.0.0-rc.2",
		null,
	])("rejects malformed tags (%s)", (tag_name) => {
		expect(() => newerRelease({ tag_name }, "3.0.0")).toThrow();
	});
});
