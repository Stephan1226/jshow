// Cancel a live render, then use an edited project and an unsupported source.
// The only replaced native UI is the filename picker in this temporary profile.
import "./fixtures/desktop-only.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import { fixtureFfmpeg as ffmpeg, fixtureEnvironment } from "./fixtures/environment.mjs";
import { checkFixtureProfile, quitElectron } from "./fixtures/quit-electron.mjs";

if (process.platform !== "darwin" || process.arch !== "arm64") {
	console.log("SKIP · Rust/Metal integration requires Apple Silicon");
	process.exit(0);
}
const profile = await mkdtemp(path.join(await realpath(os.tmpdir()), "jshow-rust-smoke-"));
const recording = path.join(profile, "recordings", "색상 테스트.mp4");
const scratch = path.join(profile, "export-scratch");
const mk = (...args) =>
	execFileSync(ffmpeg, ["-v", "error", ...args], { timeout: 60000, maxBuffer: 32 * 1024 * 1024 });
const errors = [];
let app, page;
try {
	await mkdir(path.dirname(recording));
	await mkdir(scratch);
	await writeFile(
		path.join(profile, "app-settings.json"),
		JSON.stringify({ "jshow.locale": "en", "jshow.checkUpdates": false }),
	);
	mk(
		"-f",
		"lavfi",
		"-i",
		"color=red:s=1280x720:r=30:d=2[a];color=lime:s=1280x720:r=30:d=2[b];color=blue:s=1280x720:r=30:d=2[c];color=black:s=1280x720:r=30:d=18[d];[a][b][c][d]concat=n=4:v=1:a=0",
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=500:sample_rate=48000:duration=24",
		"-af",
		"volume='between(t,0.1,1.9)':eval=frame",
		"-pix_fmt",
		"yuv420p",
		"-c:v",
		"libx264",
		"-preset",
		"ultrafast",
		"-crf",
		"16",
		"-bsf:v",
		"h264_metadata=colour_primaries=1:transfer_characteristics=13:matrix_coefficients=1",
		"-c:a",
		"aac",
		recording,
	);
	const p3 = path.join(path.dirname(recording), "p3.mp4");
	mk(
		"-i",
		recording,
		"-t",
		"2",
		"-c",
		"copy",
		"-bsf:v",
		"h264_metadata=colour_primaries=12:transfer_characteristics=1:matrix_coefficients=1",
		p3,
	);
	const zoomSource = path.join(path.dirname(recording), "focus.mp4");
	mk(
		"-f",
		"lavfi",
		"-i",
		"color=red:s=640x360:r=30:d=8,drawbox=x=320:y=0:w=320:h=360:color=blue:t=fill",
		"-c:v",
		"libx264",
		"-preset",
		"ultrafast",
		"-crf",
		"16",
		"-bsf:v",
		"h264_metadata=colour_primaries=1:transfer_characteristics=13:matrix_coefficients=1",
		zoomSource,
	);
	const samples = Array.from({ length: 81 }, (_, i) => ({
		timeMs: i * 100,
		cx: i < 38 ? 0.02 : 0.98,
		cy: 0.5,
		cursorType: "arrow",
	}));
	await writeFile(zoomSource + ".cursor.json", JSON.stringify({ version: 1, samples }));
	const zoomProject = path.join(profile, "Focus.jshow");
	await writeFile(
		zoomProject,
		JSON.stringify({
			version: 2,
			videoPath: zoomSource,
			editor: {
				wallpaper: "#101010",
				showCursor: false,
				zoomMotionBlur: 0,
				clipRegions: [
					{ id: "tail", sourceStartMs: 4200, startMs: 0, endMs: 2800, speed: 1 },
				],
				zoomRegions: [
					{
						id: "follow",
						startMs: 100,
						endMs: 2500,
						depth: 5,
						mode: "auto",
						focus: { cx: 0.5, cy: 0.5 },
					},
				],
			},
		}),
	);
	const full = path.join(profile, "Full.jshow");
	await writeFile(
		full,
		JSON.stringify({ version: 2, videoPath: recording, editor: { wallpaper: "#101010" } }),
	);
	const edited = path.join(profile, "Cut.jshow");
	const fallback = path.join(profile, "Wide.jshow");
	const clipRegions = [
		{ id: "keep-red", startMs: 0, endMs: 1000, sourceStartMs: 500, speed: 1 },
		{ id: "speed-blue", startMs: 1000, endMs: 2000, sourceStartMs: 4000, speed: 2 },
	];
	await writeFile(
		edited,
		JSON.stringify({
			version: 2,
			videoPath: recording,
			editor: { wallpaper: "#00FF00", padding: 18, borderRadius: 6, clipRegions },
		}),
	);
	await writeFile(
		fallback,
		JSON.stringify({ version: 2, videoPath: p3, editor: { wallpaper: "#004444" } }),
	);
	// Exactly 86 frames in 171996/60000 seconds. The editor rounds the
	// full clip to 2867 ms. Its last two output frames must both be blue.
	const fractional = path.join(path.dirname(recording), "fractional-end.mp4");
	mk(
		"-f",
		"lavfi",
		"-i",
		"color=red:s=320x180:r=430000/14333,drawbox=x=0:y=0:w=320:h=180:color=blue:t=fill:enable='eq(n,85)'",
		"-frames:v",
		"86",
		"-c:v",
		"libx264",
		"-preset",
		"ultrafast",
		"-pix_fmt",
		"yuv420p",
		"-bsf:v",
		"h264_metadata=colour_primaries=1:transfer_characteristics=13:matrix_coefficients=1",
		"-video_track_timescale",
		"60000",
		"-movie_timescale",
		"60000",
		fractional,
	);
	const fractionInfo = JSON.parse(
		execFileSync(
			ffmpeg + ".ffprobe",
			[
				"-v",
				"error",
				"-show_entries",
				"stream=time_base,duration_ts,nb_frames",
				"-of",
				"json",
				fractional,
			],
			{ encoding: "utf8", timeout: 15000 },
		),
	).streams[0];
	assert.equal(fractionInfo.time_base, "1/60000");
	assert.equal(fractionInfo.duration_ts, 171996);
	assert.equal(Number(fractionInfo.nb_frames), 86);
	const fractionalProject = path.join(profile, "Fractional.jshow");
	await writeFile(
		fractionalProject,
		JSON.stringify({ version: 2, videoPath: fractional, editor: { wallpaper: "#101010" } }),
	);
	app = await electron.launch({
		args: [".", "--user-data-dir=" + profile],
		env: {
			...fixtureEnvironment(profile),
			JSHOW_DEV_OPEN_RECORDING_INPUT: recording,
			JSHOW_DISABLE_RUST_RENDER: "0",
		},
		timeout: 30000,
	});
	await checkFixtureProfile(app, profile);
	await app.evaluate(({ app }, scratch) => app.setPath("temp", scratch), scratch);
	page = await app.firstWindow({ timeout: 20000 });
	page.setDefaultTimeout(15000);
	page.on("pageerror", (e) => errors.push(e.message));
	const button = (name) => page.getByRole("button", { name, exact: true });
	const activity = page.getByRole("region", { name: "Export", exact: true });
	const segments = page.locator('[data-variant="clip"]');
	await expect(segments.first()).toBeVisible({ timeout: 30000 });
	await page.evaluate(() => {
		window.metalProgress = [];
		window.electronAPI.onNativeStaticLayoutExportProgress((p) => window.metalProgress.push(p));
	});
	const start = async (base) => {
		const dest = path.join(profile, base + ".mp4");
		await app.evaluate(({ dialog }, file) => {
			dialog.showSaveDialog = async () => ({ filePath: file, canceled: false });
		}, dest);
		await page.evaluate(() => {
			window.metalProgress = [];
		});
		if (!(await button("Export Video").isVisible())) await button("Export").click();
		await button("Export Video").click();
		return dest;
	};
	const progress = () =>
		page.evaluate(() =>
			window.metalProgress.map((p) => [p.backend, p.currentFrame, p.totalFrames]),
		);
	const pending = async () =>
		(await readdir(scratch)).filter((f) => f.startsWith("jshow-metal-"));
	const finish = async () => {
		await expect(activity.getByText("Export complete", { exact: true })).toBeVisible({
			timeout: 45000,
		});
		await activity.hover();
		await activity.getByRole("button", { name: "Close", exact: true }).click();
		await expect(activity).toHaveCount(0);
		await expect.poll(pending).toEqual([]);
	};
	const open = async (file) => {
		await app.evaluate(
			({ app }, file) => app.emit("open-file", { preventDefault: () => undefined }, file),
			file,
		);
		await expect(page.locator(".editor-header-title")).toContainText(
			path.basename(file, ".jshow"),
		);
		await expect(page.getByLabel("Loading preview")).toHaveCount(0);
	};
	const cancel = await start("aborted");
	await expect.poll(progress, { timeout: 12000 }).toContainEqual(["rust-metal", 1, 720]);
	await activity.hover();
	await activity.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(activity).toHaveCount(0);
	await expect.poll(pending).toEqual([]);
	assert(!(await readdir(profile)).includes(path.basename(cancel)));
	console.log("PASS · Cancel after first GPU frame, no output or helper temp");
	await open(edited);
	await expect(segments).toHaveCount(2);
	const output = await start("cuts");
	await finish();
	const updates = await progress();
	assert(
		updates.some(
			([backend, current, total]) =>
				backend === "rust-metal" && current === total && total === 60,
		),
		JSON.stringify(updates),
	);
	const track = JSON.parse(
		execFileSync(ffmpeg + ".ffprobe", ["-v", "error", "-show_streams", "-of", "json", output], {
			encoding: "utf8",
		}),
	).streams;
	assert.equal(track[0].nb_frames, "60");
	assert.equal(track[1].codec_type, "audio");
	assert(Math.abs(Number(track[1].duration) - 2) < 0.08);
	const video = mk(
		"-i",
		output,
		"-vf",
		"scale=320:180",
		"-pix_fmt",
		"rgb24",
		"-f",
		"rawvideo",
		"-",
	);
	const pixel = (i, x = 160, y = 90) => {
		const start = ((i * 180 + y) * 320 + x) * 3;
		return Array.from(video.subarray(start, start + 3));
	};
	assert(pixel(29)[0] > 200 && pixel(29)[2] < 60, "Red trim missing: " + pixel(29));
	assert(pixel(30)[2] > 200 && pixel(30)[0] < 60, "Blue trim missing: " + pixel(30));
	assert(pixel(30, 3, 3)[1] > 180, "Missing project background");
	const pcm = mk("-i", output, "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "-");
	const sound = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 2);
	const max = (start) =>
		sound.slice(start, start + 800).reduce((v, n) => Math.max(v, Math.abs(n)), 0);
	assert(max(4000) > 1000 && max(12000) < 150, "Audio did not follow the cut");
	console.log(
		"PASS · Edited project, cuts, 2× speed, audio alignment, background and 60 decoded frames",
	);
	await open(zoomProject);
	await expect(segments.first()).toHaveAttribute("data-end-ms", "2800");
	await expect(page.locator('[data-variant="zoom"]').first()).toBeVisible();
	const focus = await start("zoomed");
	await finish();
	assert(
		(await progress()).some(([b]) => b === "rust-metal"),
		"Missing Metal zoom",
	);
	const center = mk(
		"-ss",
		"1.2",
		"-i",
		focus,
		"-frames:v",
		"1",
		"-vf",
		"scale=64:36",
		"-pix_fmt",
		"rgb24",
		"-f",
		"rawvideo",
		"-",
	);
	const at = (18 * 64 + 32) * 3;
	assert(
		center[at + 2] > 190 && center[at] < 60,
		"Expected camera over retained blue side, got " + Array.from(center.subarray(at, at + 3)),
	);
	console.log("PASS · Hidden cursor after a seek follows retained source in auto zoom");
	// Let the editor create the full clip from the recording duration.
	await open(fractionalProject);
	await expect(segments).toHaveCount(1);
	await expect(segments.first()).toHaveAttribute("data-end-ms", "2867");
	const rounded = await start("rounded");
	await finish();
	await expect.poll(progress).toContainEqual(["rust-metal", 87, 87]);
	// A native attempt can still fall back after encoding. Check the successful
	// route for this export (the preceding projects have different frame counts).
	await expect
		.poll(async () => {
			const snapshot = await page.evaluate(() => window.electronAPI.getExportDiagnostics());
			assert(snapshot.success);
			const prefix = "[export] rendered ";
			const entry = snapshot.logs.filter((line) => line.includes(prefix)).at(-1);
			const route = entry && JSON.parse(entry.split(prefix)[1]);
			return [route?.encoderName, route?.frameCount];
		})
		.toEqual(["rust-metal", 87]);
	const rgb = mk(
		"-i",
		rounded,
		"-vf",
		"scale=64:36",
		"-fps_mode",
		"passthrough",
		"-pix_fmt",
		"rgb24",
		"-f",
		"rawvideo",
		"-",
	);
	assert.equal(rgb.length, 87 * 64 * 36 * 3);
	for (const index of [84, 85, 86]) {
		const offset = (index * 64 * 36 + 18 * 64 + 32) * 3;
		const [red, , blue] = rgb.subarray(offset, offset + 3);
		assert(
			index === 84 ? red > 180 && blue < 80 : blue > 180 && red < 80,
			`Unexpected frame ${index} at the rounded clip end (red=${red}, blue=${blue})`,
		);
	}
	console.log(
		"PASS · 2866.600 ms recording retains its last image through the 2867 ms editor clip",
	);
	await open(fallback);
	await expect(segments).toHaveCount(1);
	const wide = await start("fallback");
	await finish();
	assert.equal(
		(await progress()).length,
		0,
		"Unsupported primaries must use compatibility rendering",
	);
	const frame = mk(
		"-i",
		wide,
		"-frames:v",
		"1",
		"-vf",
		"scale=16:9",
		"-pix_fmt",
		"rgb24",
		"-f",
		"rawvideo",
		"-",
	);
	assert(frame[3 * 72] > 160, "Fallback export has no red source frame");
	assert.deepEqual(errors, []);
	console.log("PASS · P3 source reaches completion through fallback");
	await open(full);
	const closed = await start("closed");
	await expect.poll(progress).toContainEqual(["rust-metal", 1, 720]);
	assert((await pending()).length > 0);
	await app.evaluate(({ BrowserWindow }) => {
		setImmediate(() =>
			BrowserWindow.getAllWindows()
				.find((w) => w.webContents.getURL().includes("windowType=editor"))
				?.destroy(),
		);
	});
	await expect.poll(pending, { timeout: 3500 }).toEqual([]);
	assert(!(await readdir(profile)).includes(path.basename(closed)));
	console.log(
		"PASS · Destroying the active editor stops the helper and removes the whole scratch directory",
	);
} catch (error) {
	console.error(
		await page
			?.evaluate(() => ({
				progress: window.metalProgress?.slice(-4),
				status: document.querySelector("[data-export-error-details]")?.textContent,
			}))
			.catch(() => null),
	);
	await mkdir(".tmp", { recursive: true });
	await page?.screenshot({ path: ".tmp/metal-app-error.png" }).catch(() => undefined);
	throw error;
} finally {
	await quitElectron(app, profile, { discardScratch: true });
	await rm(profile, { recursive: true, force: true, maxRetries: 4 });
}
