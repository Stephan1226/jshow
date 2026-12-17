// Exercise the actual Electron HUD, Swift sample processing/AVAssetWriter,
// recording finalizer and editor. Never request or capture the user's screen.
import "./fixtures/desktop-only.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { _electron as electron, expect } from "@playwright/test";
import { fixtureFfmpeg as ffmpeg, fixtureEnvironment } from "./fixtures/environment.mjs";
import { armFixtureTimeout, checkFixtureProfile, quitElectron } from "./fixtures/quit-electron.mjs";

import { exportRecordingWithCaptions } from "./fixtures/recording-export.mjs";

if (process.platform !== "darwin") {
	console.log("SKIP · Requires macOS and Swift");
	process.exit(0);
}
const profile = await mkdtemp(path.join(await realpath(os.tmpdir()), "jshow-recording-"));
const media = path.join(profile, "recordings");
const tools = path.join(profile, "native-tools");
const scratch = path.join(profile, "scratch");
const mp4s = async () => (await readdir(media)).filter((f) => f.endsWith(".mp4"));
const errors = [];
let app;
let watchdog;
async function bounded(operation, milliseconds) {
	let timer;
	try {
		return await Promise.race([
			operation,
			new Promise((_, reject) => {
				timer = setTimeout(
					() => reject(new Error("Test Electron process stopped responding")),
					milliseconds,
				);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}
async function closeTestApp() {
	await quitElectron(app, profile, { timeout: 5000 });
}

// Compile a temporary test target with generated frames in place of SCStream.
// Production builds contain no test switches or synthetic inputs.
async function buildTestRecorder() {
	let source = await readFile("electron/native/ScreenCaptureKitRecorder.swift", "utf8");
	const frames = await readFile("scripts/fixtures/RecordingFrames.swift", "utf8");
	function replaceSection(begin, end, body) {
		const i = source.indexOf(begin),
			j = source.indexOf(end, i + begin.length);
		assert(i >= 0 && j > i, "Update test recorder boundaries for " + begin);
		source = source.slice(0, i) + body + "\n" + source.slice(j);
	}
	replaceSection(
		"let availableContent = try await SCShareableContent.",
		"let destinationURL: URL",
		`
        precondition(config.capturesSystemAudio != true && config.capturesMicrophone != true)
        let requestedFPS = 30
        captureFPS = requestedFPS
        let outputWidth = 640, outputHeight = 360
    `,
	);
	replaceSection("captureFilter = filter", "guard assetWriter.startWriting()", "");
	replaceSection("// Pre-flight check: ensure screen", "let service = RecorderService()", frames);
	source = source.replace(
		"startStillFrameTimer()\n\t}\n\n\tfunc stopCapture()",
		`startStillFrameTimer()
        emitPattern(width: outputWidth, height: outputHeight, fps: requestedFPS)
    }

    func stopCapture()`,
	);
	assert(source.includes("emitPattern(width: outputWidth"));
	assert(!source.includes("CGRequestScreenCaptureAccess()"));
	const swift = path.join(tools, "GeneratedRecorder.swift");
	await writeFile(swift, source);
	const arch = process.arch === "arm64" ? "arm64" : "x86_64";
	execFileSync(
		"swiftc",
		[
			"-target",
			arch + "-apple-macos14.0",
			"-suppress-warnings",
			swift,
			"-o",
			path.join(tools, "jshow-screencapturekit-helper"),
		],
		{ timeout: 90000 },
	);
	await writeFile(path.join(tools, "jshow-native-cursor-monitor"), "#!/bin/sh\nexit 0\n", {
		mode: 0o755,
	});
}

function inspectTake(file) {
	const {
		streams: [video, ...others],
		frames,
	} = JSON.parse(
		execFileSync(
			ffmpeg + ".ffprobe",
			[
				"-v",
				"error",
				"-of",
				"json",
				"-count_frames",
				"-show_entries",
				"stream:frame=pts_time",
				file,
			],
			{
				encoding: "utf8",
				timeout: 20000,
			},
		),
	);
	assert.equal(frames.length, Number(video.nb_read_frames));
	assert.equal(video.time_base, "1/60000");
	let shortestStep = Infinity;
	for (let i = 1; i < frames.length; ++i) {
		const step = Number(frames[i].pts_time) - Number(frames[i - 1].pts_time);
		assert(step > 0 && step < 0.4, "Unexpected timestamp step " + step + " at frame " + i);
		shortestStep = Math.min(shortestStep, step);
	}
	assert.equal(others.length, 0);
	assert.equal(video.codec_name, "h264");
	assert.equal(video.width, 640);
	assert.equal(video.height, 360);
	const pixels = execFileSync(
		ffmpeg,
		[
			"-v",
			"error",
			"-i",
			file,
			"-vf",
			"scale=32:18",
			"-fps_mode",
			"passthrough",
			"-enc_time_base",
			"1:60000",
			"-pix_fmt",
			"gray",
			"-f",
			"rawvideo",
			"-",
		],
		{ timeout: 20000, maxBuffer: 8 * 1024 * 1024 },
	);
	const frameSize = 32 * 18;
	// AVAssetWriter can leave a final encoded sample outside the edit list
	// at the exact stop time. Compare the frames a decoder actually displays.
	assert.equal(pixels.length, frameSize * Number(video.nb_read_frames));
	const omitted = Number(video.nb_frames) - Number(video.nb_read_frames);
	assert(omitted === 0 || omitted === 1);
	if (omitted) {
		const packets = JSON.parse(
			execFileSync(
				ffmpeg + ".ffprobe",
				["-v", "error", "-show_entries", "packet=pts_time,flags", "-of", "json", file],
				{ encoding: "utf8", timeout: 20000 },
			),
		).packets;
		const discarded = packets.filter((packet) => packet.flags.includes("D"));
		assert.equal(discarded.length, 1);
		assert(Math.abs(Number(discarded[0].pts_time) - Number(video.duration)) < 0.003);
	}
	let before = 0,
		after = 0;
	for (let i = 0; i < pixels.length; i += frameSize) {
		const frame = pixels.subarray(i, i + frameSize);
		const dark = Math.min(...frame);
		assert(Math.max(...frame) > 185, "The moving bar disappeared");
		assert(dark > 15, "A paused frame leaked into the take");
		if (dark < 90) {
			assert.equal(after, 0, "An earlier frame reappeared after resume");
			before++;
		} else after++;
	}
	const resumeAt = Number(frames[before]?.pts_time);
	console.log({
		before,
		after,
		resumeAt,
		duration: video.duration,
		timeBase: video.time_base,
		shortestStep,
	});
	assert(before >= 15 && after >= 15, "Need frames on both sides of the pause");
	// The synthetic input emits continuously, including while paused.
	const gap = Number(video.duration) - (before + after) / 30;
	assert(Math.abs(gap) < 0.45, "Unexpected recording clock gap " + gap);
	return { resumeAt, trackDuration: Number(video.duration) };
}

// Match the bundled Tahoe arrow whether Vite inlines its SVG or emits a file.
// Only the separate recovery run intercepts the editor's first decode.
async function dropFirstArrowDecode(app) {
	const svg = await readFile("src/assets/cursors/tahoe/pointer-1__14-6.svg", "utf8");
	const signature = svg.match(/<path\b[^>]*\sd="([^"]{40})/)?.[1];
	assert(signature, "Missing Tahoe arrow path");
	await app.context().addInitScript((signature) => {
		if (new URL(location.href).searchParams.get("windowType") !== "editor") return;
		const descriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
		const matchesArrow = (url) => {
			if (!url.startsWith("data:image/svg+xml"))
				return /\/pointer-1__14-6(?:-[\w-]+)?\.svg(?:$|[?#])/.test(url);
			const comma = url.indexOf(",");
			const data = url.slice(comma + 1);
			const raw = url.slice(0, comma).includes(";base64")
				? atob(data)
				: decodeURIComponent(data);
			return raw.includes(signature);
		};
		window.testArrowLoads = 0;
		Object.defineProperty(HTMLImageElement.prototype, "src", {
			...descriptor,
			set(value) {
				if (matchesArrow(String(value)) && ++window.testArrowLoads === 1) {
					queueMicrotask(() => this.dispatchEvent(new Event("error")));
					return;
				}
				descriptor.set.call(this, value);
			},
		});
	}, signature);
}

async function verifyRecording() {
	const quit = process.argv.includes("--quit-before-ready");
	const recoverCursor = process.argv.includes("--cursor-recovery");
	await mkdir(media);
	await mkdir(tools);
	await mkdir(scratch);
	await buildTestRecorder();
	await writeFile(
		path.join(profile, "app-settings.json"),
		JSON.stringify({
			"jshow.locale": "en",
			"jshow.checkUpdates": false,
			"jshow.onboarding.v1.seen": true,
		}),
	);
	app = await electron.launch({
		args: [path.resolve("scripts/fixtures/recording-main.cjs"), "--user-data-dir=" + profile],
		env: {
			...fixtureEnvironment(scratch),
			JSHOW_FIXTURE_PROFILE: profile,
			JSHOW_ALLOW_DESKTOP_TESTS: process.env.JSHOW_ALLOW_DESKTOP_TESTS,
		},
		timeout: 20000,
	});
	await checkFixtureProfile(app, profile);
	if (recoverCursor) await dropFirstArrowDecode(app);
	watchdog = armFixtureTimeout(app, 210_000);
	const observed = new WeakSet();
	function watch(page) {
		if (observed.has(page)) return;
		observed.add(page);
		page.on("pageerror", (e) => errors.push(e.message));
		page.on("console", (message) => {
			if (message.type() === "error") errors.push(message.text().slice(0, 200));
			if (message.type() === "warning" && message.text().startsWith("[CursorRenderer]"))
				console.warn(message.text().slice(0, 200));
		});
	}
	app.on("window", watch);
	for (const page of app.windows()) watch(page);
	const hud = await app.firstWindow({ timeout: 15000 });
	const button = (name) => hud.getByRole("button", { name, exact: true });
	const record = button("Record");
	const pause = button("Pause");
	const resume = button("Resume");
	const state = () =>
		bounded(
			app.evaluate(() => globalThis.recordingFixture),
			3000,
		);
	await expect(record).toBeVisible({ timeout: 15000 });
	const source = (await state()).source;
	// Replace the HUD document while its synthetic screen permission
	// preflight is pending. A stale click must never launch the recorder.
	await app.evaluate(() => {
		globalThis.recordingFixture.pauseStart = true;
	});
	await hud.evaluate((source) => window.electronAPI.selectSource(source), source);
	await expect(record).toBeEnabled();
	await record.click();
	await expect.poll(async () => (await state()).waiting, { timeout: 15000 }).toBe(true);
	assert((await hud.evaluate(() => window.electronAPI.getActiveCountdown())).seconds > 0);
	if (quit) {
		await hud.evaluate(() => window.electronAPI.hudOverlayHide());
		await expect.poll(async () => (await state()).replies.length).toBe(1);
		const visible = () =>
			app.evaluate(({ BrowserWindow }) =>
				BrowserWindow.getAllWindows()
					.find((w) => w.webContents.getURL().includes("windowType=hud-overlay"))
					.isVisible(),
			);
		await expect.poll(visible).toBe(false);
		await app.evaluate(({ BrowserWindow }) => {
			setImmediate(() =>
				BrowserWindow.getAllWindows()
					.find((w) => w.webContents.getURL().includes("windowType=hud-overlay"))
					.show(),
			);
		});
		await expect.poll(visible).toBe(true);
	} else await hud.reload();
	await expect(record).toBeVisible({ timeout: 15000 });
	assert.deepEqual(await hud.evaluate(() => window.electronAPI.getActiveCountdown()), {
		success: true,
		seconds: null,
	});
	await expect.poll(async () => (await state()).replies.length, { timeout: 5000 }).toBe(1);
	assert.deepEqual((await state()).countdowns, [{ success: false, cancelled: true }]);
	assert.equal((await state()).starts, 0, "The previous HUD started a recorder after reload");
	assert.deepEqual((await state()).replies, [{ success: false, canceled: true }]);
	assert.deepEqual(await mp4s(), []);
	console.log(
		quit
			? "PASS · Hiding the HUD canceled permission preflight"
			: "PASS · Replaced the HUD during permission preflight without launching a recorder",
	);
	// A second click must be usable before the obsolete OS lookup returns.
	const prior = path.join(media, "recording-1.mp4");
	await writeFile(prior, "saved take", { flag: "wx" });
	await app.evaluate((_electron, quit) => {
		globalThis.recordingFixture.waitForReady = true;
		globalThis.recordingFixture.quitWhileStarting = quit;
	}, quit);
	await hud.evaluate((source) => window.electronAPI.selectSource(source), source);
	await expect(record).toBeEnabled();
	await record.click();
	await expect.poll(async () => (await state()).starts, { timeout: 10000 }).toBe(1);
	await app.evaluate(() => globalThis.resumeSourceCheck());
	assert.equal((await mp4s()).length, 2);
	if (quit) {
		const child = app.process();
		await closeTestApp();
		app = undefined;
		assert.equal(child.exitCode, 0);
		assert.deepEqual(await mp4s(), ["recording-1.mp4"]);
		assert.equal(await readFile(prior, "utf8"), "saved take");
		console.log(
			"PASS · Quit waited for the pending recorder and its partial file without touching a saved take",
		);
		return;
	}
	await hud.reload();
	await expect(record).toBeVisible({ timeout: 15000 });
	await expect.poll(async () => (await state()).removing).toBe(true);
	await hud.evaluate(() => {
		window.testRecordingStates = [];
		window.electronAPI.onRecordingStateChanged(({ recording }) =>
			window.testRecordingStates.push(recording),
		);
	});
	const start = async () => {
		await hud.evaluate((source) => window.electronAPI.selectSource(source), source);
		await expect(record).toBeEnabled();
		await record.click();
		await expect(pause).toBeVisible({ timeout: 20000 });
		const interrupted = await state();
		if (interrupted.starts === 2) {
			assert(interrupted.joinedCleanup);
			assert.match(interrupted.incompleteClosed, /^SIG(TERM|KILL)$/);
			assert.deepEqual(interrupted.countdowns[1], { success: false, cancelled: true });
			assert.deepEqual(interrupted.replies[1], { success: false, canceled: true });
			assert.equal(await readFile(prior, "utf8"), "saved take");
			await rm(prior);
			console.log(
				"PASS · New recording waited for the previous cleanup and preserved a saved take",
			);
		}
		await expect.poll(async () => (await mp4s()).length).toBe(1);
		return (await mp4s())[0];
	};

	const discarded = await start();
	await button("Discard recording").click();
	await expect(record).toBeEnabled({ timeout: 15000 });
	await expect.poll(mp4s).toEqual([]);
	// Previous cleanup completed while the new document was listening.
	await expect
		.poll(() => hud.evaluate(() => window.testRecordingStates))
		.toEqual([false, true, false]);
	console.log("PASS · Discarded first take");
	const kept = await start();
	assert.notEqual(discarded, kept);
	await wait(1200);
	await pause.click();
	await expect(resume).toBeVisible();
	await wait(1100);
	await resume.click();
	await expect(pause).toBeVisible();
	await wait(1200);
	await button("Stop").click();
	const editorWindow = () =>
		app.windows().find((page) => page.url().includes("windowType=editor"));
	await expect.poll(() => Boolean(editorWindow()), { timeout: 20000 }).toBe(true);
	const editor = editorWindow();
	await expect(editor.getByRole("navigation", { name: "Editor tools" })).toBeVisible({
		timeout: 20000,
	});
	await expect
		.poll(
			() =>
				editor
					.locator("video")
					.evaluateAll((nodes) =>
						nodes.some(
							(n) => n.readyState >= 2 && n.videoWidth === 640 && n.duration > 1,
						),
					),
			{ timeout: 20000 },
		)
		.toBe(true);
	await expect.poll(() => hud.isClosed()).toBe(true);
	const file = path.join(media, kept);
	assert.deepEqual(await mp4s(), [kept]);
	const { pattern } = await state();
	console.log(pattern);
	assert(
		pattern.some((line) => /^Fixture pause generated=[1-9]\d* accepted=0$/.test(line)),
		"Expected submitted and rejected frames during the manual pause",
	);
	const { resumeAt, trackDuration } = inspectTake(file);
	// Loading a poster alone is insufficient. Play across the pause cut
	// using the actual transport and check the media clock and frame count.
	const play = editor.locator("[data-playback-toggle]");
	await expect(play).toHaveAttribute("aria-label", "Play");
	// A decoded video can precede the first composed frame and its controls.
	await expect(play).toBeEnabled({ timeout: 20000 });
	await expect(editor.getByLabel("Loading preview", { exact: true })).toHaveCount(0);
	const playback = await editor.locator("video").evaluateAll((nodes, cut) => {
		const video = nodes.find((node) => node.videoWidth === 640 && node.duration > 1);
		if (!video) throw new Error("Missing recorded video");
		const presented = { before: null, after: null };
		const initial = video.getVideoPlaybackQuality().totalVideoFrames;
		function observe(_now, frame) {
			if (!video.paused && !video.seeking) {
				if (frame.mediaTime < cut) presented.before = frame.mediaTime;
				else if (presented.before !== null && frame.mediaTime >= cut + 0.15)
					presented.after = frame.mediaTime;
			}
			if (presented.after === null && video.isConnected)
				video.requestVideoFrameCallback(observe);
		}
		video.requestVideoFrameCallback(observe);
		window.recordedPlayback = () => ({
			...presented,
			time: video.currentTime,
			duration: video.duration,
			frames: video.getVideoPlaybackQuality().totalVideoFrames - initial,
			connected: video.isConnected,
		});
		return video.currentTime;
	}, resumeAt);
	const position = () => editor.evaluate(() => window.recordedPlayback());
	await play.click();
	await expect(play).toHaveAttribute("aria-label", "Pause");
	await expect
		.poll(
			async () => {
				const current = await position();
				return (
					current.connected &&
					current.time > Math.max(playback + 1.8, resumeAt + 0.15) &&
					current.frames > 10 &&
					current.before !== null &&
					current.after !== null
				);
			},
			{ intervals: [50, 80, 120], timeout: 10000 },
		)
		.toBe(true);
	// The clip is only a few seconds long. Let playback reach EOF instead
	// of risking a second Play when the UI crosses the last frame.
	await expect(play).toHaveAttribute("aria-label", "Play", { timeout: 10000 });
	const playbackEnd = await position();
	// The editor rounds clip boundaries to milliseconds. Compare that endpoint
	// to the playable track before sending either export to the native renderer.
	const clipEndMs = Math.round(playbackEnd.duration * 1000);
	assert(
		Math.abs(clipEndMs - trackDuration * 1000) <= 1,
		`Editor clip ends at ${clipEndMs}ms, video track ends at ${trackDuration * 1000}ms`,
	);
	console.log("PASS · Editor presented frames on both sides of the pause", playbackEnd);
	const info = JSON.parse(await readFile(file.replace(/\.mp4$/, ".jshow-session.json"), "utf8"));
	assert.equal(info.videoFileName, kept);
	assert.equal(info.captureSourceKind, "screen");
	assert.equal(info.webcamFileName, null);
	const cursor = JSON.parse(await readFile(file + ".cursor.json", "utf8"));
	assert(
		cursor.samples.length > 1 &&
			cursor.samples.at(-1).timeMs - cursor.samples[0].timeMs >= 2000,
	);
	assert(
		cursor.samples.every(
			(p) =>
				p.cx === 544 / 640 &&
				p.cy === 90 / 360 &&
				p.cursorVisible === undefined &&
				p.interactionType === "move",
		),
		"Expected a stationary recording across the idle threshold",
	);
	await editor.getByRole("button", { name: "Show original", exact: true }).click();
	await expect.poll(async () => (await state()).revealed).toBe(file);
	if (recoverCursor) assert.equal(await editor.evaluate(() => window.testArrowLoads), 1);
	const exported = await exportRecordingWithCaptions({ editor, app, profile, file, ffmpeg });
	if (recoverCursor) {
		assert.equal(await editor.evaluate(() => window.testArrowLoads), 2);
		console.log("PASS · Recovered the dropped preview cursor once across both exports");
	}
	await app.evaluate(() => {
		globalThis.recordingFixture.revealed = null;
	});
	await editor.getByRole("button", { name: "Show original", exact: true }).click();
	await expect.poll(async () => (await state()).revealed).toBe(file);
	console.log(
		"PASS · Edited the take, decoded both MP4s, checked Korean SRT/VTT and located the unchanged original",
		exported,
	);
	const { events, errors: mainErrors, helperStderr } = await state();
	assert.match(
		events.join("\n"),
		/Recording paused[\s\S]*Recording resumed[\s\S]*Recording stopped/,
	);
	// The hosted Apple guest reports this driver lookup on stderr even
	// when both takes encode. Keep the exact line visible after verifying
	// the decoded files. All other stderr and app errors remain fatal.
	const unexpected = helperStderr.filter((line) => {
		if (
			process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
			line === "IOServiceMatchingfailed for: AppleM2ScalerParavirtDriver"
		) {
			console.warn("Guest driver notice:", line);
			return false;
		}
		return true;
	});
	assert.deepEqual([...errors, ...mainErrors, ...unexpected], []);
	console.log(
		"PASS · Record, pause, resume, finalize, decode, reopen in editor and locate original",
	);
}
try {
	await verifyRecording();
} catch (error) {
	if (app)
		console.error(
			await bounded(
				app.evaluate(() => globalThis.recordingFixture),
				1500,
			).catch(() => null),
		);
	throw error;
} finally {
	clearTimeout(watchdog);
	await closeTestApp();
	await rm(profile, { recursive: true, force: true });
}
