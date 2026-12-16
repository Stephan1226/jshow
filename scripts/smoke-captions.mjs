import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect } from "@playwright/test";

await mkdir(".tmp", { recursive: true });
const profile = await mkdtemp(path.join(await realpath(os.tmpdir()), "jshow-captions-"));
const media = path.join(profile, "recordings", "demo 복사본.mp4");
const project = path.join(profile, "Transcript.jshow");
const intro = path.join(profile, "Empty.jshow");
const srt = path.join(profile, "편집할 자막.srt");
const errors = [];
let app;
let page;
try {
	await mkdir(path.dirname(media));
	await copyFile("tests/ui/fixtures/filmstrip.mp4", media);
	await writeFile(
		path.join(profile, "app-settings.json"),
		JSON.stringify({ "jshow.locale": "en", "jshow.checkUpdates": false }),
	);
	for (const file of [project, intro])
		await writeFile(
			file,
			JSON.stringify({ version: 2, videoPath: media, editor: { wallpaper: "#164e52" } }),
		);
	await writeFile(
		srt,
		"\uFEFF1\r\n00:00:00,200 --> 00:00:01,800\r\n안녕하세요 jshow\r\n\r\n2\r\n00:00:02,000 --> 00:00:04,200\r\nHello jshow\r\n",
	);
	app = await electron.launch({
		args: [".", "--user-data-dir=" + profile],
		env: { ...process.env, JSHOW_DEV_OPEN_RECORDING_INPUT: media },
		timeout: 30000,
	});
	page = await app.firstWindow({ timeout: 20000 });
	page.setDefaultTimeout(15000);
	page.on("pageerror", (e) => errors.push(e.message));
	const button = (name) => page.getByRole("button", { name, exact: true });
	const open = async (file, beforeReady) => {
		await app.evaluate(
			({ app }, target) => app.emit("open-file", { preventDefault: () => undefined }, target),
			file,
		);
		if (beforeReady) await beforeReady();
		await expect(page.locator(".editor-header-title")).toContainText(
			path.basename(file, ".jshow"),
			{ timeout: 15000 },
		);
		await expect(page.locator('[data-variant="clip"]').first()).toHaveAttribute(
			"data-end-ms",
			"6000",
			{ timeout: 15000 },
		);
		await expect
			.poll(
				() =>
					page
						.locator("video")
						.evaluateAll((videos) =>
							videos.some((v) => v.readyState >= 2 && v.duration === 6),
						),
				{ timeout: 10000 },
			)
			.toBe(true);
		await expect(page.getByLabel("Loading preview")).toHaveCount(0);
	};
	await expect(page.locator('[data-variant="clip"]').first()).toBeVisible({ timeout: 20000 });
	await open(project);
	const tools = async () => {
		await page.getByRole("radio", { name: "Captions", exact: true }).click();
		await button("Edit & import captions").click();
		const dialog = page.getByRole("dialog", { name: "Edit & import captions" });
		await expect(dialog).toBeVisible();
		return dialog;
	};
	const editor = await tools();
	await editor.locator("input[type=file]").setInputFiles(srt);
	await expect(editor.getByText("2 captions")).toBeVisible();
	await editor.getByRole("textbox", { name: "Find", exact: true }).fill("jshow");
	await editor.getByRole("textbox", { name: "Replace with", exact: true }).fill("just showing");
	await button("Replace all").click();
	await editor.getByRole("textbox", { name: "Shift all (ms)", exact: true }).fill("150");
	await button("Apply").click();
	await expect(page.locator('[data-variant="caption"]')).toHaveCount(2);
	const saveCurrent = () =>
		app.evaluate(({ BrowserWindow }) => {
			const window = BrowserWindow.getAllWindows().find((w) =>
				w.webContents.getURL().includes("windowType=editor"),
			);
			if (!window) throw new Error("Editor window missing");
			window.webContents.send("menu-save-project");
		});
	await saveCurrent();
	const saved = async () => JSON.parse(await readFile(project, "utf8")).editor;
	await expect.poll(async () => (await saved()).autoCaptions?.length, { timeout: 15000 }).toBe(2);
	const data = await saved();
	assert.equal(data.autoCaptionSettings.enabled, true);
	assert.deepEqual(
		data.autoCaptions.map(({ text, startMs, endMs }) => [text, startMs, endMs]),
		[
			["안녕하세요 just showing", 350, 1950],
			["Hello just showing", 2150, 4350],
		],
	);
	// Hold only this scratch document's first atomic rename, so the Finder
	// event is guaranteed to arrive while the first write is still in flight.
	await app.evaluate((_electron, destination) => {
		const fs = process.getBuiltinModule("node:fs/promises");
		const rename = fs.rename;
		globalThis.testRenamePending = false;
		fs.rename = async (from, to) => {
			if (to !== destination) return rename(from, to);
			fs.rename = rename;
			await new Promise((resolve) => {
				globalThis.testRenamePending = true;
				const timeout = setTimeout(resolve, 10000);
				globalThis.releaseTestRename = () => {
					clearTimeout(timeout);
					resolve();
				};
			});
			return rename(from, to);
		};
	}, intro);
	await open(intro);
	await expect(page.locator('[data-variant="caption"]')).toHaveCount(0);
	await saveCurrent();
	await expect.poll(() => app.evaluate(() => globalThis.testRenamePending)).toBe(true);
	await page.evaluate(() => {
		window.electronAPI.onProjectDocumentReady(() => {
			document.documentElement.dataset.testFinder = "received";
		});
	});
	await open(project, async () => {
		await expect(page.locator("html")).toHaveAttribute("data-test-finder", "received");
		await app.evaluate(() => globalThis.releaseTestRename());
	});
	assert(JSON.parse(await readFile(intro, "utf8")).projectId, "First save did not assign an ID");
	await expect(page.locator('[data-variant="caption"]')).toHaveCount(2);
	await tools();
	await expect(editor.locator("textarea").first()).toHaveValue("안녕하세요 just showing");
	await expect(editor.getByText("00:00:02.150")).toBeVisible();
	await button("Cancel").click();
	assert.deepEqual(errors, []);
	console.log(
		"PASS · Imported, replaced, shifted, saved, switched projects and reopened two captions in Electron",
	);
} catch (error) {
	console.error(errors);
	if (page) {
		console.error(
			(
				await page
					.locator("body")
					.innerText({ timeout: 1500 })
					.catch(() => "")
			).slice(0, 700),
		);
		await page
			.screenshot({ path: ".tmp/captions-failure.png", timeout: 3000 })
			.catch(() => undefined);
	}
	throw error;
} finally {
	if (page && !page.isClosed())
		await page
			.evaluate(() => window.electronAPI.setHasUnsavedChanges(false))
			.catch(() => undefined);
	await app?.close();
	await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
