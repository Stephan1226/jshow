import assert from "node:assert/strict";

// A direct inspector call to app.quit() can interrupt the synchronous native
// constructor of a new window on macOS. Ask the main event loop to quit once
// that work returns, and check the child's actual exit, including signals.
export async function quitElectron(
	instance,
	profile,
	{ discardScratch = false, timeout = 12000 } = {},
) {
	if (!instance) return;
	const child = instance.process();
	if (child.exitCode === null && child.signalCode === null) {
		const exited = new Promise((resolve) => child.once("exit", resolve));
		const timer = setTimeout(() => {
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
		}, timeout);
		try {
			const schedule = instance.evaluate(
				({ app, ipcMain }, { profile, discardScratch }) => {
					if (app.getPath("userData") !== profile)
						throw new Error("Unexpected test profile");
					setImmediate(() => {
						if (discardScratch) ipcMain.emit("set-has-unsaved-changes", {}, false);
						app.quit();
					});
				},
				{ profile, discardScratch },
			);
			await Promise.race([schedule, exited]);
			await exited;
		} catch (error) {
			// Never remove the profile underneath a still-running child.
			// An inspector disconnect can race a successful process exit.
			await exited;
			if (child.signalCode !== null || child.exitCode !== 0) throw error;
		} finally {
			clearTimeout(timer);
		}
	}
	assert.equal(child.signalCode, null, "Electron received " + child.signalCode);
	assert.equal(child.exitCode, 0, "Electron exited with " + child.exitCode);
}
