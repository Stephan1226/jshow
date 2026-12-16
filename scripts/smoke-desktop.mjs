import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect } from "@playwright/test";

await mkdir(".tmp", { recursive: true });
const profile = await mkdtemp(path.join(await realpath(os.tmpdir()), "jshow-e2e-"));
const media = path.join(profile, "recordings", "screen 한글 #1 + 01.mp4");
await mkdir(path.dirname(media));
await copyFile("tests/ui/fixtures/preview.mp4", media);
await writeFile(
	path.join(profile, "app-settings.json"),
	JSON.stringify({ "jshow.locale": "en", "jshow.checkUpdates": false }),
);
let app;
try {
	app = await electron.launch({
		args: [".", `--user-data-dir=${profile}`],
		env: { ...process.env, JSHOW_DEV_OPEN_RECORDING_INPUT: media },
		timeout: 30000,
	});
	const page = await app.firstWindow({ timeout: 20000 });
	const failures = [];
	page.on("pageerror", (error) => failures.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") failures.push(message.text().slice(0, 220));
	});
	const runtime = await app.evaluate(({ app }) => ({
		version: app.getVersion(),
		profile: app.getPath("userData"),
	}));
	assert.equal(runtime.profile, profile);
	assert.equal(runtime.version, JSON.parse(await readFile("package.json", "utf8")).version);
	await expect(page.getByRole("navigation", { name: "Editor tools" })).toBeVisible({
		timeout: 20000,
	});
	await expect
		.poll(
			() =>
				page
					.locator("video")
					.evaluateAll((nodes) => nodes.some((node) => node.readyState >= 2)),
			{ timeout: 20000 },
		)
		.toBe(true);
	const exposed = await page.evaluate(() =>
		Object.keys(window.electronAPI).filter((key) =>
			/cloud|authStorage|authCallback|billing|announcements/i.test(key),
		),
	);
	assert.deepEqual(exposed, []);
	await app.evaluate(({ shell }) => {
		globalThis.revealedSource = null;
		shell.showItemInFolder = (source) => {
			globalThis.revealedSource = source;
		};
	});
	const original = page.getByRole("button", { name: "Show original", exact: true });
	const assertRevealed = async () => {
		await app.evaluate(() => {
			globalThis.revealedSource = null;
		});
		await original.click();
		await expect.poll(() => app.evaluate(() => globalThis.revealedSource)).toBe(media);
	};
	await assertRevealed();
	assert.equal(
		await page.evaluate(() => window.electronAPI.getAppSetting("jshow.checkUpdates")),
		false,
	);
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	const launchUpdates = page.getByRole("switch", {
		name: "Check for updates on launch",
		exact: true,
	});
	await expect(launchUpdates).not.toBeChecked();
	await launchUpdates.press("Space");
	await expect(launchUpdates).toBeChecked();
	await expect
		.poll(() => page.evaluate(() => window.electronAPI.getAppSetting("jshow.checkUpdates")))
		.toBe(true);
	await launchUpdates.press("Space");
	await expect(launchUpdates).not.toBeChecked();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog", { name: "Settings", exact: true })).toHaveCount(0);
	await page.getByRole("button", { name: "Export", exact: true }).click();
	await expect(page.getByRole("grid", { name: "Format" })).toBeVisible();
	await page.screenshot({ path: ".tmp/desktop-editor.png", animations: "disabled" });
	await page.keyboard.press("Escape");
	const project = path.join(profile, "Finder-test.jshow");
	await writeFile(
		project,
		JSON.stringify({ version: 2, videoPath: media, editor: { wallpaper: "#145a62" } }),
	);
	await app.evaluate(({ app }, filePath) => {
		app.emit("open-file", { preventDefault() {} }, filePath);
	}, project);
	await expect(page.locator(".editor-header-title")).toContainText("Finder-test", {
		timeout: 10000,
	});
	await expect
		.poll(() =>
			page
				.locator("video")
				.evaluateAll((nodes) => nodes.some((node) => node.readyState >= 2)),
		)
		.toBe(true);
	await assertRevealed();
	assert.deepEqual(failures, []);
	console.log(
		"PASS · Electron " +
			runtime.version +
			" revealed the original video before and after opening a Finder document and verified local export controls",
	);
} catch (error) {
	for (const page of app?.windows() ?? []) {
		console.error(
			(
				await page
					.locator("body")
					.innerText({ timeout: 2000 })
					.catch(() => "")
			).slice(0, 600),
		);
		await page.screenshot({ path: ".tmp/desktop-failure.png", timeout: 4000 }).catch(() => {});
	}
	throw error;
} finally {
	await app?.close();
	await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
