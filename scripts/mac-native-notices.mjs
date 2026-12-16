import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { machoContentHash } from "./macho-content-hash.mjs";
import {
	whisperLicenseDigests,
	whisperRecipeSha256,
	whisperSourceRevision,
	whisperSourceSha256,
	whisperSourceUrl,
	whisperVersion,
} from "./whisper-source.mjs";

export const rustCompiler = process.env.RUSTC || "rustc";
const renderDir = "electron/native/render";
const binDir = "electron/native/bin/darwin-arm64";
const sha = (data) => createHash("sha256").update(data).digest("hex");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const tool = (cwd, command, ...args) =>
	execFileSync(command, args, { cwd, encoding: "utf8" }).trim();

// Stamp the exact set of source inputs, including the Metal shader embedded by Rust.
export function rendererSourceHash(projectDir) {
	const dir = path.join(projectDir, renderDir);
	const inputs = [
		"Cargo.toml",
		"Cargo.lock",
		"build.rs",
		...readdirSync(path.join(dir, "src"), { recursive: true, withFileTypes: true })
			.filter((entry) => entry.isFile())
			.map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
			.sort(),
	];
	return sha(
		JSON.stringify(inputs.map((file) => [file, sha(readFileSync(path.join(dir, file)))])),
	);
}

function helperHash(file) {
	const binary = readFileSync(file);
	const hash = machoContentHash(binary);
	if (binary.readUInt32LE(4) !== 0x0100000c || binary.readUInt32LE(12) !== 2)
		throw new Error("Expected an arm64 Mach-O executable: " + path.basename(file));
	return hash;
}

export function rendererStamp(projectDir, file) {
	return {
		sourceSha256: rendererSourceHash(projectDir),
		contentSha256: helperHash(file),
		compiler: tool(path.join(projectDir, renderDir), rustCompiler, "--version"),
	};
}

export function assertNativeStamp(name, actual, expected) {
	if (!isDeepStrictEqual(actual, expected)) {
		throw new Error(
			"Stale or mismatched " + name + " build. Rebuild the macOS helpers before packaging.",
		);
	}
}

function verifyWhisper(binaries) {
	const binary = path.join(binaries, "whisper-cli");
	const stamp = path.join(binaries, "whisper-runtime.json");
	if (!existsSync(binary) || !existsSync(stamp))
		throw new Error(
			"Apple Silicon packaging requires Whisper. Install CMake and run npm run build:whisper-runtime.",
		);
	const whisper = {
		version: whisperVersion,
		platform: "darwin",
		arch: "arm64",
		macosDeploymentTarget: "14.0",
		binary: "whisper-cli",
		sourceSha256: whisperSourceSha256,
		recipeSha256: whisperRecipeSha256,
		contentSha256: helperHash(binary),
	};
	assertNativeStamp("whisper-cli", readJson(stamp), whisper);
	return {
		...whisper,
		source: whisperSourceUrl,
		revision: whisperSourceRevision,
		licenses: Object.entries(whisperLicenseDigests).map(([file, sha256]) => ({
			file: "whisper.cpp/" + file,
			sha256,
		})),
	};
}

function nativeInventory(projectDir, binaries, visit) {
	const rust = path.join(projectDir, renderDir);
	const renderer = rendererStamp(projectDir, path.join(binaries, "jshow-render"));
	assertNativeStamp("jshow-render", readJson(path.join(binaries, "jshow-render.json")), renderer);
	const whisper = verifyWhisper(binaries);
	for (const name of ["jshow-render", "whisper-cli"]) {
		const imports = tool(projectDir, "otool", "-L", path.join(binaries, name))
			.split("\n")
			.slice(1);
		if (
			!imports.length ||
			imports.some((line) => !/^\s+\/(usr\/lib|System\/Library)\//.test(line))
		)
			throw new Error("Non-system dependency in " + name);
	}
	function notice(directory, file, destination) {
		const data = readFileSync(path.join(directory, file));
		if (!data.toString("utf8").trim()) throw new Error("Empty notice: " + destination);
		visit(destination, data);
		return { file: destination, sha256: sha(data) };
	}
	for (const expected of whisper.licenses) {
		const actual = notice(path.join(projectDir, "build/legal"), expected.file, expected.file);
		if (actual.sha256 !== expected.sha256)
			throw new Error("Whisper license checksum mismatch: " + expected.file);
	}
	const metadata = JSON.parse(
		tool(rust, "cargo", "metadata", "--locked", "--offline", "--format-version=1"),
	);
	const packages = metadata.packages
		.filter((pkg) => pkg.id !== metadata.resolve.root)
		.map((pkg) => {
			const dir = path.dirname(pkg.manifest_path);
			const names = readdirSync(dir)
				.filter((name) => /^(LICENSE|COPYING|NOTICE)([._-]|$)/i.test(name))
				.sort();
			if (
				!pkg.license ||
				!names.length ||
				(pkg.license.includes("Unicode-3.0") && !names.includes("LICENSE-UNICODE"))
			)
				throw new Error("Check required license files for " + pkg.name);
			const files = names.map((name) =>
				notice(dir, name, "rust/" + pkg.name + "@" + pkg.version + "/" + name),
			);
			return { name: pkg.name, version: pkg.version, license: pkg.license, files };
		});
	const docs = path.join(tool(rust, rustCompiler, "--print", "sysroot"), "share/doc/rust");
	if (
		!existsSync(path.join(docs, "COPYRIGHT-library.html")) ||
		!existsSync(path.join(docs, "licenses/MIT.txt")) ||
		!existsSync(path.join(docs, "licenses/Apache-2.0.txt"))
	)
		throw new Error(
			"Install the Rust toolchain documentation (rustup component add rust-docs) for the standard library notices.",
		);
	const standardLibrary = [
		"COPYRIGHT-library.html",
		...readdirSync(path.join(docs, "licenses"))
			.sort()
			.map((name) => "licenses/" + name),
	].map((name) => notice(docs, name, "rust/stdlib/" + name));
	return {
		renderer: {
			...renderer,
			lockSha256: sha(readFileSync(path.join(rust, "Cargo.lock"))),
			packages,
			standardLibrary,
		},
		whisper,
	};
}

export function prepareMacNativeNotices(projectDir, outputDir) {
	const base = path.join(outputDir, "native");
	const inventory = nativeInventory(projectDir, path.join(projectDir, binDir), (name, data) => {
		const out = path.join(base, name);
		mkdirSync(path.dirname(out), { recursive: true });
		writeFileSync(out, data);
	});
	const data = JSON.stringify(inventory, null, 2) + "\n";
	writeFileSync(path.join(base, "mac-arm64.json"), data);
	return sha(data);
}

// Verification runs on the published app. Use its sealed inventory and the
// matching checkout, without depending on the verifier's local Rust toolchain.
export function verifyMacNativeNotices(projectDir, resourcesDir, inventoryHash) {
	const base = path.join(resourcesDir, "licenses/native");
	const binaries = path.join(resourcesDir, "app.asar.unpacked", binDir);
	const data = readFileSync(path.join(base, "mac-arm64.json"));
	if (sha(data) !== inventoryHash) throw new Error("Incorrect macOS native inventory digest");
	const { renderer, whisper } = JSON.parse(data);
	assertNativeStamp("whisper-cli", whisper, verifyWhisper(binaries));
	const stamp = readJson(path.join(binaries, "jshow-render.json"));
	assertNativeStamp("jshow-render", stamp, {
		sourceSha256: rendererSourceHash(projectDir),
		contentSha256: helperHash(path.join(binaries, "jshow-render")),
		compiler: renderer.compiler,
	});
	const { packages, standardLibrary, lockSha256, ...recorded } = renderer;
	assertNativeStamp("jshow-render", recorded, stamp);
	if (
		!/^rustc [0-9]/.test(stamp.compiler) ||
		!packages.length ||
		!standardLibrary.length ||
		lockSha256 !== sha(readFileSync(path.join(projectDir, renderDir, "Cargo.lock")))
	)
		throw new Error("Invalid Rust dependency inventory");
	for (const { file, sha256 } of [
		...whisper.licenses,
		...standardLibrary,
		...packages.flatMap((pkg) => pkg.files),
	]) {
		if (
			!/^(rust|whisper\.cpp)\//.test(file) ||
			file.split("/").includes("..") ||
			file.includes("\\") ||
			sha(readFileSync(path.join(base, file))) !== sha256
		)
			throw new Error("Incorrect native notice: " + file);
	}
}
