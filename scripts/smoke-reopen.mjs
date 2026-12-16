// Delay an in-flight diagnostic write in a disposable profile so the
// follow-up launch is delivered after will-quit but before its drain ends.
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import { quitElectron } from "./fixtures/quit-electron.mjs";

async function check(mode) {
	const profile = await mkdtemp(path.join(await realpath(os.tmpdir()), "jshow-reopen-"));
	const media = path.join(profile, "recordings", "sample.mp4");
	const destination = path.join(profile, "Reopened.jshow");
	const owner = path.join(profile, "instance-sessions", ".locks", "primary.owner.json");
	let app;
	let watchdog;
	try {
		await mkdir(path.dirname(media));
		await copyFile("tests/ui/fixtures/filmstrip.mp4", media);
		await writeFile(
			path.join(profile, "app-settings.json"),
			JSON.stringify({ "jshow.locale": "en", "jshow.checkUpdates": false }),
		);
		await writeFile(
			destination,
			JSON.stringify({
				version: 2,
				videoPath: media,
				editor: {
					wallpaper: "#122333",
					autoCaptions: [
						{ id: "saved", text: "Welcome back", startMs: 200, endMs: 2200 },
					],
					autoCaptionSettings: { enabled: true },
				},
			}),
		);
		const env = Object.fromEntries(
			Object.entries(process.env).filter(
				([k]) =>
					!k.startsWith("JSHOW_") &&
					![
						"VITE_DEV_SERVER_URL",
						"ELECTRON_RUN_AS_NODE",
						"FFMPEG_BIN",
						"FFPROBE_BIN",
					].includes(k),
			),
		);
		app = await electron.launch({
			args: [".", "--user-data-dir=" + profile],
			env: { ...env, TMPDIR: profile + path.sep, JSHOW_DEV_OPEN_RECORDING_INPUT: media },
			timeout: 30000,
		});
		const child = app.process();
		watchdog = setTimeout(() => {
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
		}, 60000);
		const editor = await app.firstWindow({ timeout: 20000 });
		const expectOwner = async () =>
			assert.equal(JSON.parse(await readFile(owner, "utf8")).pid, child.pid);
		await expect(editor.locator('[data-variant="clip"]').first()).toBeVisible({
			timeout: 20000,
		});
		await expectOwner();
		await app.evaluate(({ app, desktopCapturer, systemPreferences }, root) => {
			desktopCapturer.getSources = async () => [];
			systemPreferences.getMediaAccessStatus = () => "denied";
			systemPreferences.askForMediaAccess = async () => false;
			if (app.getPath("userData") !== root) throw new Error("Wrong profile");
			delete process.env.JSHOW_DEV_OPEN_RECORDING_INPUT;
			const fs = process.getBuiltinModule("node:fs/promises");
			const log = process
				.getBuiltinModule("node:path")
				.join(app.getPath("logs"), "app-diagnostics.json");
			const rename = fs.rename;
			fs.rename = async (from, to) => {
				if (to === log) {
					fs.rename = rename;
					await new Promise((resolve) => {
						const timeout = setTimeout(resolve, 10000);
						globalThis.resumeWrite = () => {
							clearTimeout(timeout);
							resolve();
						};
					});
				}
				return rename(from, to);
			};
		}, profile);
		await editor.evaluate(() => {
			void window.electronAPI.appendAppDiagnostics([
				new Date().toISOString() + " reopen fixture",
			]);
		});
		await expect.poll(() => app.evaluate(() => !!globalThis.resumeWrite)).toBe(true);
		const exited = new Promise((resolve) =>
			child.once("exit", (code, signal) => resolve({ code, signal })),
		);
		if (mode === "cancel-hidden") {
			await editor.evaluate(() => window.electronAPI.showRecordingPermissions());
			await expect
				.poll(() =>
					app.evaluate(({ BrowserWindow }) => {
						const windows = BrowserWindow.getAllWindows();
						return (
							windows.some(
								(w) =>
									w.isVisible() &&
									w.webContents.getURL().includes("windowType=onboarding"),
							) &&
							windows.some(
								(w) =>
									!w.isVisible() &&
									w.webContents.getURL().includes("windowType=editor"),
							)
						);
					}),
				)
				.toBe(true);
		}
		const dashboard = editor.getByRole("dialog", { name: "Projects dashboard" });
		if (mode === "cancel-menu") {
			await app.evaluate(({ Menu }) =>
				Menu.getApplicationMenu()
					.items.flatMap((item) => item.submenu?.items ?? [])
					.find((item) => item.accelerator === "CmdOrCtrl+O")
					.click(),
			);
			await expect(dashboard).toBeVisible();
		}
		await app.evaluate(
			({ app, BrowserWindow, Menu, session, ipcMain, dialog }, { project, mode }) => {
				if (mode === "save" || mode.startsWith("cancel")) {
					const editor = BrowserWindow.getAllWindows().find((w) =>
						w.webContents.getURL().includes("windowType=editor"),
					);
					const contents = editor.webContents;
					const send = contents.send.bind(contents);
					contents.send = (channel, ...args) => {
						if (channel === "menu-load-project") globalThis.replayed = args[0] === true;
						if (channel === "request-save-before-close") {
							globalThis.saves = (globalThis.saves || 0) + 1;
							if (mode.startsWith("cancel")) {
								// Invoke the real preload API while before-quit waits for the
								// editor to report its save result.
								void contents
									.executeJavaScript(
										"window.electronAPI.showRecordingPermissions()",
									)
									.then(() => {
										globalThis.windowsDuringQuit =
											BrowserWindow.getAllWindows().length;
										ipcMain.emit(
											"save-before-close-done",
											{ sender: contents },
											false,
											args[0],
										);
									});
								return;
							}
						}
						send(channel, ...args);
					};
					if (mode.startsWith("cancel")) {
						dialog.showMessageBox = async (...args) => {
							globalThis.savePrompt = {
								parent: args.length === 2,
								visible: editor.isVisible(),
							};
							globalThis.canceled = true;
							return { response: 1 };
						};
					}
					app.once("before-quit", () => {
						ipcMain.emit("set-has-unsaved-changes", { sender: contents }, true);
						if (mode === "save")
							app.emit("open-file", { preventDefault: () => undefined }, project);
						if (mode === "cancel-menu")
							Menu.getApplicationMenu()
								.items.flatMap((item) => item.submenu?.items ?? [])
								.find((item) => item.accelerator === "CmdOrCtrl+O")
								.click();
						// Cancel tests a Finder request sent just before app.quit().
					});
				}
				if (mode === "menu") {
					session.defaultSession.webRequest.onBeforeRequest(
						{ urls: ["http://127.0.0.1/*"] },
						(details, callback) => {
							if (details.url.includes("/EditorWindow-"))
								setTimeout(() => callback({}), 400);
							else callback({});
						},
					);
				}
				if (mode === "early")
					app.once("before-quit", () =>
						app.emit("open-file", { preventDefault: () => undefined }, project),
					);
				app.once("will-quit", (event) => {
					globalThis.deferred = event.defaultPrevented;
					if (mode === "finder") {
						app.emit("open-file", { preventDefault: () => undefined }, project);
						app.emit("activate", {}, false);
					}
					if (mode === "hud-timer") ipcMain.emit("hud-overlay-close", {});
					if (mode === "dock" || mode === "hud-timer") app.emit("activate", {}, false);
					if (mode === "shortcut")
						app.emit("second-instance", {}, [], process.cwd(), {
							jshowDesktopLaunch: true,
						});
					if (mode === "menu") {
						const open = Menu.getApplicationMenu()
							?.items.flatMap((item) => item.submenu?.items ?? [])
							.find((item) => item.accelerator === "CmdOrCtrl+O");
						globalThis.menuFound = Boolean(open);
						open?.click();
					}
					globalThis.openedEarly = BrowserWindow.getAllWindows().length;
				});
				setImmediate(() => {
					if (mode === "cancel")
						app.emit("open-file", { preventDefault: () => undefined }, project);
					app.quit();
				});
			},
			{ project: destination, mode },
		);
		if (mode.startsWith("cancel")) {
			await expect.poll(() => app.evaluate(() => globalThis.canceled)).toBe(true);
			await expectOwner();
			assert.equal(await app.evaluate(() => globalThis.saves), 1);
			if (mode !== "cancel-hidden")
				assert.equal(await app.evaluate(() => globalThis.windowsDuringQuit), 1);
			if (mode === "cancel-hidden") {
				assert.deepEqual(await app.evaluate(() => globalThis.savePrompt), {
					parent: false,
					visible: false,
				});
				await expect
					.poll(() =>
						app.evaluate(({ BrowserWindow }) =>
							BrowserWindow.getAllWindows().some(
								(w) =>
									w.webContents.getURL().includes("windowType=editor") &&
									w.isVisible(),
							),
						),
					)
					.toBe(true);
				await expect(editor.locator('[data-variant="clip"]').first()).toBeVisible();
			} else if (mode === "cancel-menu") {
				await expect.poll(() => app.evaluate(() => globalThis.replayed)).toBe(true);
				await editor.evaluate(
					() =>
						new Promise((resolve) =>
							requestAnimationFrame(() => requestAnimationFrame(resolve)),
						),
				);
				await expect(dashboard).toBeVisible();
			} else {
				await expect(editor.locator(".editor-header-title")).toContainText("Reopened", {
					timeout: 10000,
				});
				await expect(editor.locator('[data-variant="caption"]')).toHaveCount(1);
			}
			await app.evaluate(({ ipcMain }) => {
				ipcMain.emit("set-has-unsaved-changes", {}, false);
				globalThis.resumeWrite();
			});
			await quitElectron(app, profile);
			assert.deepEqual(await exited, { code: 0, signal: null });
			app = undefined;
			await assert.rejects(readFile(owner), { code: "ENOENT" });
			console.log(
				"PASS · Canceled quit after failed save, blocked late permission IPC and kept the original editor",
				mode,
			);
			return;
		}
		await expect
			.poll(() => app.evaluate(() => globalThis.deferred), {
				intervals: [15, 25, 50],
				timeout: 2000,
			})
			.toBe(true);
		assert.equal(
			await app.evaluate(() => globalThis.openedEarly),
			0,
			"Reopened before shutdown cleanup completed",
		);
		await expectOwner();
		if (mode === "save") assert.equal(await app.evaluate(() => globalThis.saves), 1);
		if (mode === "menu") assert(await app.evaluate(() => globalThis.menuFound));
		if (mode === "hud-timer") await new Promise((resolve) => setTimeout(resolve, 250));
		if (mode === "finder") {
			// The terminal exit deadline is three seconds. A queued document
			// must not be shown while the previous write remains blocked.
			await new Promise((resolve) => setTimeout(resolve, 3250));
			assert.equal(
				await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
				0,
			);
			await expectOwner();
		}
		await app.evaluate(() => {
			globalThis.resumeWrite();
		});
		if (mode === "quit") {
			assert.deepEqual(await exited, { code: 0, signal: null });
			app = undefined;
			await assert.rejects(readFile(owner), { code: "ENOENT" });
			console.log("PASS · No activation during cleanup, exited normally");
			return;
		}
		const hud = ["dock", "shortcut", "hud-timer"].includes(mode);
		const role = hud ? "hud-overlay" : "editor";
		const primary = () =>
			app.windows().filter((w) => !w.isClosed() && w.url().includes("windowType=" + role));
		await expect.poll(() => primary().length, { timeout: 15000 }).toBe(1);
		const [reopened] = primary();
		if (hud) {
			// On a Mac with missing permissions the permissions page takes
			// over as soon as the HUD finishes checking its prerequisites.
			const waitPermissions = process.platform === "darwin" && mode === "hud-timer";
			await expect
				.poll(() =>
					app.evaluate(
						({ BrowserWindow }, waitPermissions) =>
							BrowserWindow.getAllWindows().some((w) => {
								if (!w.isVisible()) return false;
								const url = w.webContents.getURL();
								return (
									(!waitPermissions && url.includes("windowType=hud-overlay")) ||
									(url.includes("windowType=onboarding") &&
										url.includes("permissionsOnly=1"))
								);
							}),
						waitPermissions,
					),
				)
				.toBe(true);
		} else if (mode === "menu") {
			await expect(reopened.getByRole("dialog", { name: "Projects dashboard" })).toBeVisible({
				timeout: 10000,
			});
			await app.evaluate(({ Menu }) =>
				Menu.getApplicationMenu()
					.items.flatMap((item) => item.submenu?.items ?? [])
					.find((item) => item.accelerator === "CmdOrCtrl+O")
					.click(),
			);
			await expect(reopened.getByRole("dialog", { name: "Projects dashboard" })).toHaveCount(
				0,
			);
		} else {
			await expect(reopened.locator('[data-variant="caption"]')).toHaveCount(1, {
				timeout: 20000,
			});
			await expect(reopened.locator(".editor-header-title")).toContainText("Reopened");
			await reopened.getByRole("radio", { name: "Captions", exact: true }).click();
			await reopened
				.getByRole("button", { name: "Edit & import captions", exact: true })
				.click();
			const dialog = reopened.getByRole("dialog", { name: "Edit & import captions" });
			await expect(dialog.locator("textarea").first()).toHaveValue("Welcome back");
			await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
		}
		await expectOwner();
		const types = await app.evaluate(({ BrowserWindow }) =>
			BrowserWindow.getAllWindows().map((w) => {
				const url = w.webContents.getURL();
				return url ? new URL(url).searchParams.get("windowType") : null;
			}),
		);
		assert.equal(types.filter((type) => type === role).length, 1);
		const allowed = hud
			? ["hud-overlay", "onboarding", "permission-accessory", null]
			: ["editor"];
		assert(
			types.every((type) => allowed.includes(type)),
			JSON.stringify(types),
		);
		await quitElectron(app, profile);
		assert.deepEqual(await exited, { code: 0, signal: null });
		app = undefined;
		await assert.rejects(readFile(owner), { code: "ENOENT" });
		console.log("PASS · Delayed shutdown and reactivation", mode);
	} finally {
		try {
			if (app) {
				await app.evaluate(() => globalThis.resumeWrite?.()).catch(() => undefined);
				await quitElectron(app, profile, { discardScratch: true }).catch(() => undefined);
			}
		} finally {
			clearTimeout(watchdog);
			await rm(profile, { recursive: true, force: true });
		}
	}
}
for (const mode of process.argv.length > 2
	? process.argv.slice(2)
	: [
			"finder",
			"menu",
			"dock",
			"shortcut",
			"early",
			"save",
			"cancel",
			"cancel-menu",
			"cancel-hidden",
			"hud-timer",
			"quit",
		])
	await check(mode);
