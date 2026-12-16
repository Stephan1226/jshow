import path from "node:path";
import { fileURLToPath } from "node:url";

// Resolve only the copy prepared by this checkout's install step.
// ffmpeg-static's default export also accepts an ambient FFMPEG_BIN.
export const fixtureFfmpeg = fileURLToPath(
	new URL(
		"../../node_modules/ffmpeg-static/ffmpeg" + (process.platform === "win32" ? ".exe" : ""),
		import.meta.url,
	),
);

// Do not let the shell redirect the editor to a live Vite developer
// profile, choose a different tool, or trigger an unrelated export.
export function fixtureEnvironment(profile, base = process.env) {
	if (!path.isAbsolute(profile)) throw new Error("An absolute fixture directory is required");
	const env = Object.fromEntries(
		Object.entries(base).filter(
			([key]) =>
				!/^(?:JSHOW_|VITE_DEV_SERVER_URL$|FFMPEG_BIN$|FFPROBE_BIN$|WHISPER_CPP_PATH$|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$|NODE_PATH$|npm_config_(?:platform|arch)$|TMPDIR$|TMP$|TEMP$|GH_TOKEN$|GITHUB_TOKEN$|GITLAB_TOKEN$|APPLE_|CSC_)/i.test(
					key,
				),
		),
	);
	return { ...env, TMPDIR: profile + path.sep, TEMP: profile, TMP: profile };
}
