import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { access, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSON5 from "json5";
import { expect, it } from "vitest";
import {
	checkedRevision,
	checkoutRevision,
	releaseEnvironment,
	stageReleaseFiles,
} from "../scripts/isolated-release.mjs";
import {
	checkBuildPaths,
	macConfig,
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
		VITE_DEV_SERVER_URL: "private",
		FFMPEG_BIN: "private",
		FFPROBE_BIN: "private",
		WHISPER_CPP_PATH: "private",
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
	expect(cfg.npmRebuild).toBe(false);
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
it("stages verified files without exposing incomplete copies or replacing existing releases", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "jshow stage "));
	try {
		const source = path.join(root, "build");
		const output = path.join(root, "release");
		const target = path.join(output, "3.0.1");
		await mkdir(source);
		await writeFile(path.join(source, "asset.zip"), "fixture");
		const check = (pending) => {
			expect(readFileSync(path.join(pending, "asset.zip"), "utf8")).toBe("fixture");
			expect(readdirSync(output)).not.toContain("3.0.1");
		};
		expect(() =>
			stageReleaseFiles(source, target, (pending) => {
				check(pending);
				throw new Error("Bad checksum");
			}),
		).toThrow("Bad checksum");
		expect(readdirSync(output)).toEqual([]);
		expect(() =>
			stageReleaseFiles(source, target, (pending) => {
				check(pending);
				mkdirSync(target);
			}),
		).toThrow("Release target appeared");
		expect(readdirSync(target)).toEqual([]);
		expect(readdirSync(output)).toEqual(["3.0.1"]);
		await rm(target, { recursive: true });
		stageReleaseFiles(source, target, check);
		expect(readdirSync(output)).toEqual(["3.0.1"]);
		expect(readFileSync(path.join(target, "asset.zip"), "utf8")).toBe("fixture");
	} finally {
		await rm(root, { force: true, recursive: true });
	}
});

it("hashes artifact bytes using the standard SHA-256 format", async () => {
	const file = new URL("../LICENSE.md", import.meta.url);
	expect(await sha256(file)).toBe(createHash("sha256").update(readFileSync(file)).digest("hex"));
});

it("uses only files in the commit even when Vite's output has private ignored files", async () => {
	const temp = await mkdtemp(path.join(os.tmpdir(), "jshow git "));
	try {
		const checkout = path.join(temp, "source");
		const build = path.join(temp, "distribution");
		await mkdir(checkout);
		const git = (...args) =>
			execFileSync("git", args, {
				cwd: checkout,
				stdio: "pipe",
				env: {
					...process.env,
					GIT_CONFIG_NOSYSTEM: "1",
					GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
				},
			});
		git("init", "--quiet");
		await writeFile(path.join(checkout, ".gitignore"), "dist-electron/\n*.local\n");
		await mkdir(path.join(checkout, "public"));
		await writeFile(path.join(checkout, "public", "index.txt"), "tracked");
		git("add", ".");
		git(
			"-c",
			"user.name=jshow tests",
			"-c",
			"user.email=test@example.invalid",
			"commit",
			"-qm",
			"fixture",
		);
		await mkdir(path.join(checkout, "dist-electron"));
		await writeFile(path.join(checkout, "dist-electron", "stale.js"), "ignored");
		await writeFile(path.join(checkout, "public", "private.local"), "ignored");
		const revision = checkedRevision(checkout);
		checkoutRevision(checkout, build, revision);
		expect(checkedRevision(build)).toBe(revision);
		expect(readFileSync(path.join(build, "public/index.txt"), "utf8")).toBe("tracked");
		await expect(access(path.join(build, "public/private.local"))).rejects.toMatchObject({
			code: "ENOENT",
		});
		await expect(access(path.join(build, "dist-electron/stale.js"))).rejects.toMatchObject({
			code: "ENOENT",
		});
		await writeFile(path.join(checkout, "public/index.txt"), "changed");
		expect(() => checkedRevision(checkout)).toThrow(/Commit source changes/);
	} finally {
		await rm(temp, { force: true, recursive: true });
	}
});
it("catches an ordinary checkout path across a stream boundary even with a trailing slash", async () => {
	const dir = await mkdtemp(path.join(os.tmpdir(), "jshow path "));
	try {
		const filepath = path.join(dir, "runtime.node");
		const checkout = path.resolve("/private/tmp/outside");
		await writeFile(
			filepath,
			Buffer.concat([
				Buffer.alloc(1024 * 1024 - 5),
				Buffer.from(path.join(checkout, "target", "addon.o")),
			]),
		);
		await expect(checkBuildPaths(dir, [checkout + path.sep])).rejects.toThrow(
			"Build path in runtime.node",
		);
		await expect(checkBuildPaths(dir, ["/private/tmp/other"])).resolves.toBeUndefined();
	} finally {
		await rm(dir, { force: true, recursive: true });
	}
});

const hostedHome = path.resolve("/Users", "runner");
const speechPackage = "node_modules/sherpa-onnx-darwin-arm64";
const unpacked = "Contents/Resources/app.asar.unpacked";

it("rejects lookalike runtime paths and jshow checkout data on a hosted Mac", async () => {
	const dir = await mkdtemp(path.join(os.tmpdir(), "jshow hosted "));
	try {
		const vendor = path.join(dir, unpacked, speechPackage);
		await mkdir(vendor, { recursive: true });
		const file = path.join(vendor, "sherpa-onnx.node");
		await writeFile(file, path.join(hostedHome, "work/jshow/jshow/private.c"));
		await expect(checkBuildPaths(dir, [hostedHome])).rejects.toThrow("Build path in");
		await writeFile(file, path.join(hostedHome, "work/sherpa-onnx/sherpa-onnx/test"));
		await expect(checkBuildPaths(dir, [hostedHome])).rejects.toThrow();
	} finally {
		await rm(dir, { force: true, recursive: true });
	}
});

it.skipIf(process.platform !== "darwin" || process.arch !== "arm64")(
	"only accepts pinned upstream runner paths in the exact packaged speech binaries",
	async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), "jshow hosted "));
		try {
			const vendor = path.join(dir, unpacked, speechPackage);
			await mkdir(vendor, { recursive: true });
			for (const binary of [
				"libonnxruntime.dylib",
				"libsherpa-onnx-c-api.dylib",
				"sherpa-onnx.node",
			]) {
				await copyFile(path.join(speechPackage, binary), path.join(vendor, binary));
			}
			await expect(checkBuildPaths(dir, [hostedHome])).resolves.toBeUndefined();
			const other = path.join(hostedHome, "work/sherpa-onnx");
			await expect(checkBuildPaths(dir, [hostedHome, other])).rejects.toThrow(
				"Build path in",
			);
			const file = path.join(vendor, "sherpa-onnx.node");
			const misplaced = path.join(dir, "sherpa-onnx.node");
			await copyFile(file, misplaced);
			await expect(checkBuildPaths(dir, [hostedHome])).rejects.toThrow("Build path in");
			await rm(misplaced);
			const bytes = readFileSync(file);
			bytes[Math.floor(bytes.length / 2)] ^= 1;
			await writeFile(file, bytes);
			await expect(checkBuildPaths(dir, [hostedHome])).rejects.toThrow("Build path in");
		} finally {
			await rm(dir, { force: true, recursive: true });
		}
	},
);
