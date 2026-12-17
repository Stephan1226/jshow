import "./fixtures/desktop-only.mjs";
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import { fixtureEnvironment } from "./fixtures/environment.mjs";
import { checkFixtureProfile, quitElectron } from "./fixtures/quit-electron.mjs";

// Online integration test. Only request a fixed sample font, never a project URL.
const profile = await mkdtemp(path.join(await realpath(os.tmpdir()), "jshow-fonts-"));
const media = path.join(profile, "recordings", "demo.mp4");
const settings = path.join(profile, "app-settings.json");
const url = "https://fonts.googleapis.com/css2?family=Fjalla+One&display=swap";
const family = "Fjalla One";
const key = "jshow.customFonts.v1";
const errors = [];
let app;

async function editor() {
	app = await electron.launch({
		args: [".", "--user-data-dir=" + profile],
		env: { ...fixtureEnvironment(profile), JSHOW_DEV_OPEN_RECORDING_INPUT: media },
		timeout: 25000,
	});
	await checkFixtureProfile(app, profile);
	const page = await app.firstWindow({ timeout: 20000 });
	page.setDefaultTimeout(10000);
	page.on("pageerror", (e) => errors.push(e.message));
	await expect(page.locator('[data-variant="clip"]').first()).toBeVisible({ timeout: 20000 });
	await page.getByRole("button", { name: "Add", exact: true }).click();
	await page.getByRole("menuitem", { name: "Annotation", exact: true }).click();
	await expect(page.locator("[data-annotation-text]")).toHaveText("Enter text...");
	return page;
}

async function checkFont(page) {
	const preview = page.locator("[data-annotation-text]");
	await expect(preview).toHaveText("Enter text...");
	await expect(preview).toHaveCSS("font-family", /Fjalla One/);
	await expect
		.poll(
			() =>
				preview.evaluate((node) => {
					const requested = getComputedStyle(node).fontFamily;
					return Array.from(document.fonts).some(
						(face) =>
							face.status === "loaded" &&
							requested.includes(face.family.replaceAll('"', "")),
					);
				}),
			{ timeout: 15000 },
		)
		.toBe(true);
}

async function readSettings() {
	return JSON.parse(await readFile(settings, "utf8"))[key];
}

try {
	await mkdir(path.dirname(media));
	await copyFile("tests/ui/fixtures/filmstrip.mp4", media);
	await writeFile(
		settings,
		JSON.stringify({ "jshow.locale": "en", "jshow.checkUpdates": false }),
	);
	const page = await editor();
	const button = (name) => page.getByRole("button", { name, exact: true });
	await button("Add Google Font").click();
	const dialog = page.getByRole("dialog", { name: "Add Google Font" });
	await dialog.locator("#import-url").fill(url);
	await expect(dialog.locator("#font-name")).toHaveValue(family);
	const add = button("Add Font");
	for (const mode of ["disconnected", "empty"]) {
		await page.route(
			url,
			(route) =>
				mode === "disconnected"
					? route.abort("internetdisconnected")
					: route.fulfill({
							contentType: "text/css",
							headers: { "Access-Control-Allow-Origin": "*" },
							body: "/* no font */",
						}),
			{ times: 1 },
		);
		await Promise.all([page.waitForRequest(url), add.click()]);
		await expect(add).toBeEnabled();
		await expect(dialog).toBeVisible();
		await expect(dialog.locator("#import-url")).toHaveValue(url);
		assert.equal(await readSettings(), undefined);
		await expect(page.locator('link[href*="fonts.googleapis.com"]')).toHaveCount(0);
	}
	const css = page.waitForResponse(url);
	const file = page.waitForResponse(
		(response) =>
			new URL(response.url()).hostname === "fonts.gstatic.com" &&
			response.request().resourceType() === "font",
	);
	await Promise.all([css, file, add.click()]).then(([css, file]) => {
		assert(css.ok() && file.ok());
	});
	await expect(dialog).toBeHidden({ timeout: 15000 });
	await checkFont(page);
	const fonts = await readSettings();
	assert.equal(fonts.length, 1);
	assert.equal(fonts[0].importUrl, url);
	assert.equal(fonts[0].fontFamily, family);
	// Ensure replay cannot use the first renderer's localStorage.
	await page.evaluate(() => localStorage.clear());
	await quitElectron(app, profile, { discardScratch: true });
	app = undefined;
	const reopened = await editor();
	await reopened.getByRole("button", { name: /Font Style/ }).click();
	assert.deepEqual(await readSettings(), fonts);
	await reopened.getByRole("option", { name: family, exact: true }).click();
	await checkFont(reopened);
	assert.deepEqual(await readSettings(), fonts);
	assert.deepEqual(errors, []);
	console.log(
		"Google Fonts passed: offline and empty CSS rejected, stylesheet and font decoded, saved and reselected after restart.",
	);
} finally {
	await quitElectron(app, profile, { discardScratch: true });
	await rm(profile, { recursive: true, force: true, maxRetries: 4 });
}
