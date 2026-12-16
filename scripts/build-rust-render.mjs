import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { rendererStamp, rustCompiler } from "./mac-native-notices.mjs";

if (process.platform !== "darwin" || (process.env.JSHOW_ARCH || process.arch) !== "arm64") {
	console.log("[rust-render] Metal export is available on Apple Silicon.");
	process.exit(0);
}
const native = path.resolve("electron", "native");
const source = path.join(native, "render");
const targetDir = path.join(source, "target");
const arch = "aarch64-apple-darwin";
const flags =
	process.env.CARGO_ENCODED_RUSTFLAGS?.split("\x1f") ?? process.env.RUSTFLAGS?.split(/\s+/) ?? [];
const remap = [
	...flags.filter(Boolean),
	"--remap-path-prefix=" +
		path.resolve(process.env.CARGO_HOME || path.join(os.homedir(), ".cargo")) +
		"=cargo",
	"--remap-path-prefix=" + process.cwd() + "=jshow",
];
execFileSync(
	"cargo",
	["build", "--locked", "--release", "--target", arch, "--target-dir", targetDir],
	{
		cwd: source,
		env: {
			...process.env,
			RUSTC: rustCompiler,
			CARGO_ENCODED_RUSTFLAGS: remap.join("\x1f"),
			MACOSX_DEPLOYMENT_TARGET: "14.0",
		},
		stdio: "inherit",
	},
);
const output = path.join(native, "bin", "darwin-arm64");
await mkdir(output, { recursive: true });
const name = "jshow-render";
// macOS caches the signing identity of a previously executed inode.
// Publish a new file atomically so rebuilding a running helper cannot
// invalidate its signature or leave a partial executable behind.
const stage = await mkdtemp(path.join(output, ".jshow-render-"));
try {
	const pending = path.join(stage, name);
	await copyFile(path.join(targetDir, arch, "release", name), pending);
	await chmod(pending, 0o755);
	const stamp = path.join(stage, name + ".json");
	await writeFile(stamp, JSON.stringify(rendererStamp(process.cwd(), pending), null, 2) + "\n");
	await rename(pending, path.join(output, name));
	await rename(stamp, path.join(output, name + ".json"));
} finally {
	await rm(stage, { recursive: true, force: true });
}
