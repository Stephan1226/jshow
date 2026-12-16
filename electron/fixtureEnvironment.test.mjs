import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { fixtureEnvironment } from "../scripts/fixtures/environment.mjs";
import { checkFixtureProfile, quitElectron } from "../scripts/fixtures/quit-electron.mjs";

it("strips app overrides and keeps scratch writes in the test profile", () => {
	const root = path.resolve(os.tmpdir(), "sample");
	const base = {
		Path: "path",
		npm_config_platform: "win32",
		NPM_CONFIG_ARCH: "x64",
		JSHOW_SMOKE_EXPORT: "1",
		VITE_DEV_SERVER_URL: "dev",
		ffmpeg_bin: "external",
		FFPROBE_BIN: "external",
		WHISPER_CPP_PATH: "external",
		ELECTRON_RUN_AS_NODE: "1",
		Node_Options: "external",
		TMPDIR: "old",
		tmp: "old",
		TEMP: "old",
		GH_TOKEN: "private",
		APPLE_ID: "private",
		CSC_LINK: "private",
	};
	expect(fixtureEnvironment(root, base)).toEqual({
		Path: "path",
		TMPDIR: root + path.sep,
		TMP: root,
		TEMP: root,
	});
	expect(base.TMPDIR).toBe("old");
	expect(() => fixtureEnvironment("./relative")).toThrow("absolute");
});
it.skipIf(process.platform === "win32")(
	"stops a verified detached test group before returning a timeout",
	async () => {
		const child = spawn(
			process.execPath,
			[
				"-e",
				`
		const {spawn}=require("node:child_process");
		const worker=spawn(process.execPath,["-e","setTimeout(()=>{},10000)"],{stdio:"ignore"});
		process.send({pid:worker.pid});
		setTimeout(()=>{},10000);
	`,
			],
			{ detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"] },
		);
		try {
			const [{ pid }] = await once(child, "message");
			const instance = {
				process: () => child,
				evaluate: async () => ({ profile: "test", pid: child.pid }),
			};
			await checkFixtureProfile(instance, "test");
			await expect(quitElectron(instance, "test", { timeout: 30 })).rejects.toThrow(
				"timed out",
			);
			expect(child.signalCode).toBe("SIGKILL");
			expect(() => process.kill(pid, 0)).toThrow();
		} finally {
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
		}
	},
);

it("resolves the prepared media tool even under a shell override and a different working directory", () => {
	const moduleUrl = new URL("../scripts/fixtures/environment.mjs", import.meta.url);
	const command =
		"import {fixtureFfmpeg} from " +
		JSON.stringify(moduleUrl.href) +
		";process.stdout.write(fixtureFfmpeg)";
	const actual = execFileSync(process.execPath, ["--input-type=module", "-e", command], {
		cwd: path.resolve(os.tmpdir()),
		env: { ...fixtureEnvironment(path.resolve(os.tmpdir())), FFMPEG_BIN: "wrong" },
		encoding: "utf8",
	});
	const file = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
	expect(actual).toEqual(
		fileURLToPath(new URL("../../node_modules/ffmpeg-static/" + file, moduleUrl)),
	);
});
