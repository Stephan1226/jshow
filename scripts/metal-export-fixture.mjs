import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import electron from "electron";
import ffmpeg from "ffmpeg-static";

export const size = 640 * 360;
export const convert = (...args) =>
	execFileSync(ffmpeg, ["-v", "error", ...args], { timeout: 45000, maxBuffer: 48 * 1024 * 1024 });
/** Run the full editor export in an isolated profile. Decode all luma frames or the requested RGB samples. */
export async function renderFixture(
	{ dir, project, source, sampleFrames, frames = 120 },
	mode,
	variant,
) {
	const output = path.join(dir, variant + "-" + mode + ".mp4");
	const env = Object.fromEntries(
		Object.entries(process.env).filter(
			([k]) => !k.startsWith("JSHOW_") && k !== "ELECTRON_RUN_AS_NODE",
		),
	);
	const app = process.env.JSHOW_TEST_APP || electron;
	const result = spawnSync(app, [...(app === electron ? ["."] : []), "--user-data-dir=" + dir], {
		env: {
			...env,
			JSHOW_SMOKE_EXPORT: "1",
			JSHOW_SMOKE_EXPORT_PROJECT: project,
			JSHOW_SMOKE_EXPORT_INPUT: source,
			JSHOW_SMOKE_EXPORT_OUTPUT: output,
			JSHOW_SMOKE_EXPORT_QUALITY: mode === "fallback" ? "good" : "medium",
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
	if (mode === "fallback")
		assert(
			report.metrics.nativeStaticLayoutSkipReasons?.includes("caption-atlas-too-large"),
			JSON.stringify(report.metrics.diagnostics.attempts),
		);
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
	assert.equal(report.metrics.frameCount, frames);
	const filter = sampleFrames
		? "select='" + sampleFrames.map((i) => "eq(n," + i + ")").join("+") + "',"
		: "";
	const decoded = convert(
		"-i",
		output,
		"-vf",
		filter + "scale=640:360",
		"-fps_mode",
		"passthrough",
		"-pix_fmt",
		sampleFrames ? "rgb24" : "gray",
		"-f",
		"rawvideo",
		"-",
	);
	assert.equal(decoded.length, (sampleFrames ? sampleFrames.length * 3 : frames) * size);
	return decoded;
}
