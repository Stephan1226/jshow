import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const verified = new WeakMap();
const running = (child) => child.exitCode === null && child.signalCode === null;

// Check the actual profile before making edits. Playwright launches an
// isolated process group on Unix and wraps Electron with cmd.exe on Windows.
export async function checkFixtureProfile(instance, profile) {
	const child = instance.process();
	const identity = await instance.evaluate(({ app }) => ({
		profile: app.getPath("userData"),
		pid: process.pid,
	}));
	assert.equal(identity.profile, profile, "Unexpected test profile");
	assert(Number.isSafeInteger(child.pid) && child.pid > 1 && child.pid !== process.pid);
	if (process.platform !== "win32") {
		assert.equal(identity.pid, child.pid);
		const pgid = Number(
			execFileSync("/bin/ps", ["-o", "pgid=", "-p", String(child.pid)], {
				encoding: "utf8",
				timeout: 3000,
			}).trim(),
		);
		assert.equal(pgid, child.pid, "Expected an isolated Electron process group");
	}
	verified.set(instance, { profile, pid: child.pid, appPid: identity.pid });
	return identity.pid;
}

export function armFixtureTimeout(instance, timeout) {
	const child = instance.process();
	const timer = setTimeout(() => {
		const lease = verified.get(instance);
		if (lease && lease.pid === child.pid && running(child)) stopGroup(lease.pid);
	}, timeout);
	timer.unref();
	return timer;
}

function groupAlive(pid) {
	try {
		process.kill(-pid, 0);
		return true;
	} catch (error) {
		if (error.code === "ESRCH") return false;
		if (error.code === "EPERM") return true;
		throw error;
	}
}

function stopGroup(pid) {
	if (process.platform === "win32") {
		execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
			windowsHide: true,
			timeout: 5000,
		});
	} else {
		try {
			process.kill(-pid, "SIGKILL");
		} catch (error) {
			if (error.code !== "ESRCH") throw error;
		}
	}
}

async function waitForGroup(pid) {
	if (!pid || process.platform === "win32") return;
	for (let i = 0; i < 80 && groupAlive(pid); i++) {
		if (i === 20) stopGroup(pid);
		await delay(50);
	}
	assert(!groupAlive(pid), "Electron test processes are still running");
}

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
	const lease = verified.get(instance);
	if (lease) {
		assert.equal(lease.profile, profile, "Unexpected test profile");
		assert.equal(lease.pid, child.pid);
	}
	let error;
	let expired = false;
	if (running(child)) {
		const exited = new Promise((resolve) => child.once("exit", () => resolve("exit")));
		const controller = new AbortController();
		const timer = delay(timeout, "timeout", { signal: controller.signal });
		try {
			const scheduled = instance
				.evaluate(
					({ app, ipcMain }, { profile, discardScratch }) => {
						if (app.getPath("userData") !== profile) return false;
						setImmediate(() => {
							if (discardScratch) ipcMain.emit("set-has-unsaved-changes", {}, false);
							app.quit();
						});
						return true;
					},
					{ profile, discardScratch },
				)
				.catch((cause) => {
					error = cause;
				});
			const match = await Promise.race([scheduled, exited, timer]);
			if (match === false) {
				verified.delete(instance);
				throw new Error("Unexpected test profile");
			}
			if ((await Promise.race([exited, timer])) === "timeout" && running(child)) {
				expired = true;
				assert(lease, "Refusing to force-stop an unverified instance");
				stopGroup(lease.pid);
				await Promise.race([exited, delay(5000, undefined, { signal: controller.signal })]);
				assert(!running(child), "Electron test did not exit after timeout");
			}
		} finally {
			controller.abort();
		}
	}
	await waitForGroup(lease?.pid);
	verified.delete(instance);
	if (expired || child.signalCode || child.exitCode !== 0)
		throw new Error(
			"Electron " +
				(expired ? "timed out and " : "") +
				"exited with " +
				(child.signalCode ?? child.exitCode),
			{ cause: error },
		);
}
