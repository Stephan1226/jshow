// Exercise the actual Apple decoder, Metal pipelines and H.264 encoder without
// using the user's recording permissions or any personal media.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ffmpeg from "ffmpeg-static";

if (process.platform !== "darwin" || process.arch !== "arm64") {
	console.log("SKIP · Apple Silicon is required for the native rendering smoke test");
	process.exit(0);
}
const helper = path.resolve("electron/native/bin/darwin-arm64/jshow-render");
const dir = await mkdtemp(path.join(os.tmpdir(), "jshow-render-"));
const file = (name) => path.join(dir, name);
const media = file("테스트 화면.mp4");
const convert = (...args) =>
	execFileSync(ffmpeg, ["-v", "error", ...args], { maxBuffer: 32 * 1024 * 1024, timeout: 30000 });
const scene = {
	width: 640,
	height: 360,
	frameRate: 30,
	bitrate: 4_000_000,
	durationSec: 1,
	offsetX: 80,
	offsetY: 48,
	contentWidth: 480,
	contentHeight: 264,
	backgroundColor: "#00ff00",
	borderRadius: 50,
	shadowIntensity: 0.5,
};
function render(name, overrides = {}, image = "", pointer = "") {
	const dest = file(name + ".mp4");
	const params = { ...scene, ...overrides };
	const progress = execFileSync(helper, [media, dest, image, pointer], {
		input: JSON.stringify(params),
		encoding: "utf8",
		timeout: 45000,
	})
		.trim()
		.split("\n")
		.map(Number);
	const frames = Math.ceil(params.durationSec * params.frameRate);
	assert.equal(progress.at(-1), frames);
	assert(progress.every((n, i) => n > 0 && (!i || n > progress[i - 1])));
	const info = JSON.parse(
		execFileSync(ffmpeg + ".ffprobe", ["-v", "error", "-show_streams", "-of", "json", dest], {
			encoding: "utf8",
		}),
	).streams;
	assert.equal(info.length, 1);
	const [track] = info;
	assert.equal(track.codec_name, "h264");
	assert.equal(track.color_space, "bt709");
	assert.equal(track.pix_fmt, "yuv420p");
	assert.equal(track.width, params.width);
	assert.equal(track.height, params.height);
	assert.equal(Number(track.nb_frames), frames);
	assert(Math.abs(Number(track.duration) - frames / params.frameRate) < 0.001);
	const pixels = convert("-i", dest, "-pix_fmt", "rgb24", "-f", "rawvideo", "-");
	assert.equal(pixels.length, frames * params.width * params.height * 3);
	return (frame, x, y) => {
		const start = ((frame * params.height + y) * params.width + x) * 3;
		return Array.from(pixels.subarray(start, start + 3));
	};
}
function color(pixel, channel, label) {
	const other = pixel.filter((_, i) => i !== channel);
	assert(pixel[channel] > 150 && Math.max(...other) < 90, label + " " + pixel);
}
try {
	// Source is red for one second and blue for one second, with a white
	// marker down the right edge. Pixel assertions detect wrong trim and crop.
	convert(
		"-f",
		"lavfi",
		"-i",
		"color=red:s=640x360:r=30:d=1[a];color=blue:s=640x360:r=30:d=1[b];[a][b]concat=n=2:v=1:a=0,drawbox=x=500:y=0:w=140:h=360:color=white:t=fill",
		"-c:v",
		"libx264",
		"-preset",
		"ultrafast",
		"-colorspace",
		"smpte170m",
		"-pix_fmt",
		"yuv420p",
		media,
	);
	const bg = file("background.png");
	convert(
		"-f",
		"lavfi",
		"-i",
		"color=yellow:s=640x360,drawbox=x=0:y=0:w=640:h=180:color=lime:t=fill",
		"-frames:v",
		"1",
		bg,
	);
	const atlas = file("pointer.png");
	convert("-f", "lavfi", "-i", "color=lime:s=48x48", "-frames:v", "1", atlas);
	const pixel = render("layout", {
		timelineSegments: [
			{
				sourceStartMs: 250,
				sourceEndMs: 500,
				outputStartMs: 0,
				outputEndMs: 500,
				speed: 0.5,
			},
			{
				sourceStartMs: 1000,
				sourceEndMs: 2000,
				outputStartMs: 500,
				outputEndMs: 1000,
				speed: 2,
			},
		],
		sourceCropX: 0,
		sourceCropY: 0,
		sourceCropWidth: 450,
		sourceCropHeight: 360,
	});
	color(pixel(14, 320, 180), 0, "last slow frame");
	color(pixel(15, 320, 180), 2, "first fast frame");
	color(pixel(29, 535, 180), 2, "crop excludes white stripe");
	color(pixel(12, 81, 49), 1, "rounded corner");
	color(pixel(0, 0, 0), 1, "green background");
	assert(pixel(0, 320, 320)[1] < pixel(0, 320, 355)[1], "visible lower shadow");

	const animated = render(
		"motion",
		{
			backgroundBlurPx: 6,
			cursorSize: 40,
			cursorAtlasEntries: [
				{
					index: 0,
					x: 0,
					y: 0,
					width: 48,
					height: 48,
					anchorX: 0.5,
					anchorY: 0.5,
					aspectRatio: 1,
				},
			],
			cursorTelemetry: [
				{ timeMs: 0, cx: 0.5, cy: 0.5 },
				{ timeMs: 500, cx: 0.5, cy: 0.5, visible: false },
			],
			zoomTelemetry: Array.from({ length: 30 }, (_, i) => ({
				timeMs: (i * 1000) / 30,
				scale: i < 15 ? 1 : 2,
				x: i < 15 ? 0 : -320,
				y: i < 15 ? 0 : -180,
			})),
		},
		bg,
		atlas,
	);
	color(animated(0, 320, 180), 1, "pointer over clip");
	color(animated(15, 320, 180), 0, "pointer hidden");
	color(animated(0, 12, 12), 1, "wallpaper top");
	assert(animated(0, 12, 347)[0] > 180 && animated(0, 12, 347)[1] > 180, "wallpaper bottom");
	color(animated(29, 12, 12), 0, "zoom fills frame");
	assert(
		animated(0, 540, 180).every((v) => v > 210),
		"white stripe survives without crop",
	);

	// Alternating two-pixel chroma bands expose a second chroma low-pass
	// filter that can wash out small colored text in screen recordings.
	const stripes = file("stripes.mp4");
	convert(
		"-f",
		"lavfi",
		"-i",
		"nullsrc=s=640x360:r=30:d=1,geq=lum=128:cb='if(mod(X,2),177,78)':cr=128",
		"-pix_fmt",
		"yuv420p",
		"-c:v",
		"libx264",
		"-preset",
		"ultrafast",
		"-crf",
		"1",
		"-colorspace",
		"bt709",
		"-color_primaries",
		"bt709",
		"-color_trc",
		"bt709",
		stripes,
	);
	const identity = {
		...scene,
		contentWidth: 640,
		contentHeight: 360,
		offsetX: 0,
		offsetY: 0,
		borderRadius: 0,
		bitrate: 20_000_000,
	};
	const run = (source, name, params = identity) =>
		spawnSync(helper, [source, file(name + ".mp4"), "", ""], {
			input: JSON.stringify(params),
			encoding: "utf8",
			timeout: 15000,
		});
	const fractional = run(media, "thirty-one", { ...identity, durationSec: 31 / 30 });
	assert.equal(fractional.status, 0, fractional.stderr);
	assert.equal(fractional.stdout.trim().split("\n").at(-1), "31");
	const silent = await readFile(file("thirty-one.mp4"));
	assert(
		silent.indexOf("moov") >= 0 && silent.indexOf("moov") < silent.indexOf("mdat"),
		"Silent videos need fast start",
	);
	const striped = run(stripes, "encoded-stripes");
	assert.equal(striped.status, 0, striped.stderr);
	const contrast = (source) => {
		const raw = convert(
			"-i",
			source,
			"-frames:v",
			"1",
			"-pix_fmt",
			"yuv420p",
			"-f",
			"rawvideo",
			"-",
		);
		const middle = 640 * 360 + 320 * 90 + 160;
		return Math.abs(raw[middle] - raw[middle + 1]);
	};
	assert(
		contrast(file("encoded-stripes.mp4")) > 0.85 * contrast(stripes),
		"Chroma contrast must be retained",
	);
	// Compare the Metal shutter against an independent screen-space
	// reconstruction. A fixed high bitrate here isolates filtering from the
	// bitrate allocation of two different H.264 encoders on a dense grid.
	const grid = file("grid.mp4");
	convert(
		"-f",
		"lavfi",
		"-i",
		"color=white:size=640x360:rate=30:duration=1,drawgrid=width=23:height=21:thickness=5:color=black",
		"-pix_fmt",
		"yuv420p",
		"-c:v",
		"libx264",
		"-crf",
		"1",
		"-bsf:v",
		"h264_metadata=colour_primaries=1:transfer_characteristics=13:matrix_coefficients=1",
		grid,
	);
	const pan = [-23.10248, 9.1708, -2.31025, 0.91708, 7];
	const sequence = run(grid, "grid-motion", {
		...identity,
		bitrate: 80_000_000,
		zoomTelemetry: Array.from({ length: 30 }, (_, i) => ({
			timeMs: (i * 1000) / 30,
			x: -246.81,
			y: -206.844,
			scale: 1.8,
			...(i % 2 ? { pan } : {}),
		})),
	});
	assert.equal(sequence.status, 0, sequence.stderr);
	const frames = convert(
		"-i",
		file("grid-motion.mp4"),
		"-pix_fmt",
		"yuv420p",
		"-f",
		"rawvideo",
		"-",
	);
	const bytesPerFrame = 640 * 360 * 1.5;
	assert.equal(frames.length, 30 * bytesPerFrame);
	const sample = (x, y) => {
		const i = Math.floor(y) * 640 + Math.floor(x);
		const fx = x - Math.floor(x),
			fy = y - Math.floor(y);
		const row = (offset) => frames[offset] * (1 - fx) + frames[offset + 1] * fx;
		return row(i) * (1 - fy) + row(i + 640) * fy;
	};
	let sum = 0,
		count = 0;
	const [dx, dy, sx, sy, pairs] = pan;
	for (let y = 60; y < 300; y += 3)
		for (let x = 65; x < 575; x += 3) {
			let weighted = 0,
				total = 0;
			for (let i = 0; i < pairs; i++) {
				const t = ((i + 0.5) * 2.5) / pairs,
					weight = Math.exp(-0.5 * t * t);
				weighted +=
					weight *
					(sample(x + sx + dx * t, y + sy + dy * t) +
						sample(x + sx - dx * t, y + sy - dy * t));
				total += 2 * weight;
			}
			for (const frame of [1, 7, 15, 29]) {
				sum += (weighted / total - frames[frame * bytesPerFrame + y * 640 + x]) ** 2;
				count++;
			}
		}
	const rmse = Math.sqrt(sum / count);
	console.log("Dense grid pan, luma RMSE", rmse);
	assert(rmse < 4, "Grid motion no longer matches screen-space samples");
	// Vertical movement has no horizontal component. Horizontal movement
	// should blur the alternating columns and proves the shutter is active.
	for (const [name, shutter, sharp] of [
		["vertical", { pan: [0, 0.625, 0, 0.0625, 7] }, true],
		["near-center", { radial: [320, 180, 0.000101] }, true],
		["horizontal", { pan: [3.125, 0, 0.3125, 0, 7] }, false],
	]) {
		const result = run(stripes, name, {
			...identity,
			zoomTelemetry: Array.from({ length: 30 }, (_, i) => ({
				timeMs: (i * 1000) / 30,
				x: 0,
				y: 0,
				scale: 1,
				...shutter,
			})),
		});
		assert.equal(result.status, 0, result.stderr);
		const ratio = contrast(file(name + ".mp4")) / contrast(stripes);
		assert(sharp ? ratio > 0.85 : ratio < 0.3, name + " chroma contrast ratio " + ratio);
	}
	for (const [name, primaries, transfer] of [
		["p3", 12, 1],
		["srgb", 1, 13],
	]) {
		const tagged = file(name + ".mp4");
		convert(
			"-i",
			stripes,
			"-c:v",
			"copy",
			"-bsf:v",
			"h264_metadata=colour_primaries=" +
				primaries +
				":transfer_characteristics=" +
				transfer +
				":matrix_coefficients=1",
			tagged,
		);
		const result = run(tagged, name + "-output");
		if (name === "p3" || Number.parseInt(os.release(), 10) < 24) {
			assert.equal(result.status, 1, "Unsupported gamut or transfer function must fall back");
		} else {
			assert.equal(result.status, 0, result.stderr);
			const trc = execFileSync(
				ffmpeg + ".ffprobe",
				[
					"-v",
					"error",
					"-show_entries",
					"stream=color_transfer",
					"-of",
					"csv=p=0",
					file(name + "-output.mp4"),
				],
				{ encoding: "utf8" },
			);
			assert.equal(trc.trim(), "iec61966-2-1");
		}
	}
	const gray = run(stripes, "gray", { ...scene, backgroundColor: "#808080", shadowIntensity: 0 });
	assert.equal(gray.status, 0, gray.stderr);
	const grayYuv = convert(
		"-i",
		file("gray.mp4"),
		"-frames:v",
		"1",
		"-pix_fmt",
		"yuv420p",
		"-f",
		"rawvideo",
		"-",
	);
	// CSS sRGB 128 converts to Y' ~115 when encoded with limited-range Rec.709.
	assert(
		Math.abs(grayYuv[0] - 115) <= 4,
		"Wrong transfer function for CSS background: " + grayYuv[0],
	);
	const edge = file("edge.mp4");
	convert(
		"-f",
		"lavfi",
		"-i",
		"color=black:s=640x360:r=30:d=1,drawbox=x=0:y=0:w=160:h=360:color=white:t=fill",
		"-c:v",
		"libx264",
		"-crf",
		"1",
		"-pix_fmt",
		"yuv420p",
		edge,
	);
	const crop = run(edge, "crop", {
		...identity,
		sourceCropX: 160,
		sourceCropY: 0,
		sourceCropWidth: 32,
		sourceCropHeight: 360,
	});
	assert.equal(crop.status, 0, crop.stderr);
	const yPlane = convert(
		"-i",
		file("crop.mp4"),
		"-frames:v",
		"1",
		"-pix_fmt",
		"yuv420p",
		"-f",
		"rawvideo",
		"-",
	);
	assert(yPlane[180 * 640] < 25, "Bilinear filtering must not read the excluded white edge");
	const micros = file("microseconds.mp4");
	convert(
		"-f",
		"lavfi",
		"-i",
		"color=red:s=640x360:r=30:d=1",
		"-vf",
		"drawbox=c=blue:t=fill:enable='eq(mod(n,3),2)'",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		"-video_track_timescale",
		"1000000",
		"-bsf:v",
		"h264_metadata=colour_primaries=1:transfer_characteristics=13:matrix_coefficients=1",
		micros,
	);
	const alternating = run(micros, "alternating");
	assert.equal(alternating.status, 0, alternating.stderr);
	const rgb = convert(
		"-i",
		file("alternating.mp4"),
		"-vf",
		"scale=32:18",
		"-pix_fmt",
		"rgb24",
		"-f",
		"rawvideo",
		"-",
	);
	assert.equal(rgb.length, 30 * 32 * 18 * 3);
	for (let i = 0; i < 30; i++)
		assert(
			rgb[i * 32 * 18 * 3 + (i % 3 === 2 ? 2 : 0)] > 200,
			"Wrong frame selected at index " + i,
		);
	const original = await readFile(media);
	const invalid = [
		{ width: 999 },
		{ extraOverlay: true },
		{ durationSec: 3 },
		{ durationSec: 2.016, frameRate: 24 },
		{
			durationSec: 0.1,
			frameRate: 1,
			timelineSegments: [
				{
					sourceStartMs: 0,
					sourceEndMs: 10000,
					speed: 100,
					outputStartMs: 0,
					outputEndMs: 100,
				},
			],
		},
	];
	for (const [i, overrides] of invalid.entries()) {
		const failure = spawnSync(helper, [media, file("bad-" + i + ".mp4"), "", ""], {
			input: JSON.stringify({ ...scene, ...overrides }),
			timeout: 15000,
			encoding: "utf8",
		});
		assert.equal(failure.status, 1, failure.stderr);
	}
	assert.deepEqual(await readFile(media), original);
	console.log(
		"PASS · Rust/Metal H.264, progress, timestamps, crop, cut, speed, background, corners, shadow, cursor, zoom, chroma contrast, sRGB, gamut and invalid requests",
	);
} finally {
	await rm(dir, { recursive: true, force: true });
}
