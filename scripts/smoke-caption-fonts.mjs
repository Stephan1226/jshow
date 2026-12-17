import "./fixtures/desktop-only.mjs";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import { fixtureEnvironment } from "./fixtures/environment.mjs";
import { checkFixtureProfile, quitElectron } from "./fixtures/quit-electron.mjs";
import { convert, renderFixture, size } from "./metal-export-fixture.mjs";

if (process.platform !== "darwin" || process.arch !== "arm64") {
	console.log("SKIP · Apple Silicon required");
	process.exit(0);
}

// The release executable has the Node inspector disabled. Drive its
// normal export path with local cases and no web font dependency.
const packaged = process.argv.includes("--packaged");
if (packaged) {
	assert(
		path.isAbsolute(process.env.JSHOW_TEST_APP ?? ""),
		"An absolute JSHOW_TEST_APP is required",
	);
}

const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), "jshow-caption-fonts-"));
const source = path.join(dir, "recordings", "letters.mp4");
const project = path.join(dir, "Typeface.jshow");
const url = "https://fonts.googleapis.com/css2?family=Fjalla+One&display=swap";
const errors = [];
const readProject = async () => JSON.parse(await readFile(project, "utf8"));
// Mix wide and narrow letters so a fallback cannot match by chance.
const label = "WWMiiiiiiiiiiiiii";
const frames = 60;
const captionFrames = 48; // [0, 1600 ms) at 30 fps
let app;

async function openEditor() {
	app = await electron.launch({
		args: [".", "--user-data-dir=" + dir],
		env: { ...fixtureEnvironment(dir), JSHOW_DEV_OPEN_RECORDING_INPUT: source },
		timeout: 25000,
	});
	await checkFixtureProfile(app, dir);
	const page = await app.firstWindow({ timeout: 20000 });
	page.on("pageerror", (err) => errors.push(err.stack ?? err.message));
	// Include failures from startup, before the first editor window was returned.
	for (const error of await page.pageErrors()) errors.push(error.stack ?? error.message);
	page.setDefaultTimeout(15000);
	await expect(page.locator('[data-variant="clip"]').first()).toBeVisible({ timeout: 20000 });
	await app.evaluate(
		({ app }, target) => app.emit("open-file", { preventDefault: () => undefined }, target),
		project,
	);
	await expect(page.locator(".editor-header-title")).toContainText("Typeface");
	await expect(page.locator('[data-variant="caption"]')).toHaveCount(1);
	const preview = page.getByRole("button", { name: "Edit current caption", exact: true });
	await expect(preview).toHaveText(label, { timeout: 15000 });
	return { page, preview };
}

async function closeEditor() {
	await quitElectron(app, dir, { discardScratch: true });
	app = undefined;
}

async function selectAndSave() {
	const { page, preview } = await openEditor();
	await page.getByRole("radio", { name: "Captions", exact: true }).click();
	const advanced = page.getByRole("switch", { name: "Advanced settings" });
	if (!(await advanced.isChecked())) await advanced.press("Space");
	const picker = page.locator('[aria-haspopup="listbox"][aria-label="Font"]');
	const select = async (name) => {
		await picker.click();
		await page.getByRole("option", { name, exact: true }).click();
	};
	await select("Courier New");
	await expect(preview).toHaveCSS("font-family", /Courier New/);
	await page.getByRole("button", { name: "TikTok", exact: true }).click();
	await expect(preview).toHaveCSS("font-family", /Courier New/);
	await select("Default");
	await expect(preview).toHaveCSS("font-family", /TikTok Sans/);
	await page.getByRole("button", { name: "Minimal", exact: true }).click();
	await page.getByRole("button", { name: "Add Google Font", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Add Google Font" });
	await dialog.locator("#import-url").fill(url);
	await dialog.getByRole("button", { name: "Add Font", exact: true }).click();
	await expect(dialog).toBeHidden({ timeout: 15000 });
	await expect(preview).toHaveCSS("font-family", /Fjalla One/);
	await app.evaluate(({ BrowserWindow }) => {
		const editor = BrowserWindow.getAllWindows().find((w) =>
			w.webContents.getURL().includes("windowType=editor"),
		);
		editor.webContents.send("menu-save-project");
	});
	await expect
		.poll(async () => (await readProject()).editor.autoCaptionSettings.fontOverride, {
			timeout: 15000,
		})
		.toBe("google:Fjalla One");
	assert(!JSON.stringify(await readProject()).includes("fonts.googleapis.com"));
	await closeEditor();
	const restarted = await openEditor();
	await expect(restarted.preview).toHaveCSS("font-family", /Fjalla One/);
	await expect
		.poll(() =>
			restarted.page.evaluate(() =>
				Array.from(document.fonts).some(
					(face) =>
						face.family.replaceAll('"', "") === "Fjalla One" &&
						face.status === "loaded",
				),
			),
		)
		.toBe(true);
	await restarted.page.keyboard.press("Meta+z");
	await expect(restarted.preview).toHaveCSS("font-family", /SF Pro Text/);
	await expect(restarted.preview).not.toHaveCSS("font-family", /Fjalla One/);
	await restarted.page.keyboard.press("Meta+Shift+z");
	await expect(restarted.preview).toHaveCSS("font-family", /Fjalla One/);
	await closeEditor();
	assert.deepEqual(errors, []);
	console.log("PASS · Local font override, preset reset, Google Font, save and restart");
}

async function measure(mode, variant) {
	const bytes = await renderFixture({ dir, project, source, frames }, mode, variant);
	const widths = [];
	for (let index = 0; index < frames; index++) {
		const pixels = bytes.subarray(index * size, (index + 1) * size);
		let min = 640,
			max = -1;
		for (let i = 0; i < size; i++) {
			if (pixels[i] < 180) continue;
			min = Math.min(min, i % 640);
			max = Math.max(max, i % 640);
		}
		widths.push(max >= min ? max - min + 1 : 0);
	}
	console.log(
		variant,
		mode,
		"width at 640px",
		widths[24],
		"last visible frame",
		widths.findLastIndex((width) => width > 0),
	);
	assert(widths[24] > 15);
	for (const [index, width] of widths.entries()) {
		const message = variant + " " + mode + " frame " + index + " width " + width;
		if (index < captionFrames) assert(Math.abs(width - widths[24]) <= 2, message);
		else assert.equal(width, 0, message);
	}
	return { width: widths[0], mask: bytes.slice(24 * size, 25 * size) };
}

// Compare the shapes of the letters, excluding the black background.
function difference(a, b) {
	let union = 0,
		changed = 0;
	for (let i = 0; i < size; i++) {
		const left = a[i] >= 180,
			right = b[i] >= 180;
		if (left || right) union++;
		if (left !== right) changed++;
	}
	return changed / union;
}

try {
	await mkdir(path.dirname(source));
	await writeFile(
		path.join(dir, "app-settings.json"),
		JSON.stringify({ "jshow.locale": "en", "jshow.checkUpdates": false }),
	);
	convert(
		"-f",
		"lavfi",
		"-i",
		"color=black:s=1280x720:r=30:d=2",
		"-c:v",
		"libx264",
		"-crf",
		"12",
		"-preset",
		"ultrafast",
		"-bsf:v",
		"h264_metadata=colour_primaries=1:transfer_characteristics=13:matrix_coefficients=1",
		source,
	);
	await writeFile(
		project,
		JSON.stringify({
			version: 2,
			videoPath: source,
			editor: {
				wallpaper: "#000000",
				padding: 0,
				shadowIntensity: 0,
				showCursor: false,
				clipRegions: [{ id: "clip", startMs: 0, endMs: 2000, sourceStartMs: 0, speed: 1 }],
				autoCaptions: [
					{ id: "letters", text: label, startMs: 0, endMs: 1600, exactTiming: true },
				],
				autoCaptionSettings: {
					style: "minimal",
					enabled: true,
					fontSize: 60,
					maxWidth: 92,
					animationStyle: "none",
				},
			},
		}),
	);
	// The separate desktop test also exercises the picker, Google Fonts,
	// undo and reopening the project with a fresh Electron process.
	if (!packaged) await selectAndSave();
	const exportsByMode = { metal: {}, stream: {} };
	const data = await readProject();
	// Selecting Minimal in the UI can restore its fade. Use the same
	// non-animated glyphs through the exact cue boundary on both paths.
	data.editor.autoCaptionSettings.animationStyle = "none";
	for (const [variant, choice] of [
		...(packaged ? [] : [["google", "google:Fjalla One"]]),
		["mono", "Courier New"],
		["bundled", "TikTok Sans"],
		["default", undefined],
		["unregistered", "google:Not In This Profile"],
	]) {
		data.editor.autoCaptionSettings.fontOverride = choice;
		await writeFile(project, JSON.stringify(data));
		const metal = await measure("metal", variant);
		const stream = await measure("stream", variant);
		assert(Math.abs(stream.width - metal.width) <= 2);
		const mismatch = difference(metal.mask, stream.mask);
		console.log(variant, "exporter mask difference", mismatch);
		assert(mismatch < 0.15);
		exportsByMode.metal[variant] = metal;
		exportsByMode.stream[variant] = stream;
	}
	// A close cross-renderer match alone could hide one path falling
	// back to the default face. Check every selected face in each path.
	for (const [mode, results] of Object.entries(exportsByMode)) {
		const { google, mono, bundled, default: preset, unregistered } = results;
		if (!packaged) {
			assert(difference(google.mask, preset.mask) > 0.25, mode + " missing Google font");
			assert(mono.width > google.width * 1.6);
			assert(Math.abs(google.width - preset.width) > 5);
		}
		assert(difference(bundled.mask, preset.mask) > 0.1, mode + " missing bundled font");
		assert(difference(mono.mask, preset.mask) > 0.25, mode + " missing Courier New");
		assert(mono.width > preset.width * 1.3);
		assert(difference(unregistered.mask, preset.mask) < 0.1, mode + " unexpected fallback");
		assert(Math.abs(unregistered.width - preset.width) <= 2);
	}
	console.log(
		"PASS · The selected face changes decoded caption pixels in both exporters and unregistered families fall back",
	);
} finally {
	await closeEditor();
	await rm(dir, { recursive: true, force: true, maxRetries: 4 });
}
