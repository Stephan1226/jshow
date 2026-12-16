import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import JSON5 from "json5";
import { expect, it } from "vitest";
import {
	macConfig,
	releaseEnvironment,
	sha256,
	verifyReleaseManifest,
} from "../scripts/release-mac.mjs";

it("builds an Apple Silicon release without automatic identity selection, API keys or publishing", () => {
	const base = {
		PATH: "/bin",
		DEVELOPER_DIR: "/Library/Developer/CommandLineTools",
		APPLE_API_KEY: "private",
		APPLE_ID: "private",
		APPLE_TEAM_ID: "private",
		CSC_LINK: "private",
		CSC_KEY_PASSWORD: "private",
		GITHUB_TOKEN: "private",
		GH_TOKEN: "private",
		JSHOW_DEV_OPEN_RECORDING_INPUT: "private",
		JSHOW_ARCH: "x64",
		WHISPER_RUNTIME_ALLOW_MISSING: "1",
		ELECTRON_RUN_AS_NODE: "1",
		npm_config_platform: "linux",
		RUSTFLAGS: "native",
	};
	const env = releaseEnvironment(base);
	expect(Object.values(env)).not.toContain("private");
	expect(env).toEqual({
		PATH: base.PATH,
		DEVELOPER_DIR: base.DEVELOPER_DIR,
		JSHOW_ARCH: "arm64",
		WHISPER_RUNTIME_ARCHS: "arm64",
		JSHOW_REBUILD_WHISPER: "1",
		CSC_IDENTITY_AUTO_DISCOVERY: "false",
		COPYFILE_DISABLE: "1",
	});
	expect(base.JSHOW_ARCH).toBe("x64");
	const original = JSON5.parse(
		readFileSync(new URL("../electron-builder.json5", import.meta.url), "utf8"),
	);
	const cfg = macConfig(original, "local");
	expect(cfg.mac.identity).toBe("-");
	expect(cfg.mac.notarize).toBe(false);
	expect(cfg.mac.hardenedRuntime).toBe(true);
	expect(cfg.publish).toBeNull();
	expect(cfg.directories.output).toBe("local");
	expect(cfg.beforePack).toBe("./scripts/prepare-distribution-notices.mjs");
	const paths = cfg.files.filter((f) => f.startsWith("electron/native/bin"));
	expect(paths).toHaveLength(9);
	expect(
		paths.every((f) => f.startsWith("electron/native/bin/darwin-arm64/") && !f.includes("*")),
	).toBe(true);
	expect(paths.some((f) => f.endsWith("/jshow-render"))).toBe(true);
	expect(paths.some((f) => f.endsWith("/whisper-cli"))).toBe(true);
	expect(paths.join(" ")).not.toMatch(/server|bench|quantize/);
	expect(original.files).toContain("electron/native/bin");
});
it("requires the exact clean release revision, platform, version and license", () => {
	const revision = "1".repeat(40);
	const version = "3.0.0";
	const manifest = {
		revision,
		product: "jshow",
		version,
		releaseProfile: "agpl",
		platform: "darwin",
		arch: "arm64",
		dirty: false,
	};
	expect(() => verifyReleaseManifest(manifest, version, revision)).not.toThrow();
	for (const field of Object.keys(manifest))
		expect(() =>
			verifyReleaseManifest({ ...manifest, [field]: "other" }, version, revision),
		).toThrow();
});
it("hashes artifact bytes using the standard SHA-256 format", async () => {
	const file = new URL("../LICENSE.md", import.meta.url);
	expect(await sha256(file)).toBe(createHash("sha256").update(readFileSync(file)).digest("hex"));
});
