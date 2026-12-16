import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect } from "@playwright/test";

await mkdir(".tmp", { recursive: true });
const profile = await mkdtemp(path.join(await realpath(os.tmpdir()), "jshow-e2e-"));
const media = path.join(profile, "recordings", "screen 한글 01.mp4");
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
	await page.getByRole("button", { name: "Export", exact: true }).click();
	await expect(page.getByRole("grid", { name: "Format" })).toBeVisible();
	await page.screenshot({ path: ".tmp/desktop-editor.png", animations: "disabled" });
	assert.deepEqual(failures, []);
	console.log(
		"PASS · Electron " +
			runtime.version +
			" loaded local media with no account or sharing bridge and opened the export menu",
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
