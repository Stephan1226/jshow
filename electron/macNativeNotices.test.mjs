import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	assertNativeStamp,
	prepareMacNativeNotices,
	rendererSourceHash,
	verifyMacNativeNotices,
} from "../scripts/mac-native-notices.mjs";
import { whisperSourceSha256 } from "../scripts/whisper-source.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const bin = "electron/native/bin/darwin-arm64";
const files = ["jshow-render", "jshow-render.json", "whisper-cli", "whisper-runtime.json"];
const built =
	process.platform === "darwin" &&
	process.arch === "arm64" &&
	files.every((file) => existsSync(path.join(root, bin, file)));
let dir;
beforeEach(async () => {
	dir = await mkdtemp(path.join(os.tmpdir(), "jshow native "));
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe("Apple Silicon distribution", () => {
	it.each([
		"Cargo.toml",
		"Cargo.lock",
		"build.rs",
		"src/bridge/media.m",
		"src/composite.metal",
		"src/main.rs",
	])("invalidates the renderer stamp after editing %s", async (changed) => {
		const rust = path.join(dir, "electron/native/render");
		await mkdir(path.join(rust, "src/bridge"), { recursive: true });
		for (const name of [
			"Cargo.toml",
			"Cargo.lock",
			"build.rs",
			"src/bridge/media.m",
			"src/composite.metal",
			"src/main.rs",
		])
			await writeFile(path.join(rust, name), name);
		const original = rendererSourceHash(dir);
		await mkdir(path.join(rust, "target"));
		await writeFile(path.join(rust, "target/ignored"), "changes");
		expect(rendererSourceHash(dir)).toBe(original);
		await writeFile(path.join(rust, changed), "changes");
		expect(rendererSourceHash(dir)).not.toBe(original);
	});
	it.each(["sourceSha256", "contentSha256", "compiler"])("requires the expected %s", (key) => {
		const stamp = { sourceSha256: "a", contentSha256: "b", compiler: "rustc" };
		expect(() =>
			assertNativeStamp("jshow-render", JSON.parse(JSON.stringify(stamp)), stamp),
		).not.toThrow();
		expect(() =>
			assertNativeStamp("jshow-render", { ...stamp, [key]: "other" }, stamp),
		).toThrow(/Stale or mismatched/);
	});
	it.skipIf(!built)(
		"checks local helpers, the locked crate licenses and signed package contents",
		async () => {
			const dest = path.join(dir, "app.asar.unpacked", bin);
			const licenses = path.join(dir, "licenses");
			await mkdir(dest, { recursive: true });
			for (const file of files)
				await copyFile(path.join(root, bin, file), path.join(dest, file));
			const inventoryHash = prepareMacNativeNotices(root, licenses);
			for (const file of ["whisper-cli", "jshow-render"]) {
				const executable = path.join(dest, file);
				execFileSync(
					"codesign",
					[
						"--force",
						"--sign",
						"-",
						"--identifier",
						"com.stephan1226.jshow.test." + file,
						executable,
					],
					{ stdio: "pipe" },
				);
				execFileSync("codesign", ["--verify", "--strict", executable]);
			}

			const json = await readFile(path.join(licenses, "native/mac-arm64.json"), "utf8");
			expect(json).not.toContain(os.homedir());
			const manifest = JSON.parse(json);
			expect(manifest.whisper.sourceSha256).toBe(whisperSourceSha256);
			const unicode = manifest.renderer.packages.find((pkg) => pkg.name === "unicode-ident");
			const notice = unicode.files.find((entry) => entry.file.endsWith("LICENSE-UNICODE"));
			expect(notice.sha256).toMatch(/^[a-f0-9]{64}$/);
			const verify = () => verifyMacNativeNotices(root, dir, inventoryHash);
			expect(() => verifyMacNativeNotices(root, dir, "other")).toThrow(/inventory digest/);
			execFileSync(
				process.execPath,
				[
					"--input-type=module",
					"-e",
					`import {verifyMacNativeNotices} from "./scripts/mac-native-notices.mjs";verifyMacNativeNotices(process.cwd(),process.argv[1],process.argv[2]);`,
					dir,
					inventoryHash,
				],
				{ cwd: root, env: { PATH: "/usr/bin:/bin" } },
			);
			expect(verify).not.toThrow();
			const yarn = path.join(licenses, "native/whisper.cpp/LICENSE-YaRN");
			await writeFile(yarn, "damaged");
			expect(verify).toThrow(/Incorrect native notice/);
			await copyFile(path.join(root, "build/legal/whisper.cpp/LICENSE-YaRN"), yarn);
			const whisper = path.join(dest, "whisper-cli");
			const bytes = await readFile(whisper);
			bytes[Math.floor(bytes.length / 2)] ^= 1;
			await writeFile(whisper, bytes);
			expect(verify).toThrow(/whisper-cli/);
			await copyFile(path.join(root, bin, "whisper-cli"), whisper);
			await writeFile(path.join(licenses, "native", notice.file), "changed");
			expect(verify).toThrow(/Incorrect native notice/);
		},
		30000,
	);
});
