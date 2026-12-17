// Exercise the actual Apple decoder, Metal pipelines and H.264 encoder without
// using the user's recording permissions or any personal media.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { fixtureFfmpeg as ffmpeg } from "./fixtures/environment.mjs";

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
function render(name, overrides = {}, image = "", pointer = "", captions) {
	const dest = file(name + ".mp4");
	const params = { ...scene, ...overrides };
	const args = [media, dest, image, pointer];
	if (captions) args.push(captions);
	const progress = execFileSync(helper, args, {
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
	// Neither the 642×362 output nor its 321×181 chroma plane tiles
	// evenly. Verify the right/bottom edge after a real encode/decode.
	const corner = render("partial-groups", {
		width: 642,
		height: 362,
		durationSec: 0.2,
		offsetX: 0,
		offsetY: 0,
		contentWidth: 320,
		contentHeight: 362,
		// A stationary shutter exercises prepareLuma through the last
		// output row without blurring the reference colors.
		zoomTelemetry: Array.from({ length: 6 }, (_, i) => ({
			timeMs: (i * 1000) / 30,
			x: 0,
			y: 0,
			scale: 1,
			pan: [0, 0, 0, 0, 1],
		})),
		shadowIntensity: 0,
		borderRadius: 0,
	});
	color(corner(0, 128, 64), 0, "video in first groups");
	color(corner(5, 128, 361), 0, "last camera luma row");
	assert(
		corner(5, 280, 361).every((channel) => channel > 220),
		"white marker on last row",
	);
	color(corner(5, 641, 361), 1, "last chroma block");
	console.log("PASS · Nonaligned luma and chroma edges at 642×362");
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
	// At fixed opacity a blurred green square should spill outside its
	// geometric edge and soften just inside it. Verify the sharp path too.
	const stationary = render(
		"idle-fade",
		{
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
			cursorTelemetry: [0, 10, 0].map((idleBlur, i) => ({
				timeMs: i * 300,
				cx: 0.5,
				cy: 0.5,
				pose: {
					height: 40,
					rotation: 0,
					alpha: 0.75,
					shadowAlpha: 0,
					shadowY: 0,
					shadowBlur: 0,
					idleBlur,
					blur: [0, 0, 0, 0, 0],
				},
			})),
		},
		bg,
		atlas,
	);
	for (const sharp of [3, 22]) {
		assert(stationary(sharp, 336, 180)[1] - stationary(12, 336, 180)[1] > 30);
		assert(stationary(12, 344, 180)[1] - stationary(sharp, 344, 180)[1] > 30);
		assert(Math.abs(stationary(12, 320, 180)[1] - stationary(sharp, 320, 180)[1]) < 12);
	}
	console.log("PASS · Idle pointer edge softening at constant opacity, then sharp again");
	color(animated(0, 320, 180), 1, "pointer over clip");
	color(animated(15, 320, 180), 0, "pointer hidden");
	color(animated(0, 12, 12), 1, "wallpaper top");
	assert(animated(0, 12, 347)[0] > 180 && animated(0, 12, 347)[1] > 180, "wallpaper bottom");
	color(animated(29, 12, 12), 0, "zoom fills frame");
	assert(
		animated(0, 540, 180).every((v) => v > 210),
		"white stripe survives without crop",
	);

	// A 2×2 RGBA atlas stands in for shaped text. The first row is
	// opaque blue/green. The second has half-opacity and transparent blue.
	const subtitle = file("captions.rgba.z");
	const rgba = Buffer.alloc(128 * 64 * 4);
	for (let y = 0; y < 64; y++) {
		for (let x = 0; x < 128; x++) {
			const i = (y * 128 + x) * 4;
			rgba[i + (x < 64 || y >= 32 ? 2 : 1)] = 255;
			rgba[i + 3] = y < 32 ? 255 : x < 64 ? 128 : 0;
		}
	}
	function pack(w, h, bytes) {
		const header = Buffer.alloc(8);
		header.writeUInt32BE(w, 0);
		header.writeUInt32BE(h, 4);
		return deflateSync(Buffer.concat([header, bytes]));
	}
	const packed = pack(128, 64, rgba);
	await writeFile(subtitle, packed);
	const blue = [0, 0, 64, 32],
		green = [64, 0, 64, 32];
	const span = (firstFrame, endFrame, rect, centerX, centerY, scale = 1, opacity = 1) => ({
		firstFrame,
		endFrame,
		rect,
		centerX,
		centerY,
		scale,
		opacity,
	});
	const captionTrack = {
		width: 128,
		height: 64,
		spans: [
			span(2, 5, blue, 320, 180),
			span(5, 8, green, 260, 220, 2),
			span(10, 12, blue, 260, 220, 1, 0.5),
			span(13, 18, green, 222, 210),
			span(20, 23, [0, 32, 64, 32], 260, 220),
			span(24, 29, [64, 32, 64, 32], 260, 220),
		],
	};
	const layered = render(
		"layers",
		{
			captionTrack,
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
				{ timeMs: 200, cx: 0.5, cy: 0.5, visible: false },
			],
			zoomTelemetry: Array.from({ length: 30 }, (_, i) => ({
				timeMs: (i * 1000) / 30,
				scale: i < 15 ? 1 : 2,
				x: i < 15 ? 0 : -320,
				y: i < 15 ? 0 : -180,
			})),
		},
		"",
		atlas,
		subtitle,
	);
	color(layered(1, 320, 180), 1, "cursor before captions");
	for (const f of [2, 3, 4]) color(layered(f, 320, 180), 2, "caption over cursor at " + f);
	color(layered(5, 210, 220), 1, "scaled sprite at exact cut");
	color(layered(7, 335, 220), 0, "outside scaled caption");
	color(layered(8, 260, 220), 0, "gap after caption");
	for (const f of [13, 14, 15, 16, 17])
		color(layered(f, 222, 210), 1, "caption stays anchored through zoom at " + f);
	for (const f of [10, 11, 20, 21, 22]) {
		const [r, g, b] = layered(f, 260, 220);
		assert(
			r > 100 && r < 150 && g < 24 && b > 100 && b < 150,
			"pose or atlas alpha applied incorrectly: " + [r, g, b],
		);
	}
	for (const f of [18, 19, 23, 24, 28, 29])
		color(layered(f, 260, 220), 0, "transparent or absent caption at " + f);
	// A one-texel white sprite is surrounded by black on all sides.
	// Without per-sprite clamping its first and last pixels turn gray at 8×.
	const mono = Buffer.alloc(3 * 3 * 4);
	for (let i = 3; i < mono.length; i += 4) mono[i] = 255;
	mono.fill(255, 16, 20);
	const edgeTexture = file("edge.rgba.z");
	await writeFile(edgeTexture, pack(3, 3, mono));
	const edges = render(
		"edges",
		{ captionTrack: { width: 3, height: 3, spans: [span(0, 30, [1, 1, 1, 1], 320, 180, 8)] } },
		"",
		"",
		edgeTexture,
	);
	for (const x of [316, 323]) {
		for (const y of [176, 183]) {
			const corner = edges(1, x, y);
			assert(
				corner.every((value) => value > 210),
				"Adjacent atlas cell bled into magnified sprite: " + corner,
			);
		}
	}
	const badTexture = file("invalid.rgba.z");
	const corrupted = Buffer.from(packed);
	corrupted[corrupted.length - 1] ^= 1;
	for (const [i, bytes] of [
		packed.subarray(0, -1),
		corrupted,
		Buffer.concat([packed, Buffer.from([0])]),
		pack(64, 128, rgba),
		pack(128, 64, rgba.subarray(0, -1)),
		pack(128, 64, Buffer.concat([rgba, Buffer.from([0])])),
		await readFile(atlas),
	].entries()) {
		await writeFile(badTexture, bytes);
		const error = spawnSync(
			helper,
			[media, file("damaged-" + i + ".mp4"), "", "", badTexture],
			{ input: JSON.stringify({ ...scene, captionTrack }), encoding: "utf8", timeout: 15000 },
		);
		assert.equal(error.status, 1);
		assert.match(error.stderr, /Corrupt or mismatched caption texture/);
	}
	for (const [i, [request, texture]] of [
		[scene, subtitle],
		[{ ...scene, captionTrack }, ""],
	].entries()) {
		const error = spawnSync(helper, [media, file("unpaired-" + i + ".mp4"), "", "", texture], {
			input: JSON.stringify(request),
			encoding: "utf8",
			timeout: 15000,
		});
		assert.equal(error.status, 1);
		assert.match(error.stderr, /Caption plan and atlas must be supplied together/);
	}
	console.log(
		"PASS · captions over cursor, exact cuts, gaps, zoom, opaque and translucent sprites, invalid textures",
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
	// Test against the clean 4:2:0 path, not only uniform red frames.
	for (const opacity of [0.001, 0.5, 1]) {
		const dest = file("opacity-" + opacity + ".mp4");
		execFileSync(helper, [stripes, dest, "", "", subtitle], {
			input: JSON.stringify({
				...identity,
				captionTrack: {
					width: 128,
					height: 64,
					spans: [span(0, 30, blue, 320, 180, 1, opacity)],
				},
			}),
			timeout: 15000,
		});
		const ratio = contrast(dest) / contrast(file("encoded-stripes.mp4"));
		console.log("Caption opacity", opacity, "underlying chroma contrast", ratio);
		assert(
			Math.abs(ratio - (1 - opacity)) < 0.07,
			"Caption transition changed the underlying chroma",
		);
	}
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
	// A 0.4 µs blue sample and the end of the track round to the same
	// microsecond. Frame 2 of the 67 ms editor clip still needs that sample.
	const fineClock = file("fine-clock.mp4");
	const briefBlue = file("brief-blue.mp4");
	convert(
		"-f",
		"lavfi",
		"-i",
		"color=red:s=320x180:r=10000/333,drawbox=c=blue:t=fill:enable='eq(n,2)'",
		"-frames:v",
		"3",
		"-c:v",
		"libx264",
		"-preset",
		"ultrafast",
		"-pix_fmt",
		"yuv420p",
		"-bsf:v",
		"h264_metadata=colour_primaries=1:transfer_characteristics=13:matrix_coefficients=1",
		"-video_track_timescale",
		"10000000",
		"-movie_timescale",
		"10000000",
		fineClock,
	);
	// Remux first so the bitstream filter sees ticks of the MP4 track.
	convert(
		"-i",
		fineClock,
		"-c:v",
		"copy",
		"-bsf:v",
		"setts=duration='if(eq(N,2),4,DURATION)'",
		"-video_track_timescale",
		"10000000",
		"-movie_timescale",
		"10000000",
		briefBlue,
	);
	const fineInfo = JSON.parse(
		execFileSync(
			ffmpeg + ".ffprobe",
			[
				"-v",
				"error",
				"-show_entries",
				"stream=time_base,duration_ts:packet=pts,duration",
				"-of",
				"json",
				briefBlue,
			],
			{ encoding: "utf8", timeout: 15000 },
		),
	);
	assert.equal(fineInfo.streams[0].time_base, "1/10000000");
	assert.equal(fineInfo.streams[0].duration_ts, 666004);
	assert.equal(fineInfo.packets[2].pts, 666000);
	assert.equal(fineInfo.packets[2].duration, 4);
	const held = run(briefBlue, "hold-last", {
		...identity,
		durationSec: 0.067,
		timelineSegments: [
			{ sourceStartMs: 0, sourceEndMs: 67, outputStartMs: 0, outputEndMs: 67, speed: 1 },
		],
	});
	assert.equal(held.status, 0, held.stderr);
	const finePixels = convert(
		"-i",
		file("hold-last.mp4"),
		"-vf",
		"scale=32:18",
		"-pix_fmt",
		"rgb24",
		"-f",
		"rawvideo",
		"-",
	);
	assert.equal(finePixels.length, 3 * 32 * 18 * 3);
	for (let i = 0; i < 3; ++i) {
		const pos = i * 32 * 18 * 3;
		color(
			Array.from(finePixels.subarray(pos, pos + 3)),
			i === 2 ? 2 : 0,
			"sub-microsecond tail frame " + i,
		);
	}
	console.log("PASS · The rendered 67 ms clip includes the last 0.4 µs of blue");
	// A late oversized cursor must be rejected before a single frame
	// is submitted or the writer has created an output file.
	const oversizedOutput = file("late-fade.mp4");
	const oversize = spawnSync(helper, [media, oversizedOutput, bg, atlas], {
		input: JSON.stringify({
			...scene,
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
				{
					timeMs: 966,
					cx: 0.5,
					cy: 0.5,
					pose: {
						height: 2800,
						rotation: 0,
						alpha: 0.5,
						shadowAlpha: 0,
						shadowY: 0,
						shadowBlur: 0,
						idleBlur: 35,
						blur: [0, 0, 0, 0, 0],
					},
				},
			],
		}),
		timeout: 15000,
		encoding: "utf8",
	});
	assert.equal(oversize.status, 1);
	assert.match(oversize.stderr, /Idle pointer texture exceeds 2048/);
	assert.equal(oversize.stdout.trim(), "");
	await assert.rejects(readFile(oversizedOutput), { code: "ENOENT" });
	console.log("PASS · Preflight rejects an oversized final fade before encoding");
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
