import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { requireDesktopAccess } from "./fixtures/desktop-access.mjs";
export function releaseEnvironment(base) {
	const env = Object.fromEntries(
		Object.entries(base).filter(
			([key]) =>
				!/^(?:GIT_|VITE_DEV_SERVER_URL$|FFMPEG_BIN$|FFPROBE_BIN$|WHISPER_CPP_PATH$|NODE_OPTIONS$|NODE_PATH$|INIT_CWD$|CSC_|WIN_CSC_|APPLE_|JSHOW_|WHISPER_RUNTIME_|ELECTRON_RUN_AS_NODE|ELECTRON_SKIP_BINARY_DOWNLOAD|GH_TOKEN|GITHUB_TOKEN|GITLAB_TOKEN|npm_config_(?:arch|platform)|RUSTFLAGS|CARGO_ENCODED_RUSTFLAGS)/i.test(
					key,
				),
		),
	);
	return {
		...env,
		...(base.JSHOW_ALLOW_DESKTOP_TESTS === "1" ? { JSHOW_ALLOW_DESKTOP_TESTS: "1" } : {}),
		JSHOW_ARCH: "arm64",
		JSHOW_REBUILD_WHISPER: "1",
		WHISPER_RUNTIME_ARCHS: "arm64",
		CSC_IDENTITY_AUTO_DISCOVERY: "false",
		COPYFILE_DISABLE: "1",
	};
}

const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
function git(cwd, args) {
	return execFileSync("git", args, {
		cwd,
		env: releaseEnvironment(process.env),
		encoding: "utf8",
		stdio: ["ignore", "pipe", "inherit"],
	}).trim();
}
export function checkedRevision(repo) {
	const revision = git(repo, ["rev-parse", "--verify", "HEAD"]);
	assert.match(revision, /^[a-f0-9]{40}$/);
	assert.equal(
		git(repo, ["status", "--porcelain", "--untracked-files=normal"]),
		"",
		"Commit source changes before creating a release.",
	);
	return revision;
}

// A clean git status cannot tell whether old bundles or ignored public
// files are present. Only check out the named commit into a new directory.
export function checkoutRevision(repo, checkout, revision) {
	assert(!existsSync(checkout), "Expected an unused build directory");
	git(repo, [
		"clone",
		"--quiet",
		"--shared",
		"--local",
		"--no-checkout",
		"--no-tags",
		"--",
		repo,
		checkout,
	]);
	git(checkout, ["checkout", "--quiet", "--detach", revision]);
	assert.equal(checkedRevision(checkout), revision);
}

export function stageReleaseFiles(source, target, verify) {
	const output = path.dirname(target);
	mkdirSync(output, { recursive: true });
	// Node 24.23 rejects a pre-existing destination even when it is an
	// empty directory. Keep the private parent and copy to a new child.
	const staging = mkdtempSync(path.join(output, ".verified-"));
	try {
		const pending = path.join(staging, "files");
		cpSync(source, pending, { recursive: true, errorOnExist: true, force: false });
		verify(pending);
		assert(!existsSync(target), "Release target appeared during packaging.");
		renameSync(pending, target);
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
}

function main() {
	requireDesktopAccess();
	assert(
		process.platform === "darwin" && process.arch === "arm64",
		"Use native arm64 Node on Apple Silicon",
	);
	assert(process.env.npm_execpath, "Run via npm run release:mac");
	const revision = checkedRevision(root);
	const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
	assert.match(version, /^\d+\.\d+\.\d+$/);
	const output = path.join(root, "release");
	const target = path.join(output, version);
	assert(!existsSync(target), "Move the existing release directory before rebuilding " + version);
	const scratch = mkdtempSync("/private/tmp/jshow-build-");
	try {
		const cwd = path.join(scratch, "source");
		checkoutRevision(root, cwd, revision);
		const env = releaseEnvironment(process.env);
		env.PATH = env.PATH.split(path.delimiter)
			.filter((p) => p && !p.endsWith("/node_modules/.bin"))
			.join(path.delimiter);
		env.PWD = cwd;
		const run = (bin, args, dir = cwd) =>
			execFileSync(bin, args, { cwd: dir, env, stdio: "inherit" });
		run(process.execPath, [
			process.env.npm_execpath,
			"ci",
			"--ignore-scripts",
			"--no-audit",
			"--no-fund",
		]);
		run(process.execPath, ["scripts/release-mac.mjs", revision]);
		assert.equal(checkedRevision(root), revision, "Checkout changed during release.");
		stageReleaseFiles(path.join(cwd, "release", version), target, (pending) => {
			run("/usr/bin/shasum", ["-a", "256", "-c", "SHA256SUMS.txt"], pending);
		});
		console.log("Prepared release/" + version + " for " + revision);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
