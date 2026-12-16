// Use the actual app and its normal compositor selection. Changing only the
// preload flag lets us compare the same checked-out build to its fallback.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import electron from "electron";
import ffmpeg from "ffmpeg-static";

if (process.platform !== "darwin" || process.arch !== "arm64")
	throw new Error("Benchmark requires Apple Silicon");
const runs = Number(process.env.JSHOW_BENCH_RUNS ?? 3);
assert(Number.isInteger(runs) && runs > 0 && runs <= 30);
const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), "jshow-benchmark-"));
const profile = path.join(dir, "profile");
const app = process.env.JSHOW_BENCH_APP || electron;
const captions = process.env.JSHOW_BENCH_CAPTIONS === "1";
const motion = captions || process.env.JSHOW_BENCH_MOTION === "1";
const project = path.join(profile, "Camera.jshow");
const source = path.join(profile, "recordings", "source.mp4");
const convert = (...args) =>
	execFileSync(ffmpeg, ["-v", "error", ...args], { timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
const samples = { stream: [], metal: [] };
const median = (xs) => {
	const sorted = xs.toSorted((a, b) => a - b);
	return (sorted[Math.floor((xs.length - 1) / 2)] + sorted[Math.floor(xs.length / 2)]) / 2;
};
const probe = (file) =>
	JSON.parse(
		execFileSync(ffmpeg + ".ffprobe", ["-v", "error", "-show_streams", "-of", "json", file], {
			encoding: "utf8",
		}),
	).streams;
const hash = (file) =>
	convert(
		"-i",
		file,
		"-map",
		"0:a:0",
		"-c",
		"copy",
		"-f",
		"hash",
		"-hash",
		"sha256",
		"-",
	).toString();
const pcm = (file) =>
	convert("-i", file, "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "-");
function checkPulses(file) {
	const bytes = pcm(file);
	const audio = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
	for (let second = 0; second < 8; ++second) {
		const peak = (at) =>
			audio
				.slice(second * 8000 + at, second * 8000 + at + 800)
				.reduce((v, n) => Math.max(v, Math.abs(n)), 0);
		assert(peak(1800) > 1500 && peak(4800) < 200, "Unexpected tone position, second " + second);
	}
}
async function compare(a, b, control = false) {
	const r = spawnSync(
		ffmpeg,
		[
			"-hide_banner",
			"-nostats",
			"-i",
			a,
			"-i",
			b,
			"-lavfi",
			"ssim=stats_file=frames.log",
			"-f",
			"null",
			"-",
		],
		{ cwd: dir, encoding: "utf8", timeout: 60000 },
	);
	assert.equal(r.status, 0, r.stderr);
	const score = Number(r.stderr.match(/All:([0-9.]+)/)?.[1]);
	const perFrame = (await readFile(path.join(dir, "frames.log"), "utf8"))
		.trim()
		.split("\n")
		.map((line) => Number(line.match(/All:([0-9.]+)/)?.[1]));
	assert.equal(perFrame.length, 240);
	const lowest = Math.min(...perFrame);
	console.log({ score, lowest, worstFrame: perFrame.indexOf(lowest) });
	if (control) {
		const window = control === "pan" ? perFrame.slice(90, 150) : perFrame.slice(49, 60);
		const minimum = Math.min(...window);
		console.log(control, "control minimum", minimum);
		assert(
			minimum < 0.95,
			"Disabling " + control + " blur made no visible difference, SSIM " + minimum,
		);
		return score;
	}
	assert(lowest > 0.96, "Unexpected individual frame divergence, SSIM " + lowest);
	assert(score > 0.98, "Unexpected frame divergence, SSIM " + score);
	return score;
}

async function run(mode, index, control = "") {
	const output = path.join(dir, mode + "-" + index + ".mp4");
	const start = performance.now();
	const cleanEnv = Object.fromEntries(
		Object.entries(process.env).filter(
			([k]) => !k.startsWith("JSHOW_") && k !== "ELECTRON_RUN_AS_NODE",
		),
	);
	const result = spawnSync(
		app,
		[...(app === electron ? ["."] : []), "--user-data-dir=" + profile],
		{
			env: {
				...cleanEnv,
				JSHOW_SMOKE_EXPORT: "1",
				JSHOW_SMOKE_EXPORT_INPUT: source,
				...(motion ? { JSHOW_SMOKE_EXPORT_PROJECT: project } : {}),
				JSHOW_SMOKE_EXPORT_OUTPUT: output,
				JSHOW_SMOKE_EXPORT_USE_NATIVE: "1",
				JSHOW_SMOKE_EXPORT_QUALITY: "good",
				JSHOW_SMOKE_EXPORT_FPS: "30",
				JSHOW_DISABLE_RUST_RENDER: mode === "stream" ? "1" : "0",
			},
			timeout: 120000,
			killSignal: "SIGKILL",
			encoding: "utf8",
			maxBuffer: 8 * 1024 * 1024,
		},
	);
	const wallMs = Math.round(performance.now() - start);
	assert.equal(result.status, 0, result.stderr.slice(-1500));
	const report = JSON.parse(await readFile(output + ".report.json", "utf8"));
	assert(report.success, report.error);
	assert.equal(
		report.metrics.encoderName,
		mode === "metal" ? "rust-metal" : "h264-stream-copy",
		JSON.stringify(report.metrics.diagnostics.attempts),
	);
	const streams = probe(output);
	const video = streams.find((s) => s.codec_type === "video");
	const audio = streams.find((s) => s.codec_type === "audio");
	assert.equal(video.width, 2560);
	assert.equal(video.height, 1440);
	assert.equal(video.codec_name, "h264");
	assert.equal(video.color_transfer, "iec61966-2-1");
	assert.equal(Number(video.nb_frames), 240);
	assert.equal(Number(video.duration), 8);
	assert.equal(audio.codec_name, "aac");
	assert(Math.abs(Number(audio.duration) - 8) < 0.03);
	checkPulses(output);
	if (mode === "metal") assert.equal(hash(source), hash(output), "Source AAC changed");
	const measured = { elapsedMs: report.elapsedMs, wallMs, mbps: Number(video.bit_rate) / 1e6 };
	if (!control) samples[mode].push(measured);
	console.log(control || mode, index + 1, measured);
	return output;
}
try {
	await mkdir(path.dirname(source), { recursive: true });
	await writeFile(
		path.join(profile, "app-settings.json"),
		JSON.stringify({ "jshow.locale": "en", "jshow.checkUpdates": false }),
	);
	const generate = (video) =>
		convert(
			"-y",
			"-f",
			"lavfi",
			"-i",
			video,
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=550:sample_rate=48000:duration=8",
			"-af",
			"volume='between(mod(t,1),0.2,0.4)':eval=frame",
			"-pix_fmt",
			"yuv420p",
			"-codec:v",
			"libx264",
			"-preset",
			"veryfast",
			"-crf",
			"18",
			"-bsf:v",
			"h264_metadata=colour_primaries=1:transfer_characteristics=13:matrix_coefficients=1",
			"-c:a",
			"aac",
			"-b:a",
			"160k",
			source,
		);
	generate("testsrc2=size=1920x1080:rate=30:duration=8");
	assert.equal(probe(source)[0].color_transfer, "iec61966-2-1");
	checkPulses(source);
	if (motion) {
		await writeFile(
			source + ".cursor.json",
			JSON.stringify({
				version: 1,
				samples: Array.from({ length: 401 }, (_, i) => ({
					timeMs: i * 20,
					cx: 0.5 + 0.32 * Math.sin(i / 35),
					cy: 0.5 + 0.32 * Math.cos(i / 29),
					cursorType: "arrow",
					interactionType: "move",
				})),
			}),
		);
		await writeFile(
			project,
			JSON.stringify({
				version: 2,
				videoPath: source,
				editor: {
					...(captions
						? {
								autoCaptionSettings: {
									enabled: true,
									style: "reveal",
									animationStyle: "none",
									fontSize: 42,
									maxRows: 2,
									bottomOffset: 8,
								},
								autoCaptions: [
									"화면을 녹화해 볼게요",
									"이제 커서를 따라갑니다",
									"한글 자막을 편집하세요",
									"완성한 영상을 저장합니다",
								].map((text, i) => ({
									id: "line" + i,
									text,
									exactTiming: true,
									startMs: i * 2000 + 100,
									endMs: i * 2000 + 1900,
									words: text.split(" ").map((part, j) => ({
										text: part,
										leadingSpace: j > 0,
										startMs: i * 2000 + 100 + j * 440,
										endMs: i * 2000 + 480 + j * 440,
									})),
								})),
							}
						: {}),
					padding: 14,
					backgroundBlur: 0,
					borderRadius: 6,
					wallpaper: "#164e52",
					showCursor: true,
					cursorZoomScaling: 0,
					zoomMotionBlur: 0.35,
					zoomRegions: [
						{
							id: "follow",
							startMs: 1600,
							endMs: 5400,
							depth: 3,
							mode: "auto",
							focus: { cx: 0.5, cy: 0.5 },
						},
					],
				},
			}),
		);
	}
	const scores = [];
	for (let i = 0; i < runs; ++i) {
		const modes = i % 2 ? ["metal", "stream"] : ["stream", "metal"];
		const first = await run(modes[0], i);
		const second = await run(modes[1], i);
		scores.push(await compare(first, second));
	}
	// A similar overall score on a mostly still clip can hide missing blur.
	// Require visible motion on these frames and exclude the control from timing.
	if (captions) {
		// Ensure that a high score is not due to both routes skipping captions.
		const cleanProject = JSON.parse(await readFile(project, "utf8"));
		cleanProject.editor.autoCaptionSettings.enabled = false;
		await writeFile(project, JSON.stringify(cleanProject));
		for (const mode of ["stream", "metal"]) {
			const clean = await run(mode, runs, "no captions " + mode);
			const burned = path.join(dir, mode + "-0.mp4");
			const changed = [1.5, 3.5, 5.5, 7.5].map((time) => {
				const crop = (file) =>
					convert(
						"-ss",
						String(time),
						"-i",
						file,
						"-frames:v",
						"1",
						"-vf",
						"crop=900:180:830:1160",
						"-pix_fmt",
						"gray",
						"-f",
						"rawvideo",
						"-",
					);
				const a = crop(clean),
					b = crop(burned);
				assert.equal(a.length, 900 * 180);
				assert.equal(b.length, a.length);
				let count = 0;
				for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 64) count++;
				return count;
			});
			console.log("Caption pixels changed", mode, changed);
			assert(
				changed.every((n) => n > 5000),
				"Missing Korean caption in " + mode,
			);
		}
	} else if (motion) {
		// A centered manual zoom has no lateral movement. A long follow
		// shot has constant scale from seconds 3–5 and a moving target.
		// Compare each against an independent sharp version of the same shot.
		const controlProject = JSON.parse(await readFile(project, "utf8"));
		controlProject.editor.showCursor = false;
		const region = controlProject.editor.zoomRegions[0];
		for (const mode of ["radial", "pan"]) {
			region.mode = mode === "pan" ? "auto" : "manual";
			if (mode === "pan") {
				region.startMs = 0;
				region.endMs = 8000;
				await writeFile(
					source + ".cursor.json",
					JSON.stringify({
						version: 1,
						samples: Array.from({ length: 401 }, (_, i) => ({
							timeMs: i * 20,
							cx: 0.5 + 0.39 * Math.sin(i / 17),
							cy: 0.5 + 0.39 * Math.cos(i / 20),
							cursorType: "arrow",
							interactionType: "move",
						})),
					}),
				);
			}
			const files = [];
			for (const amount of [0.35, 0]) {
				controlProject.editor.zoomMotionBlur = amount;
				await writeFile(project, JSON.stringify(controlProject));
				files.push(await run("metal", runs + files.length, mode + " " + amount));
			}
			await compare(files[0], files[1], mode);
		}

		// During a connected zoom the inferred center moves offscreen. A
		// black strip over white used to pass even the per-frame SSIM check.
		await rm(source + ".cursor.json");
		generate("color=white:size=1920x1080:rate=30:duration=8");
		await writeFile(
			project,
			JSON.stringify({
				version: 2,
				videoPath: source,
				editor: {
					padding: 0,
					backgroundBlur: 0,
					borderRadius: 0,
					wallpaper: "#000000",
					showCursor: false,
					zoomMotionBlur: 0.35,
					showShadow: false,
					connectZooms: true,
					zoomRegions: [
						{
							id: "left",
							startMs: 1000,
							endMs: 3000,
							depth: 3,
							mode: "manual",
							focus: { cx: 0.01, cy: 0.5 },
						},
						{
							id: "right",
							startMs: 3250,
							endMs: 5500,
							depth: 6,
							mode: "manual",
							focus: { cx: 0.99, cy: 0.5 },
						},
					],
				},
			}),
		);
		for (const mode of ["stream", "metal"]) {
			const file = await run(mode, runs + 2, "connected zoom " + mode);
			const border = convert(
				"-i",
				file,
				"-vf",
				"select='between(n,93,97)',crop=2560:2:0:720",
				"-fps_mode",
				"passthrough",
				"-pix_fmt",
				"gray",
				"-f",
				"rawvideo",
				"-",
			);
			assert.equal(border.length, 5 * 2560 * 2);
			assert(
				border.every((y) => y > 245),
				mode + " darkened a white frame near the viewport edge",
			);
		}
		// Unequal padding can translate the filter origin. Check the
		// position of the blurred boundary within the native QHD output.
		await writeFile(
			project,
			JSON.stringify({
				version: 2,
				videoPath: source,
				editor: {
					padding: { left: 0, right: 100, top: 0, bottom: 0, linked: false },
					backgroundBlur: 0,
					borderRadius: 0,
					wallpaper: "#000000",
					showCursor: false,
					zoomMotionBlur: 0.35,
					showShadow: false,
					zoomRegions: [
						{
							id: "left",
							startMs: 1600,
							endMs: 5400,
							depth: 3,
							mode: "manual",
							focus: { cx: 0.01, cy: 0.5 },
						},
					],
				},
			}),
		);
		const edges = [];
		for (const mode of ["stream", "metal"]) {
			const file = await run(mode, runs + 3, "unequal padding " + mode);
			const row = convert(
				"-i",
				file,
				"-vf",
				"select='eq(n,51)',crop=2560:2:0:720",
				"-frames:v",
				"1",
				"-pix_fmt",
				"gray",
				"-f",
				"rawvideo",
				"-",
			);
			const edge = row.findIndex((y) => y > 128);
			assert(edge > 10 && edge < 100, mode + " failed to draw the left margin");
			edges.push(edge);
		}
		console.log("unequal padding, QHD edge", edges);
		assert(Math.abs(edges[0] - edges[1]) <= 2, "Unequal padding shifted the camera blur");
	}
	const time = (mode, key) => median(samples[mode].map((r) => r[key]));
	console.log(
		JSON.stringify(
			{
				runs,
				chip: os.cpus()[0].model,
				motion,
				captions,
				medianMs: {
					stream: time("stream", "elapsedMs"),
					metal: time("metal", "elapsedMs"),
				},
				wallMedianMs: { stream: time("stream", "wallMs"), metal: time("metal", "wallMs") },
				speedup: time("stream", "elapsedMs") / time("metal", "elapsedMs"),
				scores,
			},
			null,
			2,
		),
	);
} finally {
	await rm(dir, { force: true, recursive: true });
}
