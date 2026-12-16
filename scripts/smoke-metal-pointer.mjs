// Compare both compositors against the same recorded mouse path. Full-frame
// SSIM can hide a missing pointer, so compare its foreground in every frame.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import electron from "electron";
import ffmpeg from "ffmpeg-static";

if (process.platform !== "darwin" || process.arch !== "arm64") {
	console.log("SKIP · Apple Silicon required");
	process.exit(0);
}
const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), "jshow-pointer-"));
const source = path.join(dir, "recordings", "sample.mp4");
const project = path.join(dir, "Cursor.jshow");
const size = 640 * 360;
const convert = (...args) =>
	execFileSync(ffmpeg, ["-v", "error", ...args], { timeout: 45000, maxBuffer: 48 * 1024 * 1024 });
async function render(mode, variant) {
	const output = path.join(dir, variant + "-" + mode + ".mp4");
	const env = Object.fromEntries(
		Object.entries(process.env).filter(
			([k]) => !k.startsWith("JSHOW_") && k !== "ELECTRON_RUN_AS_NODE",
		),
	);
	const result = spawnSync(electron, [".", "--user-data-dir=" + dir], {
		env: {
			...env,
			JSHOW_SMOKE_EXPORT: "1",
			JSHOW_SMOKE_EXPORT_PROJECT: project,
			JSHOW_SMOKE_EXPORT_INPUT: source,
			JSHOW_SMOKE_EXPORT_OUTPUT: output,
			JSHOW_SMOKE_EXPORT_QUALITY: "medium",
			JSHOW_SMOKE_EXPORT_FPS: "30",
			JSHOW_SMOKE_EXPORT_USE_NATIVE: "1",
			JSHOW_DISABLE_RUST_RENDER: mode === "stream" ? "1" : "0",
		},
		encoding: "utf8",
		maxBuffer: 8 * 1024 * 1024,
		timeout: 90000,
		killSignal: "SIGKILL",
	});
	assert.equal(result.status, 0, (result.stderr || result.stdout).slice(-1000));
	const report = JSON.parse(await readFile(output + ".report.json", "utf8"));
	assert(report.success, report.error);
	console.log(
		mode,
		report.elapsedMs,
		report.metrics.frameCount,
		report.metrics.encoderName,
		report.metrics.nativeStaticLayoutSkipReasons,
	);
	assert.equal(
		report.metrics.encoderName,
		mode === "metal" ? "rust-metal" : "h264-stream-copy",
		JSON.stringify(report.metrics.diagnostics.attempts),
	);
	const decoded = convert(
		"-i",
		output,
		"-vf",
		"scale=640:360",
		"-pix_fmt",
		"gray",
		"-f",
		"rawvideo",
		"-",
	);
	assert.equal(decoded.length, 120 * size);
	return decoded;
}

function mask(frame) {
	const bg = frame[0];
	let x = 0,
		y = 0,
		n = 0;
	for (let i = 0; i < size; i++) {
		if (Math.abs(frame[i] - bg) < 32) continue;
		x += i % 640;
		y += Math.floor(i / 640);
		n++;
	}
	return n ? { x: x / n, y: y / n, n } : null;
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
		"color=gray:s=1280x720:r=30:d=8",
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
	const samples = Array.from({ length: 401 }, (_, i) => ({
		timeMs: i * 20,
		cx: 0.5 + 0.29 * Math.sin(i / 35),
		cy: 0.5 + 0.25 * Math.cos(i / 29),
		interactionType: i === 90 ? "click" : i === 96 ? "mouseup" : "move",
		cursorType: i > 170 && i < 295 ? "pointer" : "arrow",
		cursorVisible: !(i > 225 && i < 246),
	}));
	await writeFile(source + ".cursor.json", JSON.stringify({ version: 1, samples }));
	for (const variant of ["regular", "zoom"]) {
		await writeFile(
			project,
			JSON.stringify({
				version: 2,
				videoPath: source,
				editor: {
					wallpaper: "#808080",
					padding: 0,
					borderRadius: 0,
					shadowIntensity: 0,
					showCursor: true,
					cursorZoomScaling: variant === "zoom" ? 0.45 : 0,
					cursorStyle: variant === "zoom" ? "figma" : "tahoe",
					zoomMotionBlur: 0,
					zoomRegions:
						variant === "zoom"
							? [
									{
										id: "zoom",
										mode: "auto",
										depth: 2,
										startMs: 500,
										endMs: 3400,
										focus: { cx: 0.5, cy: 0.5 },
									},
								]
							: [],
					clipRegions: [
						{ id: "one", sourceStartMs: 1000, startMs: 0, endMs: 2000, speed: 1 },
						{ id: "two", sourceStartMs: 4000, startMs: 2000, endMs: 4000, speed: 1.5 },
					],
				},
			}),
		);
		const stream = await render("stream", variant);
		const metal = await render("metal", variant);
		const distances = [],
			ratios = [];
		for (let i = 0; i < 120; i++) {
			const left = mask(stream.subarray(i * size, (i + 1) * size));
			const right = mask(metal.subarray(i * size, (i + 1) * size));
			assert.equal(
				Boolean(left),
				Boolean(right),
				"Mismatched cursor visibility on frame " + i,
			);
			if (!left || !right) continue;
			distances.push(Math.hypot(left.x - right.x, left.y - right.y));
			ratios.push(right.n / left.n);
		}
		const sorted = distances.toSorted((a, b) => a - b);
		const p95 = sorted[Math.floor(sorted.length * 0.95)];
		const area = ratios.toSorted((a, b) => a - b)[Math.floor(ratios.length / 2)];
		console.log({ variant, visible: distances.length, p95, max: Math.max(...distances), area });
		assert(
			distances.length > 90 && distances.length < 120,
			"Expected visible and hidden cursor samples",
		);
		assert(p95 < 2.5 && Math.max(...distances) < 5, "Cursor drift");
		assert(area > 0.75 && area < 1.25, "Cursor footprint changed");
		console.log(
			"PASS · Smoothing, cursor shapes, sway, click bounce, visibility, trim and speed",
		);
	}
} finally {
	await rm(dir, { recursive: true, force: true, maxRetries: 4 });
}
