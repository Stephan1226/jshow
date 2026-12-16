import path from "node:path";

// Do not let the shell redirect the editor to a live Vite developer
// profile, choose a different tool, or trigger an unrelated export.
export function fixtureEnvironment(profile, base = process.env) {
	if (!path.isAbsolute(profile)) throw new Error("An absolute fixture directory is required");
	const env = Object.fromEntries(
		Object.entries(base).filter(
			([key]) =>
				!/^(?:JSHOW_|VITE_DEV_SERVER_URL$|FFMPEG_BIN$|FFPROBE_BIN$|WHISPER_CPP_PATH$|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$|NODE_PATH$|TMPDIR$|TMP$|TEMP$|GH_TOKEN$|GITHUB_TOKEN$|GITLAB_TOKEN$|APPLE_|CSC_)/i.test(
					key,
				),
		),
	);
	return { ...env, TMPDIR: profile + path.sep, TEMP: profile, TMP: profile };
}
