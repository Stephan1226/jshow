// Local-only release command. No publishing credentials or Apple identity are used.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	cpSync,
	createReadStream,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSON5 from "json5";
import { requireDesktopAccess } from "./fixtures/desktop-access.mjs";
import { checkedRevision, releaseEnvironment } from "./isolated-release.mjs";
import { machoContentHash } from "./macho-content-hash.mjs";
import { whisperSourceSha256, whisperVersion } from "./whisper-source.mjs";

const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const native = "electron/native/bin/darwin-arm64";
const addon = "node_modules/uiohook-napi/build/Release/uiohook_napi.node";
const publicTarOptions = [
	"--no-mac-metadata",
	"--uid",
	"0",
	"--gid",
	"0",
	"--uname",
	"root",
	"--gname",
	"wheel",
];
const helpers = [
	"jshow-native-cursor-monitor",
	"jshow-permission-drag-helper",
	"jshow-render",
	"jshow-render.json",
	"jshow-screencapturekit-helper",
	"jshow-system-cursors",
	"jshow-window-list",
	"whisper-cli",
	"whisper-runtime.json",
];

export function macConfig(base, output) {
	assert.equal(base.productName, "jshow");
	assert.equal(base.appId, "com.stephan1226.jshow");
	assert(base.files.includes("electron/native/bin"), "Unexpected native file settings");
	return {
		...base,
		publish: null,
		npmRebuild: false,
		directories: { ...base.directories, output },
		files: [
			...base.files.flatMap((file) =>
				file === "electron/native/bin"
					? helpers.map((name) => native + "/" + name)
					: [file],
			),
			"!node_modules/uiohook-napi/bin/**",
			"!node_modules/uiohook-napi/prebuilds/**",
		],
		mac: { ...base.mac, identity: "-", notarize: false, hardenedRuntime: true },
	};
}
export function verifyReleaseManifest(manifest, version, revision) {
	assert.equal(manifest.revision, revision, "Source revision mismatch");
	assert.equal(manifest.product, "jshow");
	assert.equal(manifest.version, version);
	assert.equal(manifest.releaseProfile, "agpl");
	assert.equal(manifest.platform, "darwin");
	assert.equal(manifest.arch, "arm64");
	assert.equal(manifest.dirty, false, "Build requires a clean checkout");
}
export async function sha256(file) {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(file)) hash.update(chunk);
	return hash.digest("hex");
}

const env = releaseEnvironment(process.env);
const run = (bin, args, options = {}) =>
	execFileSync(bin, args, { cwd: root, env, stdio: "inherit", ...options });
const output = (bin, args, options = {}) =>
	run(bin, args, { ...options, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" }).trim();
const node = (...args) => run(process.execPath, args);
function script(name, ...args) {
	assert(process.env.npm_execpath, "Run via npm run release:mac");
	node(process.env.npm_execpath, "run", name, ...args);
}

async function packSource(work, out, stem, revision) {
	const name = stem + "-source";
	const source = path.join(work, name);
	mkdirSync(source);
	const archive = path.join(work, "tracked.tar");
	run("git", ["archive", "--format=tar", "--output=" + archive, revision]);
	run("/usr/bin/tar", ["-xf", archive, "-C", source]);
	writeFileSync(path.join(source, "GIT_REVISION"), revision + "\n");
	// Include the statically linked libuiohook sources and build recipe
	// from the lockfile-verified npm install, without any prebuilt objects.
	const hook = path.join(source, "vendor/uiohook-napi");
	mkdirSync(hook, { recursive: true });
	for (const file of [
		"binding.gyp",
		"libuiohook",
		"src",
		"dist",
		"package.json",
		"LICENSE",
		"README.md",
	]) {
		cpSync(path.join(root, "node_modules/uiohook-napi", file), path.join(hook, file), {
			recursive: true,
		});
	}
	const crate = path.join(source, "electron/native/render");
	// Vendor from the same locked graph as the binary. Verify resolution
	// with an empty Cargo home to avoid relying on a local registry cache.
	const vendor = path.join(source, "vendor/rust");
	run("cargo", ["vendor", "--locked", "--offline", vendor], {
		cwd: crate,
		stdio: ["ignore", "ignore", "inherit"],
	});
	mkdirSync(path.join(source, ".cargo"), { recursive: true });
	writeFileSync(
		path.join(source, ".cargo/config.toml"),
		'[source.crates-io]\nreplace-with = "vendored-sources"\n\n[source.vendored-sources]\ndirectory = "vendor/rust"\n',
	);
	const archiveFile = path.join(out, name + ".tar.gz");
	await checkBuildPaths(source);
	run("/usr/bin/tar", [...publicTarOptions, "-czf", archiveFile, "-C", work, name]);
	// Rebuild from the actual archive before it can leave the staging directory.
	const extracted = path.join(work, "source-check");
	const emptyHome = path.join(work, "empty-cargo");
	mkdirSync(extracted);
	mkdirSync(emptyHome);
	run("/usr/bin/tar", ["-xzf", archiveFile, "-C", extracted]);
	const cwd = path.join(extracted, name);
	assert.equal(readFileSync(path.join(cwd, "GIT_REVISION"), "utf8").trim(), revision);
	const offline = { ...env, CARGO_HOME: emptyHome, CARGO_NET_OFFLINE: "true" };
	run(process.execPath, ["scripts/build-rust-render.mjs"], { cwd, env: offline });
	// The harness uses the prepared checkout's FFmpeg module and runs
	// the helper resolved relative to the extracted tree.
	run(process.execPath, [path.join(root, "scripts/smoke-rust-render.mjs")], {
		cwd,
		env: offline,
	});
}

function verifyApp(app, version, revision) {
	const plist = path.join(app, "Contents/Info.plist");
	const value = (key) => output("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", plist]);
	assert.equal(value("CFBundleShortVersionString"), version);
	assert.equal(value("CFBundleName"), "jshow");
	assert.equal(value("CFBundleIdentifier"), "com.stephan1226.jshow");
	assert.equal(value("LSMinimumSystemVersion"), "14.0");
	assert.equal(output("lipo", ["-archs", path.join(app, "Contents/MacOS/jshow")]), "arm64");
	run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
	const details = spawnSync("/usr/bin/codesign", ["-d", "--verbose=3", app], {
		env,
		encoding: "utf8",
	});
	assert.equal(details.status, 0);
	assert.match(details.stderr, /^Signature=adhoc$/m);
	assert.match(details.stderr, /^CodeDirectory .*flags=.*\bruntime\b/m);
	const resources = path.join(app, "Contents/Resources");
	verifyReleaseManifest(
		JSON.parse(readFileSync(path.join(resources, "licenses/manifest.json"), "utf8")),
		version,
		revision,
	);
	const bins = path.join(resources, "app.asar.unpacked/electron/native/bin");
	assert.deepEqual(readdirSync(bins), ["darwin-arm64"]);
	assert.deepEqual(readdirSync(path.join(bins, "darwin-arm64")).sort(), [...helpers].sort());
	const unpacked = path.join(resources, "app.asar.unpacked");
	const hook = path.join(unpacked, "node_modules/uiohook-napi");
	assert.deepEqual(
		readdirSync(hook, { recursive: true }).filter((f) => f.endsWith(".node")),
		["build/Release/uiohook_napi.node"],
	);
	// Loading the module exercises binary compatibility without starting hooks.
	const binding = createRequire(import.meta.url)(path.join(unpacked, addon));
	assert.equal(typeof binding.start, "function");
	assert.equal(typeof binding.stop, "function");
	return resources;
}

// GitHub-hosted macOS jobs share a home directory name with the upstream
// builds of these three sherpa-onnx-darwin-arm64 2.0.1 binaries. These
// content digests were derived from the package-lock verified npm tarball.
const hostedHome = Buffer.from(path.join("/Users", "runner") + "/");
const speechBinaries = new Map([
	[
		"libonnxruntime.dylib",
		{
			project: "onnxruntime-libs",
			count: 589,
			hash: "a32e18ff7e8c3681d7baacc3b490a44e60576daaefc4c617e6014673e5f6dae8",
		},
	],
	[
		"libsherpa-onnx-c-api.dylib",
		{
			project: "sherpa-onnx",
			count: 259,
			hash: "21ad4347267b5ab1e9d7d186ee1bef1b244f8f5357cbb4124eccd94436e66c96",
		},
	],
	[
		"sherpa-onnx.node",
		{
			project: "sherpa-onnx",
			count: 1,
			hash: "c3cdacf810cc7086734ee9cabf67ea11abd47b098375e81a92d5ae8ab966c685",
		},
	],
]);
const speechPackage = "Contents/Resources/app.asar.unpacked/node_modules/sherpa-onnx-darwin-arm64";

function matchesUpstreamBuild(dir, file) {
	const pin = speechBinaries.get(path.basename(file));
	if (!pin || path.relative(dir, path.dirname(file)) !== speechPackage) return false;
	const binary = readFileSync(file);
	const prefix = Buffer.from(
		hostedHome.toString() + "work/" + pin.project + "/" + pin.project + "/",
	);
	// The Mach-O content digest excludes signing metadata. Check every
	// occurrence, even inside the signature, before trusting that digest.
	let count = 0;
	for (let i = binary.indexOf(hostedHome); i !== -1; i = binary.indexOf(hostedHome, i + 1)) {
		if (!binary.subarray(i, i + prefix.length).equals(prefix)) return false;
		count++;
	}
	return count === pin.count && machoContentHash(binary) === pin.hash;
}

export async function checkBuildPaths(dir, forbidden = [root, os.homedir()]) {
	const paths = forbidden
		.filter((folder) => folder.length > 4)
		.map((text) => Buffer.from(path.resolve(text) + path.sep));
	if (!paths.length) return;
	const overlap = Math.max(...paths.map((p) => p.length));
	for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile()) continue;
		const file = path.join(entry.parentPath, entry.name);
		let upstreamHome = false;
		let last = Buffer.alloc(0);
		for await (const bytes of createReadStream(file, { highWaterMark: 1024 * 1024 })) {
			const data = Buffer.concat([last, bytes]);
			for (const marker of paths) {
				if (!data.includes(marker)) continue;
				if (marker.equals(hostedHome)) {
					upstreamHome ||= matchesUpstreamBuild(dir, file);
					if (upstreamHome) continue;
				}
				throw new Error("Build path in " + path.relative(dir, file));
			}
			last = data.subarray(-overlap);
		}
	}
}

async function main() {
	requireDesktopAccess();
	process.chdir(root);
	assert(
		process.platform === "darwin" && process.arch === "arm64",
		"Use native arm64 Node on Apple Silicon",
	);
	const { version } = JSON.parse(readFileSync("package.json", "utf8"));
	assert.match(version, /^\d+\.\d+\.\d+$/);
	const revision = checkedRevision(root);
	assert.equal(process.argv[2], revision, "Run via npm run release:mac");
	const stem = "jshow-" + version;
	const target = path.join(root, "release", version);
	assert(
		!existsSync(target),
		"Move the previous " + version + " release directory before rebuilding.",
	);
	mkdirSync(".tmp", { recursive: true });
	const work = mkdtempSync(path.join(root, ".tmp", "mac-release-"));
	try {
		const dist = path.join(work, "artifacts");
		const build = path.join(work, "built");
		const verify = path.join(work, "verify");
		const config = path.join(work, "builder.json");
		mkdirSync(dist);
		mkdirSync(verify);
		// Start with npm ci --ignore-scripts. Rebuild the native dependencies
		// explicitly to control the FFmpeg source and build.
		assert(process.env.npm_execpath, "Run via npm run release:mac");
		const deps = JSON.parse(
			output(process.execPath, [process.env.npm_execpath, "ls", "--depth=0", "--json"], {
				maxBuffer: 8388608,
			}),
		);
		assert(
			Object.values(deps.dependencies).every((pkg) => !pkg.extraneous),
			"Run npm ci --ignore-scripts in a fresh checkout.",
		);
		node("node_modules/electron/install.js");
		for (const name of [
			"rebuild:native",
			"install:ffmpeg",
			"build:whisper-runtime",
			"build:native-helpers",
			"build:render",
			"test:render",
			"i18n:check",
			"typecheck",
		])
			script(name);
		// node-gyp emits absolute paths in the Mach-O STABS. Keep only
		// the freshly rebuilt runtime and strip it before the bundle is signed.
		const stripped = path.join(work, "uiohook_napi.node");
		run("/usr/bin/strip", ["-S", "-o", stripped, addon]);
		renameSync(stripped, addon);
		node("node_modules/vite/bin/vite.js", "build");
		script("normalize:electron-main-cjs");
		script("smoke:electron-main-cjs");
		script("smoke:desktop");
		writeFileSync(
			config,
			JSON.stringify(
				macConfig(JSON5.parse(readFileSync("electron-builder.json5", "utf8")), build),
				null,
				2,
			),
		);
		node(
			"node_modules/electron-builder/cli.js",
			"--mac",
			"--arm64",
			"--dir",
			"--config",
			config,
			"--publish",
			"never",
		);
		const app = path.join(build, "mac-arm64", "jshow.app");
		verifyApp(app, version, revision);
		const zip = path.join(dist, stem + "-arm64.zip");
		// Preserve symlinks and executable modes without Finder metadata,
		// AppleDouble sidecars or Info-ZIP UID/GID extra fields.
		run("/usr/bin/zip", ["-q", "-X", "-y", "-r", zip, "jshow.app"], { cwd: path.dirname(app) });
		const names = output("/usr/bin/unzip", ["-Z1", zip]);
		assert(
			names
				.split("\n")
				.every((name) => name.startsWith("jshow.app/") && !name.includes("/._")),
			"Unexpected ZIP metadata",
		);
		run("/usr/bin/ditto", ["-x", "-k", zip, verify]);
		const extracted = path.join(verify, "jshow.app");
		const resources = verifyApp(extracted, version, revision);
		await checkBuildPaths(extracted);
		node("scripts/smoke-wallpapers.mjs", path.join(resources, "assets/wallpapers"));
		run(process.execPath, ["scripts/smoke-packaged-binaries.mjs"], {
			env: { ...env, JSHOW_RELEASE_DIR: verify },
		});
		const executable = path.join(extracted, "Contents/MacOS/jshow");
		run(process.execPath, ["scripts/smoke-caption-fonts.mjs", "--packaged"], {
			env: { ...env, JSHOW_TEST_APP: executable },
		});
		run(process.execPath, ["scripts/benchmark-rust-render.mjs"], {
			env: {
				...env,
				JSHOW_BENCH_APP: executable,
				JSHOW_BENCH_RUNS: "1",
			},
		});
		await packSource(work, dist, stem, revision);
		run("/usr/bin/tar", [
			...publicTarOptions,
			"-czf",
			path.join(dist, stem + "-ffmpeg-sources.tar.gz"),
			"-C",
			path.join(resources, "licenses/ffmpeg"),
			"sources",
		]);
		const whisper = path.join(".tmp/whisper-runtime", whisperVersion + ".tar.gz");
		assert.equal(await sha256(whisper), whisperSourceSha256, "Whisper source digest mismatch");
		copyFileSync(
			whisper,
			path.join(dist, "whisper.cpp-" + whisperVersion.slice(1) + ".tar.gz"),
		);
		const checksums = [];
		for (const name of readdirSync(dist).sort())
			checksums.push((await sha256(path.join(dist, name))) + "  " + name);
		writeFileSync(path.join(dist, "SHA256SUMS.txt"), checksums.join("\n") + "\n");
		run("/usr/bin/shasum", ["-a", "256", "-c", "SHA256SUMS.txt"], { cwd: dist });
		assert.equal(checkedRevision(root), revision, "The checkout changed during packaging.");
		mkdirSync(path.dirname(target), { recursive: true });
		renameSync(dist, target);
		console.log(
			"Checked local ad hoc release at " + path.relative(root, target) + " from " + revision,
		);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
	await main();
