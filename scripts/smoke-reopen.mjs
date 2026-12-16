// Delay an in-flight diagnostic write in a disposable profile so the
// follow-up launch is delivered after will-quit but before its drain ends.
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect } from "@playwright/test";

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
				autoCaptions: [{ id: "saved", text: "Welcome back", startMs: 200, endMs: 2200 }],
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
	await expect(editor.locator('[data-variant="clip"]').first()).toBeVisible({ timeout: 20000 });
	await expectOwner();
	await app.evaluate(({ app }, root) => {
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
	await app.evaluate(({ app, BrowserWindow }, project) => {
		app.once("will-quit", (event) => {
			globalThis.deferred = event.defaultPrevented;
			// Simulate both a Finder open request and the corresponding
			// icon activation while there are no live windows.
			app.emit("open-file", { preventDefault: () => undefined }, project);
			app.emit("activate", {}, false);
			globalThis.openedEarly = BrowserWindow.getAllWindows().length;
		});
		setImmediate(() => app.quit());
	}, destination);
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
	await app.evaluate(() => globalThis.resumeWrite());
	await expect
		.poll(() => app.windows().filter((w) => !w.isClosed()).length, { timeout: 15000 })
		.toBe(1);
	const reopened = app.windows().find((w) => !w.isClosed());
	await expect(reopened.locator('[data-variant="caption"]')).toHaveCount(1, { timeout: 20000 });
	await expect(reopened.locator(".editor-header-title")).toContainText("Reopened");
	await reopened.getByRole("radio", { name: "Captions", exact: true }).click();
	await reopened.getByRole("button", { name: "Edit & import captions", exact: true }).click();
	const dialog = reopened.getByRole("dialog", { name: "Edit & import captions" });
	await expect(dialog.locator("textarea").first()).toHaveValue("Welcome back");
	await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
	await expectOwner();
	await app.close();
	app = undefined;
	await assert.rejects(readFile(owner), { code: "ENOENT" });
	console.log(
		"PASS · Deferred Finder and desktop activation reopened a single editor, retained the session and quit cleanly",
	);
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
