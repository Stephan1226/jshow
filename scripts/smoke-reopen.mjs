// Delay an in-flight diagnostic write in a disposable profile so the
// follow-up launch is delivered after will-quit but before its drain ends.
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect } from "@playwright/test";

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
		await app.evaluate(
			({ app, BrowserWindow, Menu, session, ipcMain, dialog }, { project, mode }) => {
				if (mode === "save" || mode === "cancel") {
					const editor = BrowserWindow.getAllWindows().find((w) =>
						w.webContents.getURL().includes("windowType=editor"),
					);
					const contents = editor.webContents;
					const send = contents.send.bind(contents);
					contents.send = (channel, ...args) => {
						if (channel === "request-save-before-close") {
							globalThis.saves = (globalThis.saves || 0) + 1;
							if (mode === "cancel") {
								setImmediate(() =>
									ipcMain.emit(
										"save-before-close-done",
										{ sender: contents },
										false,
										args[0],
									),
								);
								return;
							}
						}
						send(channel, ...args);
					};
					if (mode === "cancel") {
						dialog.showMessageBox = async () => {
							globalThis.canceled = true;
							return { response: 1 };
						};
					}
					app.once("before-quit", () => {
						ipcMain.emit("set-has-unsaved-changes", { sender: contents }, true);
						if (mode === "save")
							app.emit("open-file", { preventDefault: () => undefined }, project);
						else app.emit("activate", {}, false);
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
					if (mode === "dock") app.emit("activate", {}, false);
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
				setImmediate(() => app.quit());
			},
			{ project: destination, mode },
		);
		if (mode === "cancel") {
			await expect.poll(() => app.evaluate(() => globalThis.canceled)).toBe(true);
			await expectOwner();
			assert.equal(await app.evaluate(() => globalThis.saves), 1);
			await expect(editor.locator('[data-variant="clip"]').first()).toBeVisible();
			await app.evaluate(({ ipcMain }) => {
				ipcMain.emit("set-has-unsaved-changes", {}, false);
				globalThis.resumeWrite();
			});
			await app.close();
			app = undefined;
			await assert.rejects(readFile(owner), { code: "ENOENT" });
			console.log(
				"PASS · Canceled quit after failed save, kept the original editor and released ownership on real exit",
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
		await expect
			.poll(() => app.windows().filter((w) => !w.isClosed()).length, { timeout: 15000 })
			.toBe(1);
		const reopened = app.windows().find((w) => !w.isClosed());
		if (mode === "dock" || mode === "shortcut") {
			await expect(reopened).toHaveURL(/windowType=hud-overlay/);
			await expect
				.poll(() =>
					app.evaluate(({ BrowserWindow }) =>
						BrowserWindow.getAllWindows().some((w) => w.isVisible()),
					),
				)
				.toBe(true);
		} else if (mode === "menu") {
			await expect(reopened.getByRole("dialog", { name: "Projects dashboard" })).toBeVisible({
				timeout: 10000,
			});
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
		await app.close();
		app = undefined;
		await assert.rejects(readFile(owner), { code: "ENOENT" });
		console.log("PASS · Delayed shutdown and reactivation", mode);
	} finally {
		try {
			if (app) {
				await app.evaluate(() => globalThis.resumeWrite?.()).catch(() => undefined);
				await app.close().catch(() => undefined);
			}
		} finally {
			clearTimeout(watchdog);
			await rm(profile, { recursive: true, force: true });
		}
	}
}
for (const mode of process.argv.length > 2
	? process.argv.slice(2)
	: ["finder", "menu", "dock", "shortcut", "early", "save", "cancel", "quit"])
	await check(mode);
