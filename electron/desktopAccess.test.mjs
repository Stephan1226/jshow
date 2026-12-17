import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { guardPlaywright, requireDesktopAccess } from "../scripts/fixtures/desktop-access.mjs";
import { releaseEnvironment } from "../scripts/isolated-release.mjs";

it("keeps desktop checks off the working Mac by default, including in CI shells", () => {
	for (const env of [
		{},
		{ CI: "true" },
		{ JSHOW_ALLOW_DESKTOP_TESTS: "0" },
		{ JSHOW_ALLOW_DESKTOP_TESTS: "yes" },
	]) {
		expect(() => requireDesktopAccess(env, "darwin")).toThrow("macos-e2e.yml");
		expect(() => requireDesktopAccess(releaseEnvironment(env), "darwin")).toThrow(
			"macos-e2e.yml",
		);
	}
	expect(() => requireDesktopAccess({}, "linux")).not.toThrow();
});

it("carries an explicit opt-in into the clean build without other app overrides", () => {
	const env = { JSHOW_ALLOW_DESKTOP_TESTS: "1", JSHOW_DEV_OPEN_RECORDING_INPUT: "private" };
	expect(() => requireDesktopAccess(env, "darwin")).not.toThrow();
	const clean = releaseEnvironment(releaseEnvironment(env));
	expect(() => requireDesktopAccess(clean, "darwin")).not.toThrow();
	expect(clean.JSHOW_DEV_OPEN_RECORDING_INPUT).toBeUndefined();
});

it("guards Electron launchers before they can run", () => {
	const scripts = new URL("../scripts/", import.meta.url);
	const files = readdirSync(scripts).filter((name) => name.endsWith(".mjs"));
	const launchers = files.filter((name) => {
		const code = readFileSync(new URL(name, scripts), "utf8");
		return /from "electron"|_electron as electron/.test(code);
	});
	expect(launchers).toContain("smoke-desktop.mjs");
	for (const name of launchers) {
		const source = readFileSync(new URL(name, scripts), "utf8");
		expect(source, name).toContain('import "./fixtures/desktop-only.mjs"');
	}
});

it("guards non-ESM tests before showing windows or starting capture", () => {
	const fixtures = new URL("../scripts/", import.meta.url);
	for (const [file, before] of [
		["test-macos-capture-recovery.py", "args.out.mkdir"],
		["fixtures/recording-main.cjs", 'require("electron")'],
	]) {
		const source = readFileSync(new URL(file, fixtures), "utf8");
		expect(source.indexOf("JSHOW_ALLOW_DESKTOP_TESTS")).toBeGreaterThanOrEqual(0);
		expect(source.indexOf("JSHOW_ALLOW_DESKTOP_TESTS")).toBeLessThan(source.indexOf(before));
	}
});

it("protects the Mac from headed modes, implicit Playwright inspectors and auto-open reports", () => {
	for (const arg of ["--headed", "--debug", "--ui", "--ui-port=8080"]) {
		expect(() => guardPlaywright({}, [arg], "darwin")).toThrow("macos-e2e.yml");
	}
	for (const key of ["PWDEBUG", "npm_config_pwdebug", "npm_package_config_pwdebug"]) {
		expect(() => guardPlaywright({ [key]: "1" }, [], "darwin")).toThrow("macos-e2e.yml");
	}
	for (const value of ["", "console", "0", "false"]) {
		const env = { PWDEBUG: value, npm_config_pwdebug: "1", PLAYWRIGHT_HTML_OPEN: "always" };
		guardPlaywright(env, ["--list"], "darwin");
		expect(env.PLAYWRIGHT_HTML_OPEN).toBe("never");
	}
	expect(() =>
		guardPlaywright({ JSHOW_ALLOW_DESKTOP_TESTS: "1" }, ["--headed"], "darwin"),
	).not.toThrow();
});
