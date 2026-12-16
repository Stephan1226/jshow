import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir } from "node:fs/promises";
import path from "node:path";

if (process.platform !== "darwin" || (process.env.JSHOW_ARCH || process.arch) !== "arm64") {
	console.log("[rust-render] Metal export is available on Apple Silicon.");
	process.exit(0);
}
const native = path.resolve("electron", "native");
const source = path.join(native, "render");
const targetDir = path.join(source, "target");
const arch = "aarch64-apple-darwin";
execFileSync(
	"cargo",
	["build", "--locked", "--release", "--target", arch, "--target-dir", targetDir],
	{
		cwd: source,
		env: { ...process.env, MACOSX_DEPLOYMENT_TARGET: "14.0" },
		stdio: "inherit",
	},
);
const output = path.join(native, "bin", "darwin-arm64");
await mkdir(output, { recursive: true });
const name = "jshow-render";
await copyFile(path.join(targetDir, arch, "release", name), path.join(output, name));
await chmod(path.join(output, name), 0o755);
