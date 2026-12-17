// A separate user-data-dir protects data but Electron can still take focus.
// A developer can explicitly opt in on a dedicated Mac or disposable VM.
export function requireDesktopAccess(env = process.env, platform = process.platform) {
	if (platform === "darwin" && env.JSHOW_ALLOW_DESKTOP_TESTS !== "1") {
		throw new Error(
			"This test opens windows on the current Mac. Run macos-e2e.yml on a hosted Mac (see docs/macos-e2e.md) or explicitly set JSHOW_ALLOW_DESKTOP_TESTS=1 on a dedicated test machine.",
		);
	}
}
