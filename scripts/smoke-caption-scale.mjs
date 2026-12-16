import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import ffmpeg from "ffmpeg-static";

const profile = await mkdtemp(path.join(await realpath(os.tmpdir()), "jshow-caption-scale-"));
const media = path.join(profile, "recordings", "long.mp4");
const source = path.join(profile, "long.srt");
const timestamp = (n) => new Date(n * 1000).toISOString().slice(11, 19);
const count = 12000;
let app;
try {
	await mkdir(path.dirname(media));
	await writeFile(
		path.join(profile, "app-settings.json"),
		JSON.stringify({ "jshow.locale": "en", "jshow.checkUpdates": false }),
	);
	execFileSync(ffmpeg, [
		"-v",
		"error",
		"-f",
		"lavfi",
		"-i",
		"color=size=160x90:rate=1:duration=12001:color=teal",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		"-preset",
		"ultrafast",
		"-g",
		"30",
		media,
	]);
	await writeFile(
		source,
		Array.from(
			{ length: count },
			(_, i) =>
				i +
				1 +
				"\n" +
				timestamp(i) +
				",000 --> " +
				timestamp(i) +
				",900\nSubtitle " +
				(i + 1),
		).join("\n\n"),
	);
	app = await electron.launch({
		args: [".", "--user-data-dir=" + profile],
		env: { ...process.env, JSHOW_DEV_OPEN_RECORDING_INPUT: media },
		timeout: 30000,
	});
	const page = await app.firstWindow({ timeout: 20000 });
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	page.setDefaultTimeout(20000);
	await expect(page.locator('[data-variant="clip"]').first()).toHaveAttribute(
		"data-end-ms",
		"12001000",
		{ timeout: 25000 },
	);
	await page.getByRole("radio", { name: "Captions", exact: true }).click();
	await page.getByRole("button", { name: "Edit & import captions", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Edit & import captions" });
	await dialog.locator("input[type=file]").setInputFiles(source);
	const apply = dialog.getByRole("button", { name: "Apply", exact: true });
	await expect(apply).toBeEnabled({ timeout: 10000 });
	const start = performance.now();
	await apply.click();
	const overview = page.locator("[data-caption-overview]");
	await expect(overview.first()).toBeVisible({ timeout: 20000 });
	const groups = await overview.evaluateAll((nodes) =>
		nodes.map((n) => Number(n.dataset.captionOverview)),
	);
	assert.equal(
		groups.reduce((a, b) => a + b, 0),
		count,
	);
	assert(groups.length < 250);
	const ms = Math.round(performance.now() - start);
	await overview.nth(Math.floor(groups.length / 2)).click();
	await expect(page.locator('[data-variant="caption"][data-selected="true"]')).toHaveCount(1, {
		timeout: 10000,
	});
	assert.deepEqual(errors, []);
	console.log(
		"PASS · 12,000 captions, " +
			groups.length +
			" visible groups, " +
			ms +
			" ms from Apply to interactive timeline",
	);
} finally {
	// This isolated profile intentionally has a large unsaved scratch timeline.
	// Do not leave a native save/discard prompt behind on the host desktop.
	await app
		?.evaluate(({ app, BrowserWindow }, expected) => {
			if (app.getPath("userData") !== expected) throw new Error("Unexpected test profile");
			for (const win of BrowserWindow.getAllWindows()) win.destroy();
		}, profile)
		.catch(() => undefined);
	await app?.close();
	await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
