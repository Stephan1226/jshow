import "./fixtures/desktop-only.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import { fixtureFfmpeg as ffmpeg, fixtureEnvironment } from "./fixtures/environment.mjs";
import { checkFixtureProfile, quitElectron } from "./fixtures/quit-electron.mjs";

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
		env: { ...fixtureEnvironment(profile), JSHOW_DEV_OPEN_RECORDING_INPUT: media },
		timeout: 30000,
	});
	await checkFixtureProfile(app, profile);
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
	await page.getByRole("radio", { name: "Captions", exact: true }).click();
	await page.getByRole("button", { name: /Speech model/ }).click();
	await page.getByRole("option", { name: "Whisper Base", exact: true }).click();
	const language = page.getByRole("button", { name: /Spoken language/ });
	await language.click();
	await page.getByRole("option", { name: "Korean", exact: true }).click();
	await expect(language).toContainText("Korean");
	// This fixture has video only. No first-use download should be dispatched.
	await app.evaluate(({ ipcMain }) => {
		globalThis.captionDownloads = 0;
		ipcMain.removeHandler("download-caption-model");
		ipcMain.handle("download-caption-model", () => {
			globalThis.captionDownloads++;
			return { success: false, error: "Download intercepted in caption QA" };
		});
	});
	const audioStatus = () =>
		page.evaluate((file) => window.electronAPI.getCaptionAudioStatus(file), media);
	assert.equal(await audioStatus(), "missing");
	const generate = button("Download 148 MB & generate captions");
	await generate.click();
	await expect(page.getByText(/No audio track found.*SRT or VTT/)).toBeVisible();
	await expect(generate).toBeEnabled();
	assert.equal(await app.evaluate(() => globalThis.captionDownloads), 0);
	const mic = media.replace(/\.mp4$/, ".mic.m4a");
	execFileSync(ffmpeg, [
		"-v",
		"error",
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=410:duration=1",
		"-c:a",
		"aac",
		mic,
	]);
	assert.equal(await audioStatus(), "unknown");
	const system = media.replace(/\.mp4$/, ".system.m4a");
	await copyFile(mic, system);
	await rm(mic);
	assert.equal(await audioStatus(), "unknown");
	await rm(system);
	const webcam = path.join(path.dirname(media), "webcam video.mp4");
	const manifest = media.replace(/\.mp4$/, ".jshow-session.json");
	await writeFile(
		manifest,
		JSON.stringify({
			version: 2,
			videoFileName: path.basename(media),
			webcamFileName: path.basename(webcam),
		}),
	);
	await copyFile(media, webcam);
	assert.equal(await audioStatus(), "missing");
	await rm(webcam);
	execFileSync(ffmpeg, [
		"-v",
		"error",
		"-i",
		media,
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=450:duration=1",
		"-c:v",
		"copy",
		"-c:a",
		"aac",
		webcam,
	]);
	assert.equal(await audioStatus(), "track");
	await rm(webcam);
	await rm(manifest);
	assert.equal(await audioStatus(), "missing");
	console.log(
		"PASS · no model request for video alone, microphone/system sidecars preserved, silent and audible linked webcams distinguished",
	);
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
	assert.equal(data.autoCaptionSettings.language, "ko");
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
	await expect(language).toContainText("Korean");
	// Redirect only the save destination. The renderer, encoders, serializer,
	// IPC and file writes all run in the production build.
	const saveTo = async (fileName) => {
		const target = path.join(profile, fileName);
		await app.evaluate(({ dialog }, target) => {
			dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
		}, target);
		return target;
	};
	const checkFile = async (file, expected) => {
		await expect
			.poll(() => readFile(file, "utf8").catch(() => ""), { timeout: 10000 })
			.toContain(expected);
		const body = await readFile(file, "utf8");
		assert(body.includes("Hello just showing"));
		assert(body.includes("안녕하세요 just showing"));
	};
	const showExport = async () => {
		if (!(await button("Export Video").isVisible())) await button("Export").click();
		await expect(button("Export Video")).toBeVisible();
	};
	const exportClip = async (name, retry = false, gif = false) => {
		const file = await saveTo(name + (gif ? ".gif" : ".mp4"));
		if (retry) {
			await app.evaluate((_electron, video) => {
				const fs = process.getBuiltinModule("node:fs/promises");
				const open = fs.open;
				fs.open = async (file, ...args) => {
					if (file === video.replace(/\.mp4$/, ".vtt")) {
						fs.open = open;
						throw Object.assign(new Error("Out of space in scratch profile"), {
							code: "ENOSPC",
						});
					}
					return open(file, ...args);
				};
			}, file);
		}
		await button(gif ? "Export GIF" : "Export Video").click();
		const activity = page.getByRole("region", { name: "Export", exact: true });
		if (retry) {
			const again = activity.getByRole("button", { name: "Save Again", exact: true });
			await expect(again).toBeVisible({ timeout: 90000 });
			for (const ext of ["mp4", "srt", "vtt"]) {
				await assert.rejects(readFile(path.join(profile, name + "." + ext)), {
					code: "ENOENT",
				});
			}
			await again.click();
		}
		await expect(activity.getByText("Export complete", { exact: true })).toBeVisible({
			timeout: 90000,
		});
		await activity.hover();
		await activity.getByRole("button", { name: "Close", exact: true }).click();
		await expect(activity).toHaveCount(0);
		return file;
	};
	await showExport();
	const warning = page.locator("[data-caption-burn-warning]");
	await expect(warning).toBeInViewport({ ratio: 1 });
	await expect(button("Export Video")).toBeInViewport({ ratio: 1 });
	await button("Export Video").hover();
	await page.screenshot({ path: ".tmp/captions-export.png", animations: "disabled" });
	for (const format of ["srt", "vtt"]) {
		await showExport();
		const file = await saveTo("subtitles." + format);
		await button(format.toUpperCase()).click();
		await checkFile(
			file,
			format === "srt" ? "00:00:00,350 --> 00:00:01,950" : "00:00:00.350 --> 00:00:01.950",
		);
	}
	await showExport();
	const burn = page.getByRole("switch", { name: "Burn captions into video", exact: true });
	const burned = await exportClip("burned");
	await showExport();
	await burn.press("Space");
	await expect(burn).not.toBeChecked();
	await expect(warning).toHaveCount(0);
	await expect(
		page.getByRole("switch", { name: "Export captions file", exact: true }),
	).toBeChecked();
	const clean = await exportClip("clean", true);
	await checkFile(path.join(profile, "clean.srt"), "00:00:02,150 --> 00:00:04,350");
	await checkFile(path.join(profile, "clean.vtt"), "00:00:02.150 --> 00:00:04.350");
	// Compare decoded pixels both inside and after a cue. Lossy H.264 may
	// change a few pixels, but the caption area should differ only in the cue.
	const frame = (file, time) =>
		execFileSync(
			ffmpeg,
			[
				"-v",
				"error",
				"-ss",
				String(time),
				"-i",
				file,
				"-frames:v",
				"1",
				"-vf",
				"scale=640:360",
				"-pix_fmt",
				"rgb24",
				"-f",
				"rawvideo",
				"-",
			],
			{ maxBuffer: 1024 * 1024 },
		);
	await showExport();
	await burn.press("Space");
	await expect(burn).toBeChecked();
	const switchFormat = async (name) => page.getByRole("row", { name, exact: true }).click();
	await switchFormat("GIF");
	await expect(warning).toBeInViewport({ ratio: 1 });
	const gif = await exportClip("burned", false, true);
	assert.equal((await readFile(gif)).subarray(0, 3).toString(), "GIF");
	await button("Export").click();
	await switchFormat("MP4");
	await page.keyboard.press("Escape");
	await expect(button("Export Video")).toHaveCount(0);
	await page.getByRole("radio", { name: "Captions", exact: true }).click();
	const visibility = page.getByRole("switch", { name: "Show", exact: true });
	await visibility.press("Space");
	await expect(visibility).not.toBeChecked();
	await showExport();
	await expect(warning).toHaveCount(0);
	const hidden = await exportClip("hidden");
	await showExport();
	await switchFormat("GIF");
	await expect(warning).toHaveCount(0);
	const hiddenGif = await exportClip("hidden", false, true);
	const changedPixels = (time, compared = burned, reference = clean) => {
		const a = frame(compared, time),
			b = frame(reference, time);
		assert.equal(a.length, 640 * 360 * 3);
		assert.equal(a.length, b.length);
		let changed = 0;
		for (let i = 0; i < a.length; i += 3)
			if (
				Math.abs(a[i] - b[i]) +
					Math.abs(a[i + 1] - b[i + 1]) +
					Math.abs(a[i + 2] - b[i + 2]) >
				160
			)
				changed++;
		return changed;
	};
	const active = changedPixels(1.5),
		inactive = changedPixels(5.2);
	const hiddenDiff = changedPixels(1.5, hidden);
	const gifActive = changedPixels(1.5, gif, hiddenGif),
		gifInactive = changedPixels(5.2, gif, hiddenGif);
	console.log("Changed pixels at 640×360", {
		active,
		inactive,
		hiddenDiff,
		gifActive,
		gifInactive,
	});
	assert(
		gifActive > 200 && gifActive > gifInactive * 3,
		"GIF captions must only appear in the active interval",
	);
	assert(hiddenDiff < active / 5, "Hidden captions must not be rendered");
	assert(
		active > 200 && active > inactive * 3,
		"Burned and clean MP4s must differ during the cue",
	);
	console.log(
		"PASS · SRT/VTT, burned and hidden GIF, burned, hidden and clean MP4, failed sidecar rollback, Save Again and decoded pixels",
	);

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
	await quitElectron(app, profile, { discardScratch: true });
	await rm(profile, { recursive: true, force: true, maxRetries: 4 });
}
