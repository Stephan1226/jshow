// Opt-in macOS test. Use the production model downloader and local recognizer
// with a new profile and synthetic speech. No microphone or screen input.
import "./fixtures/desktop-only.mjs";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
	copyFile,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { chromium, expect } from "@playwright/test";
import electron from "electron";
import { fixtureFfmpeg as ffmpeg, fixtureEnvironment } from "./fixtures/environment.mjs";

const run = promisify(execFile);
const fixture = new AbortController();

function devTools(child) {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("Editor did not start")), 25000);
		timer.unref();
		child.once("error", reject);
		child.once("exit", (code) => reject(new Error("App exited during startup: " + code)));
		let log = "";
		child.stderr.on("data", (chunk) => {
			log = (log + chunk).slice(-4096);
			const endpoint = log.match(
				/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+)/,
			)?.[1];
			if (endpoint) {
				clearTimeout(timer);
				resolve(endpoint);
			}
		});
	});
}

async function stop(child) {
	if (!child?.pid || child.pid <= 1) return;
	// The detached app owns its process group. Include its FFmpeg
	// and Whisper children if interrupted during extraction or decoding.
	const signal = (value) => {
		try {
			process.kill(-child.pid, value);
			return true;
		} catch (error) {
			if (error.code === "ESRCH") return false;
			if (value === 0 && error.code === "EPERM") return true;
			throw error;
		}
	};
	if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
	for (let i = 0; i < 140 && signal(0); i++) {
		if (i === 100) signal("SIGKILL");
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	assert(!signal(0), "Speech test group did not stop");
}

async function quitDuringRecognition(child, profile, regenerate) {
	const outcome = new Promise((resolve) =>
		child.once("close", (code, signal) => resolve({ code, signal })),
	);
	let log = "";
	child.stdout.on("data", (chunk) => {
		log += String(chunk);
	});
	await regenerate.click();
	await expect
		.poll(
			() => {
				checkInterrupted();
				return log.includes("[parakeet] decode-started");
			},
			{ intervals: [10, 20, 30], timeout: 20000 },
		)
		.toBe(true);
	const start = performance.now();
	assert(child.kill("SIGTERM"));
	let timer;
	try {
		const status = await Promise.race([
			outcome,
			new Promise((_, reject) => {
				timer = setTimeout(() => reject(Error("quit stuck")), 10000);
			}),
		]);
		assert.deepEqual(status, { code: 0, signal: null });
		assert.deepEqual(log.match(/\[parakeet\] decode-\w+/g), [
			"[parakeet] decode-started",
			"[parakeet] decode-canceled",
		]);
		assert.deepEqual(
			(await readdir(profile)).filter((name) => name.startsWith("jshow-captions-")),
			[],
		);
	} finally {
		clearTimeout(timer);
	}
	console.log("PASS · Quit during active Parakeet recognition and removed the temporary audio", {
		elapsedMs: Math.round(performance.now() - start),
	});
}

const parakeet = process.argv.includes("--parakeet");
const small = process.argv.includes("--whisper-small");
assert(!(small && parakeet), "Select one speech model");
const modelId = parakeet ? "parakeet-v3" : small ? "whisper-small" : "whisper-base";
const cachedModel = parakeet && process.env.JSHOW_PARAKEET_SMOKE_MODEL;
const voice = parakeet ? "Daniel" : "Yuna";
// Both VM models use the same voice and rate. The optional CLI flag
// requests the slower reading from the earlier comparison.
const rate = parakeet ? "155" : process.argv.includes("--yuna-140") ? "140" : "160";
console.log("Speech fixture", { modelId, voice, rate });
if (process.platform !== "darwin") throw new Error(`Use a Mac with the ${voice} voice installed.`);
const packaged = process.env.JSHOW_TEST_APP;
const profile = await mkdtemp(path.join(await realpath(os.tmpdir()), "jshow-speech-"));
const media = path.join(profile, "recordings", parakeet ? "Long pauses.mp4" : "한국어 음성.mp4");
const separateMic = !parakeet && process.env.JSHOW_TEST_MIC_TRACK === "1";
const combined = separateMic ? path.join(profile, "combined.mp4") : media;
const wav = path.join(profile, "speech.wav");
const modelDir = path.join(profile, "captions", parakeet ? "parakeet-tdt-0.6b-v3-int8" : modelId);
const english = "Welcome to the screen recording. We can edit the video and add subtitles.";
let browser;
let child;
let stopping;
let aborted;
function interrupt(signal) {
	if (aborted) return;
	aborted = new Error("Speech check interrupted by " + signal);
	fixture.abort();
	process.exitCode = signal === "SIGINT" ? 130 : 143;
	if (child) {
		stopping ??= stop(child);
		void stopping.catch(() => undefined); // Awaited in finally after disconnecting the browser.
	}
}
function checkInterrupted() {
	if (aborted) throw aborted;
}
process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);
try {
	await mkdir(path.dirname(media));
	await writeFile(
		path.join(profile, "app-settings.json"),
		JSON.stringify({ "jshow.locale": parakeet ? "en" : "ko", "jshow.checkUpdates": false }),
	);
	if (cachedModel) {
		await mkdir(modelDir, { recursive: true });
		for (const file of [
			"recordly-model.json",
			"tokens.txt",
			"encoder.int8.onnx",
			"decoder.int8.onnx",
			"joiner.int8.onnx",
		]) {
			checkInterrupted();
			await copyFile(path.join(cachedModel, file), path.join(modelDir, file));
		}
	}
	checkInterrupted();
	await run(
		"/usr/bin/say",
		[
			"-v",
			voice,
			"-r",
			rate,
			"--file-format=WAVE",
			"--data-format=LEI16@16000",
			"-o",
			wav,
			parakeet
				? english
				: "안녕하세요. 지금부터 화면 녹화를 시작하겠습니다. 자막을 편집하고 원본 영상을 확인해 보세요.",
		],
		{ timeout: 20000, signal: fixture.signal },
	);
	console.log(
		"Synthesized WAV SHA-256",
		createHash("sha256")
			.update(await readFile(wav))
			.digest("hex"),
	);
	await run(
		ffmpeg,
		[
			"-hide_banner",
			"-loglevel",
			"error",
			"-f",
			"lavfi",
			"-i",
			"color=c=0x306664:s=640x360:r=24",
			"-i",
			wav,
			// Both utterances cross a decoder window seam. AAC also tests
			// that nonzero codec padding is treated as audio.
			...(parakeet
				? [
						"-filter_complex",
						"[1:a]asplit[a][b];[a]adelay=27000:all=1[c];[b]adelay=57000:all=1[d];[c][d]amix=inputs=2:normalize=0,apad=whole_dur=66[speech]",
						"-map",
						"0:v:0",
						"-map",
						"[speech]",
						"-t",
						"66",
					]
				: ["-shortest"]),
			"-c:v",
			"libx264",
			"-pix_fmt",
			"yuv420p",
			"-c:a",
			"aac",
			combined,
		],
		{ timeout: 30000, signal: fixture.signal },
	);
	if (separateMic) {
		const mic = media.replace(/\.mp4$/, ".mic.m4a");
		await run(
			ffmpeg,
			[
				"-v",
				"error",
				"-i",
				combined,
				"-map",
				"0:v:0",
				"-c:v",
				"copy",
				media,
				"-map",
				"0:a:0",
				"-c:a",
				"copy",
				mic,
			],
			{ timeout: 10000, signal: fixture.signal },
		);
		await rm(combined);
		const originalMic = path.join(profile, "voice.m4a");
		await rename(mic, originalMic);
		await symlink(originalMic, mic);
	}
	const env = fixtureEnvironment(profile);
	const errors = [];
	async function launch() {
		checkInterrupted();
		child = spawn(
			packaged || electron,
			[
				...(packaged ? [] : ["."]),
				"--user-data-dir=" + profile,
				"--remote-debugging-address=127.0.0.1",
				"--remote-debugging-port=0",
			],
			{
				env: { ...env, JSHOW_DEV_OPEN_RECORDING_INPUT: media },
				detached: true,
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		// Report startup phases on timeout without printing profile paths
		// or the local debug endpoint.
		const stages = new Set();
		child.stdout.on("data", (chunk) => {
			for (const stage of [
				"[media-server]",
				"RECORDINGS_DIR:",
				"[dev-open-recording]",
				"[editor-window]",
			]) {
				if (chunk.includes(stage)) stages.add(stage);
			}
		});
		browser = await chromium.connectOverCDP(await devTools(child), { timeout: 12000 });
		const context = browser.contexts()[0];
		const getEditor = () => context.pages().find((p) => p.url().includes("windowType=editor"));
		try {
			await expect
				.poll(
					() => {
						checkInterrupted();
						return Boolean(getEditor());
					},
					{ timeout: 20000 },
				)
				.toBe(true);
		} catch (error) {
			checkInterrupted();
			console.error("Editor startup", {
				stages: [...stages],
				windows: context
					.pages()
					.map((p) => new URL(p.url()).searchParams.get("windowType")),
			});
			throw error;
		}
		const page = getEditor();
		page.on("pageerror", (e) => errors.push(e.message));
		page.setDefaultTimeout(12000);

		await expect(page.locator('[data-variant="clip"]').first()).toBeVisible({ timeout: 20000 });

		return page;
	}
	const page = await launch();
	const button = (name) => page.getByRole("button", { name, exact: true });
	if (parakeet) await writeFile(media.replace(/\.mp4$/, ".jshow-session.json"), "{truncated");
	await page.getByRole("radio", { name: parakeet ? "Captions" : "자막", exact: true }).click();
	if (parakeet) {
		await expect(page.getByRole("button", { name: /Speech model/ })).toContainText(
			"Parakeet v3",
		);
	} else {
		const model = page.getByRole("button", { name: /음성 모델/ });
		await expect(model).toContainText("Whisper Base");
		if (small) {
			await model.click();
			await page.getByRole("option", { name: "Whisper Small", exact: true }).click();
			await expect(model).toContainText("Whisper Small");
		}
		const language = page.getByRole("button", { name: /음성 언어/ });
		await expect(language).toContainText("자동 감지");
		await language.click();
		await page.getByRole("option", { name: "한국어", exact: true }).click();
		await expect(language).toContainText("한국어");
	}
	assert.equal(
		await page.evaluate((file) => window.electronAPI.getCaptionAudioStatus(file), media),
		separateMic ? "unknown" : "track",
	);
	let events = 0;
	if (cachedModel) {
		await button("Generate Captions").click();
	} else {
		await page.evaluate(() => {
			window.speechProgress = [];
			window.electronAPI.onCaptionModelDownloadProgress(({ status, progress, modelId }) =>
				window.speechProgress.push({ status, progress, modelId }),
			);
		});
		await button(
			parakeet
				? "Download 670 MB & generate captions"
				: (small ? "488" : "148") + "MB 다운로드 및 자막 생성",
		).click();
		if (!parakeet) await expect(page.getByRole("button", { name: /음성 언어/ })).toBeDisabled();
		await expect
			.poll(() => page.evaluate(() => window.speechProgress.at(-1)?.status), {
				intervals: [250, 500, 1000, 1500],
				timeout: parakeet || small ? 360000 : 180000,
			})
			.toMatch(/downloaded|error/);
		const progress = await page.evaluate(() => window.speechProgress);
		assert.equal(progress.at(-1).status, "downloaded");
		assert.equal(progress.at(-1).progress, 100);
		assert(
			progress.every(
				(p, i) => p.modelId === modelId && (!i || p.progress >= progress[i - 1].progress),
			),
		);
		events = progress.length;
		const marker = JSON.parse(
			await readFile(path.join(modelDir, "recordly-model.json"), "utf8"),
		);
		assert.equal(marker.verified, true);
		if (!parakeet) {
			const digest = createHash("sha256");
			for await (const chunk of createReadStream(
				path.join(modelDir, small ? "ggml-small.bin" : "ggml-base.bin"),
			))
				digest.update(chunk);
			assert.equal(digest.digest("hex"), marker.sha256);
		}
	}
	await expect(page.locator('[data-variant="caption"]').first()).toBeVisible({ timeout: 60000 });
	const title = parakeet ? "Edit & import captions" : "자막 편집 및 가져오기";
	const edit = button(title);
	await edit.click();
	const dialog = page.getByRole("dialog", { name: title });
	const rows = dialog.locator("textarea");
	await expect(rows.first()).toBeVisible();
	const values = await rows.evaluateAll((ts) => ts.map((t) => t.value));
	const transcript = values.join("").replace(/\s/g, "");
	assert.doesNotMatch(transcript, /\uFFFD/);
	// Assert the real autosaved word timings, which an SRT-only fallback
	// cannot supply. No instrumentation of the production IPC handler.
	const projects = path.join(profile, "recordings", "Projects");
	async function saved() {
		checkInterrupted();
		try {
			const name = (await readdir(projects)).find((file) => file.endsWith(".jshow"));
			if (name) return JSON.parse(await readFile(path.join(projects, name), "utf8")).editor;
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
	}
	await expect
		.poll(async () => (await saved())?.autoCaptions?.length, { timeout: 15000 })
		.toBe(values.length);
	const snapshot = await saved();
	const words = snapshot.autoCaptions.flatMap((cue) => cue.words ?? []);
	if (parakeet) {
		const normalize = (text) => text.toLowerCase().replace(/[^a-z]/g, "");
		assert.equal(normalize(transcript), normalize(english).repeat(2));
		const phrase = english.toLowerCase().match(/[a-z]+/g);
		assert.deepEqual(
			words.map((word) => normalize(word.text)),
			[...phrase, ...phrase],
		);
		assert(
			words.every(
				(word, i) =>
					word.endMs > word.startMs && (!i || words[i - 1].startMs <= word.startMs),
			),
		);
		// Compare against the PCM decoded from the same AAC input as
		// the editor. Both the installed voice and codec padding vary.
		const { stdout: pcm } = await run(
			ffmpeg,
			["-v", "error", "-i", media, "-ac", "1", "-ar", "16000", "-f", "s16le", "-"],
			{
				timeout: 10000,
				maxBuffer: 3 * 1024 * 1024,
				signal: fixture.signal,
				encoding: "buffer",
			},
		);
		const timings = [30000, 60000].map((seam, i) => {
			const start = i === 0 ? 0 : 45000 * 16;
			const end = i === 0 ? 45000 * 16 : pcm.length / 2;
			let low = start;
			let high = end;
			while (low < end && pcm.readInt16LE(low * 2) === 0) low++;
			while (high > low && pcm.readInt16LE((high - 1) * 2) === 0) high--;
			const onset = low / 16;
			const finish = high / 16;
			const first = words[i * phrase.length].startMs;
			const last = words[(i + 1) * phrase.length - 1].endMs;
			console.log("Parakeet timing", { onset, finish, first, last });
			assert(
				onset < seam && finish > seam && finish < end / 16,
				"Speech must cross each seam without truncation",
			);
			assert(Math.abs(first - onset) <= 180);
			assert(Math.abs(last - finish) <= 300);
			return { first, last };
		});
		assert(
			snapshot.autoCaptions.every(
				(cue) =>
					cue.endMs <= timings[0].last + 500 || cue.startMs >= timings[1].first - 500,
			),
			"No caption may bridge the silence",
		);
	} else {
		assert.match(transcript, /화면녹화/);
		assert.match(transcript, /자막/);
		const language = page.getByRole("button", { name: /음성 언어/ });
		assert.equal(snapshot.autoCaptionSettings.language, "ko");

		const screen = words.find((word) => word.text.includes("화면"));
		const subtitle = words.find((word) => word.text.includes("자막"));
		assert(
			screen?.endMs > screen?.startMs &&
				subtitle?.endMs > subtitle?.startMs &&
				screen.endMs <= subtitle.startMs,
			"Expected word timing for both Korean phrases",
		);
		const replacement = "편집한 한국어 자막";
		await rows.first().fill(replacement);
		await button("적용").click();
		await expect(dialog).toHaveCount(0);
		await edit.click();
		await expect(rows.first()).toHaveValue(replacement);
		await expect(rows).toHaveCount(values.length);
		await button("취소").click();
		await expect(language).toContainText("한국어");
		await expect(button("자막 다시 생성")).toBeEnabled();
		await expect
			.poll(async () => (await saved())?.autoCaptions?.[0]?.text, { timeout: 15000 })
			.toBe(replacement);
	}

	checkInterrupted();
	assert.deepEqual(errors, []);
	assert.deepEqual(
		(await readdir(profile)).filter((name) => name.startsWith("jshow-captions-")),
		[],
	);
	if (parakeet && process.argv.includes("--quit")) {
		const sentinel = "I edited this before quitting.";
		await rows.first().fill(sentinel);
		await dialog.getByRole("button", { name: "Apply", exact: true }).click();
		await expect
			.poll(async () => (await saved())?.autoCaptions?.[0]?.text, { timeout: 15000 })
			.toBe(sentinel);
		const before = (await saved()).autoCaptions;
		const project = (await readdir(projects)).find((name) => name.endsWith(".jshow"));
		const projectName = path.basename(project, ".jshow");
		await quitDuringRecognition(child, profile, button("Regenerate Captions"));
		assert.deepEqual((await saved())?.autoCaptions, before);
		await browser.close().catch(() => undefined);
		await stop(child);
		child = undefined;
		const reopened = await launch();
		await reopened.getByRole("button", { name: "Home", exact: true }).click();
		const home = reopened.getByRole("dialog", { name: "Projects dashboard" });
		await home.getByRole("button", { name: projectName, exact: true }).click();
		await expect(reopened.locator('[data-variant="caption"]')).toHaveCount(before.length, {
			timeout: 15000,
		});
		await reopened.getByRole("radio", { name: "Captions", exact: true }).click();
		await reopened.getByRole("button", { name: title, exact: true }).click();
		const restored = reopened.getByRole("dialog", { name: title }).locator("textarea");
		await expect(restored).toHaveCount(before.length);
		assert.deepEqual(
			await restored.evaluateAll((rows) => rows.map((row) => row.value)),
			before.map((cue) => cue.text),
		);
		assert.deepEqual(
			JSON.parse(await readFile(path.join(projects, project), "utf8")).editor.autoCaptions,
			before,
		);
		assert.deepEqual(errors, []);
		console.log(
			"PASS · Reopened the saved project from Home in a fresh process and found the manual edit",
		);
	}
	checkInterrupted();
	console.log(
		parakeet
			? "PASS · English Parakeet v3, two window boundaries, local transcription, saved timings"
			: `PASS · Korean ${modelId} download, hash, local transcription and editing`,
		{
			cues: values.length,
			words: words.length,
			progressEvents: events,
			packaged: Boolean(packaged),
			separateMic,
		},
	);
} catch (error) {
	if (!aborted) throw error;
	console.error(aborted.message);
} finally {
	try {
		await browser?.close().catch(() => undefined);
		stopping ??= stop(child);
		await stopping;
		await rm(profile, { recursive: true, force: true });
	} finally {
		process.off("SIGINT", interrupt);
		process.off("SIGTERM", interrupt);
	}
}
