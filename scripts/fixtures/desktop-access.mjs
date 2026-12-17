// A separate user-data-dir protects data but Electron can still take focus.
// A developer can explicitly opt in on a dedicated Mac or disposable VM.
export function requireDesktopAccess(env = process.env, platform = process.platform) {
	if (platform === "darwin" && env.JSHOW_ALLOW_DESKTOP_TESTS !== "1") {
		throw new Error(
			"This test opens windows on the current Mac. Run macos-e2e.yml on a hosted Mac (see docs/macos-e2e.md) or explicitly set JSHOW_ALLOW_DESKTOP_TESTS=1 on a dedicated test machine.",
		);
	}
}

// Playwright also resolves inspector mode from npm config. It overrides
// headless launch, even in tools that use Chromium without the test runner.
export function guardPlaywright(
	env = process.env,
	args = process.argv,
	platform = process.platform,
) {
	if (platform !== "darwin" || env.JSHOW_ALLOW_DESKTOP_TESTS === "1") return;
	const debug = env.PWDEBUG ?? env.npm_config_pwdebug ?? env.npm_package_config_pwdebug;
	if (
		(debug && !["0", "false", "console"].includes(debug)) ||
		args.some((arg) => /^--(headed|debug|ui|ui-host|ui-port)(=|$)/.test(arg))
	)
		requireDesktopAccess(env, platform);
	// A failing headless test should not bring a browser report to the front.
	env.PLAYWRIGHT_HTML_OPEN = "never";
}
