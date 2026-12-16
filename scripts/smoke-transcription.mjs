// Opt-in, online macOS test. Use the production model downloader and Whisper
// binary with a new profile and synthetic speech. No microphone or screen input.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium, expect } from "@playwright/test";
import electron from "electron";
import ffmpeg from "ffmpeg-static";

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
	if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
	await new Promise((resolve) => {
		const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
		child.once("exit", () => {
			clearTimeout(timer);
			resolve();
		});
		child.kill("SIGTERM");
	});
}

if (process.platform !== "darwin")
	throw new Error("Use a Mac with the Korean Yuna voice installed.");
const packaged = process.env.JSHOW_TEST_APP;
const profile = await mkdtemp(path.join(await realpath(os.tmpdir()), "jshow-speech-"));
const media = path.join(profile, "recordings", "한국어 음성.mp4");
const separateMic = process.env.JSHOW_TEST_MIC_TRACK === "1";
const combined = separateMic ? path.join(profile, "combined.mp4") : media;
const wav = path.join(profile, "한국어.wav");
let browser;
let child;
try {
	await mkdir(path.dirname(media));
	await writeFile(
		path.join(profile, "app-settings.json"),
		JSON.stringify({ "jshow.locale": "ko", "jshow.checkUpdates": false }),
	);
	execFileSync("/usr/bin/say", [
		"-v",
		"Yuna",
		"-r",
		"160",
		"--file-format=WAVE",
		"--data-format=LEI16@16000",
		"-o",
		wav,
		"안녕하세요. 지금부터 화면 녹화를 시작하겠습니다. 자막을 편집하고 원본 영상을 확인해 보세요.",
	]);
	execFileSync(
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
			"-shortest",
			"-c:v",
			"libx264",
			"-pix_fmt",
			"yuv420p",
			"-c:a",
			"aac",
			combined,
		],
		{ timeout: 30000 },
	);
	if (separateMic) {
		const mic = media.replace(/\.mp4$/, ".mic.m4a");
		execFileSync(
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
			{ timeout: 10000 },
		);
		await rm(combined);
	}
	const env = Object.fromEntries(
		Object.entries(process.env).filter(
			([k]) => !k.startsWith("JSHOW_") && k !== "ELECTRON_RUN_AS_NODE",
		),
	);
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
			stdio: ["ignore", "ignore", "pipe"],
		},
	);
	browser = await chromium.connectOverCDP(await devTools(child), { timeout: 12000 });
	const context = browser.contexts()[0];
	const getEditor = () => context.pages().find((p) => p.url().includes("windowType=editor"));
	await expect.poll(() => Boolean(getEditor()), { timeout: 20000 }).toBe(true);
	const page = getEditor();
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	page.setDefaultTimeout(12000);
	const button = (name) => page.getByRole("button", { name, exact: true });
	await expect(page.locator('[data-variant="clip"]').first()).toBeVisible({ timeout: 20000 });
	await page.getByRole("radio", { name: "자막", exact: true }).click();
	await expect(page.getByRole("button", { name: /음성 모델/ })).toContainText("Whisper Base");
	const language = page.getByRole("button", { name: /음성 언어/ });
	await expect(language).toContainText("자동 감지");
	await language.click();
	await page.getByRole("option", { name: "한국어", exact: true }).click();
	await expect(language).toContainText("한국어");
	assert.equal(
		await page.evaluate((file) => window.electronAPI.getCaptionAudioStatus(file), media),
		separateMic ? "unknown" : "track",
	);
	const modelDir = path.join(profile, "captions", "whisper-base");
	await page.evaluate(() => {
		window.speechProgress = [];
		window.electronAPI.onCaptionModelDownloadProgress(({ status, progress, modelId }) =>
			window.speechProgress.push({ status, progress, modelId }),
		);
	});
	await button("148MB 다운로드 및 자막 생성").click();
	await expect(language).toBeDisabled();
	await expect
		.poll(() => page.evaluate(() => window.speechProgress.at(-1)?.status), {
			intervals: [250, 500, 1000, 1500],
			timeout: 180000,
		})
		.toMatch(/downloaded|error/);
	const progress = await page.evaluate(() => window.speechProgress);
	assert.equal(progress.at(-1).status, "downloaded");
	assert.equal(progress.at(-1).progress, 100);
	assert(
		progress.every(
			(p, i) =>
				p.modelId === "whisper-base" && (!i || p.progress >= progress[i - 1].progress),
		),
	);
	const marker = JSON.parse(await readFile(path.join(modelDir, "recordly-model.json"), "utf8"));
	assert.equal(marker.verified, true);
	const digest = createHash("sha256");
	for await (const chunk of createReadStream(path.join(modelDir, "ggml-base.bin")))
		digest.update(chunk);
	assert.equal(digest.digest("hex"), marker.sha256);
	await expect(page.locator('[data-variant="caption"]').first()).toBeVisible({ timeout: 60000 });
	const edit = button("자막 편집 및 가져오기");
	await edit.click();
	const dialog = page.getByRole("dialog", { name: "자막 편집 및 가져오기" });
	const rows = dialog.locator("textarea");
	await expect(rows.first()).toBeVisible();
	const values = await rows.evaluateAll((ts) => ts.map((t) => t.value));
	const transcript = values.join("").replace(/\s/g, "");
	assert.doesNotMatch(transcript, /\uFFFD/);
	assert.match(transcript, /화면녹화/);
	assert.match(transcript, /자막/);
	// Assert the real autosaved word timings, which an SRT-only fallback
	// cannot supply. No instrumentation of the production IPC handler.
	const projects = path.join(profile, "recordings", "Projects");
	async function saved() {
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
	assert.equal(snapshot.autoCaptionSettings.language, "ko");
	const words = snapshot.autoCaptions.flatMap((cue) => cue.words ?? []);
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
	assert.deepEqual(errors, []);
	console.log("PASS · Korean Whisper Base download, hash, local transcription and editing", {
		cues: values.length,
		words: words.length,
		progressEvents: progress.length,
		packaged: Boolean(packaged),
		separateMic,
	});
} finally {
	await browser?.close().catch(() => undefined);
	await stop(child);
	await rm(profile, { recursive: true, force: true });
}
