import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { convert, renderFixture, size } from "./metal-export-fixture.mjs";

if (process.platform !== "darwin" || process.arch !== "arm64") {
	console.log("SKIP · Apple Silicon required");
	process.exit(0);
}
const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), "jshow-caption-metal-"));
const source = path.join(dir, "recordings", "sample.mp4");
const project = path.join(dir, "한글 자막.jshow");
const render = (mode, variant) => renderFixture({ dir, project, source }, mode, variant);

// Gray footage isolates the caption. A whole-frame score can hide a dropped
// word. Compare foreground masks and contrast on every single output frame.
const cues = [
	{
		id: "intro",
		text: "안녕하세요 jshow",
		startMs: 1200,
		endMs: 2200,
		exactTiming: true,
		words: [
			{ text: "안녕하세요", startMs: 1200, endMs: 1600 },
			{ text: "jshow", startMs: 1600, endMs: 2000, leadingSpace: true },
		],
	},
	{
		id: "before",
		text: "남겨 둘 자막\n두 번째 줄",
		startMs: 2300,
		endMs: 3000,
		exactTiming: true,
	},
	{ id: "removed", text: "잘려야 하는 부분", startMs: 3000, endMs: 4800, exactTiming: true },
	{
		id: "after",
		text: "빠르게 재생",
		startMs: 5000,
		endMs: 6800,
		exactTiming: true,
		words: [
			{ text: "빠르게", startMs: 5000, endMs: 5800 },
			{ text: "재생", startMs: 5800, endMs: 6700, leadingSpace: true },
		],
	},
	{ id: "end", text: "기록을 마칩니다", startMs: 7000, endMs: 8400, exactTiming: true },
];
const editor = {
	wallpaper: "#808080",
	padding: 0,
	borderRadius: 0,
	shadowIntensity: 0,
	showCursor: false,
	zoomMotionBlur: 0.35,
	zoomRegions: [
		{
			id: "zoom",
			startMs: 600,
			endMs: 3200,
			mode: "manual",
			depth: 3,
			focus: { cx: 0.35, cy: 0.4 },
		},
	],
	clipRegions: [
		{ id: "one", startMs: 0, endMs: 2000, sourceStartMs: 1000, speed: 1 },
		{ id: "two", startMs: 2000, endMs: 4000, sourceStartMs: 5000, speed: 2 },
	],
	autoCaptions: cues,
};
async function save(settings, autoCaptions = cues, overrides = {}) {
	await writeFile(
		project,
		JSON.stringify({
			version: 2,
			videoPath: source,
			editor: {
				...editor,
				...overrides,
				autoCaptionSettings: {
					enabled: true,
					maxRows: 2,
					fontSize: 56,
					horizontalPosition: 30,
					bottomOffset: 8,
					...settings,
				},
				autoCaptions,
			},
		}),
	);
}
function stats(bytes, index) {
	const pixels = bytes.subarray(index * size, (index + 1) * size);
	const bg = pixels[0];
	let n = 0,
		x = 0,
		y = 0,
		contrast = 0;
	for (let i = 0; i < size; i++) {
		const delta = Math.abs(pixels[i] - bg);
		if (delta <= 5) continue;
		n++;
		x += delta * (i % 640);
		y += delta * Math.floor(i / 640);
		contrast += delta;
	}
	return { n, x: x / contrast, y: y / contrast, contrast, pixels, bg };
}

// At pop-in the expected opacity is only 35%. Hard foreground thresholds
// flip many edge pixels for a 2–3 level codec difference. Compare *signed*
// foreground luminance, integrated contrast and the contrast-weighted center.
function compare(reference, native, style) {
	let maxDistance = 0,
		minimumSimilarity = 1,
		active = 0,
		empty = 0,
		minContrast = 1;
	const mismatches = [];
	for (let i = 0; i < 120; i++) {
		const a = stats(reference, i),
			b = stats(native, i);
		const sourceMs = i < 60 ? 1000 + (1000 * i) / 30 : 5000 + (2000 * (i - 60)) / 30;
		const inCue = cues.some((c) => sourceMs >= c.startMs && sourceMs < c.endMs);
		if (!inCue) {
			assert(
				a.contrast < 100 && b.contrast < 100,
				"Non-empty gap " + JSON.stringify({ i, sourceMs, a: a.contrast, b: b.contrast }),
			);
			empty++;
			continue;
		}
		if (a.contrast < 100 && b.contrast < 100) continue;
		active++;
		const distance = Math.hypot(a.x - b.x, a.y - b.y);
		let dot = 0,
			sumA = 0,
			sumB = 0;
		for (let k = 0; k < size; k++) {
			const x = a.pixels[k] - a.bg,
				y = b.pixels[k] - b.bg;
			if (Math.abs(x) <= 5 && Math.abs(y) <= 5) continue;
			dot += x * y;
			sumA += x * x;
			sumB += y * y;
		}
		const similarity = dot / Math.sqrt(sumA * sumB),
			ratio = Math.min(a.contrast, b.contrast) / Math.max(a.contrast, b.contrast);
		maxDistance = Math.max(maxDistance, distance);
		minimumSimilarity = Math.min(minimumSimilarity, similarity);
		minContrast = Math.min(minContrast, ratio);
		if (!(distance <= 2 && similarity > 0.97 && ratio > 0.9))
			mismatches.push({
				i,
				sourceMs,
				distance,
				similarity,
				ratio,
				left: a.contrast,
				right: b.contrast,
			});
	}
	console.log(style, {
		active,
		empty,
		minimumSimilarity,
		maxDistance,
		minContrast,
		mismatches: mismatches.slice(0, 5),
	});
	assert(active === 99 && empty === 21, "Expected visible captions and exact silent gaps");
	assert.equal(mismatches.length, 0, style + " changed the caption mask");
}

try {
	await mkdir(path.dirname(source));
	await writeFile(
		path.join(dir, "app-settings.json"),
		JSON.stringify({ "jshow.locale": "ko", "jshow.checkUpdates": false }),
	);
	convert(
		"-f",
		"lavfi",
		"-i",
		"color=gray:s=1280x720:r=30:d=10",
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
	for (const [style, animationStyle] of [
		["tiktok", "none"],
		["reveal", "fade"],
		["aliAbdaal", "pop"],
	]) {
		await save({ style, animationStyle });
		const stream = await render("stream", style),
			metal = await render("metal", style);
		compare(stream, metal, style);
	}
	const dense = Array.from({ length: 120 }, (_, i) => {
		const startMs =
			i < 60 ? 1000 + Math.floor((i * 1000) / 30) : 5000 + Math.floor(((i - 60) * 2000) / 30);
		return {
			id: "dense-" + i,
			startMs,
			endMs: startMs + (i < 60 ? 32 : 65),
			exactTiming: true,
			text: [
				"첫 번째 자막입니다",
				"두 번째 자막입니다",
				"세 번째 자막입니다",
				"마지막 자막 " + i,
			].join("\n"),
		};
	});
	await save(
		{ style: "classic", fontSize: 72, maxRows: 4, maxWidth: 90, animationStyle: "none" },
		dense,
	);
	const fallback = await render("fallback", "large");
	for (const i of [0, 15, 59, 60, 100, 119])
		assert(stats(fallback, i).n > 1000, "Lost captions on fallback at frame " + i);
	await checkColorAndTime();
	console.log(
		"PASS · Korean captions, word timing, trim, speed change, exact gaps, zoom and oversized fallback",
	);
} finally {
	await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}

// A 22 ms cue at 0.75× speed can only appear on frame 10. An exact cut at
// 8.3s belongs to the second source range starting on frame 249, not 250.
async function checkColorAndTime() {
	const clipRegions = [
		{ id: "short", startMs: 0, endMs: 296, sourceStartMs: 0, speed: 0.25 },
		{ id: "slow", startMs: 296, endMs: 8300, sourceStartMs: 100, speed: 0.75 },
		{ id: "last", startMs: 8300, endMs: 9300, sourceStartMs: 9000, speed: 1 },
	];
	const captions = [
		{ id: "one", text: "한 프레임", startMs: 128, endMs: 150, exactTiming: true },
		{
			id: "two",
			text: "한글 자막",
			startMs: 1400,
			endMs: 2600,
			exactTiming: true,
			words: [
				{ text: "한글", startMs: 1400, endMs: 2000 },
				{ text: "자막", startMs: 2000, endMs: 2600, leadingSpace: true },
			],
		},
		{ id: "three", text: "새 장면", startMs: 9000, endMs: 9300, exactTiming: true },
	];
	await save(
		{
			style: "tiktok",
			animationStyle: "none",
			fontSize: 72,
			horizontalPosition: 50,
			bottomOffset: 10,
			backgroundOpacity: 0.55,
		},
		captions,
		{ clipRegions, zoomRegions: [], showCursor: true },
	);
	await writeFile(
		source + ".cursor.json",
		JSON.stringify({
			version: 1,
			samples: Array.from({ length: 501 }, (_, i) => ({
				timeMs: i * 20,
				cx: 0.5,
				cy: 0.86,
				cursorType: "arrow",
				cursorVisible: i >= 60 && i <= 131,
				interactionType: "move",
			})),
		}),
	);
	const sampleFrames = [9, 10, 11, 75, 90, 110, 248, 249, 250, 258, 259];
	const fixture = { dir, project, source, sampleFrames, frames: 279 };
	for (const [transfer, tag] of [
		["srgb", 13],
		["bt709", 1],
	]) {
		convert(
			"-y",
			"-f",
			"lavfi",
			"-i",
			"color=0x225e8c:s=1280x720:r=30:d=10",
			"-vf",
			"drawbox=color=0x296bcf:t=fill:enable='gte(t,9)'",
			"-c:v",
			"libx264",
			"-crf",
			"12",
			"-preset",
			"ultrafast",
			"-bsf:v",
			"h264_metadata=colour_primaries=1:transfer_characteristics=" +
				tag +
				":matrix_coefficients=1",
			source,
		);
		let baseline;
		for (const mode of ["stream", "metal"]) {
			const rendered = await renderFixture(fixture, mode, transfer);
			const data = sampleFrames.map((index, j) => {
				let bright = 0,
					shaded = 0,
					gold = 0,
					x = 0,
					rSum = 0,
					gSum = 0,
					bSum = 0;
				const image = rendered.subarray(j * 3 * size, (j + 1) * 3 * size);
				for (let i = 0; i < size; i++) {
					const r = image[i * 3],
						g = image[i * 3 + 1],
						b = image[i * 3 + 2];
					if (r > 155 && g > 155 && b > 155) bright++;
					if (b < image[2] - 35 && r < image[0]) shaded++;
					if (r > 155 && g > 130 && b < 105 && r - b > 75) {
						gold++;
						x += i % 640;
						rSum += r;
						gSum += g;
						bSum += b;
					}
				}
				return {
					index,
					background: image[2],
					bright,
					shaded,
					gold,
					x: x / gold,
					rgb: [rSum / gold, gSum / gold, bSum / gold].map(Math.round),
				};
			});
			const byFrame = new Map(data.map((row) => [row.index, row]));
			for (const i of [9, 11, 248, 258, 259]) {
				const row = byFrame.get(i);
				assert(row.bright < 10 && row.shaded < 10, "Incorrect caption at " + i);
			}
			for (const i of [10, 249, 250]) {
				const row = byFrame.get(i);
				assert(row.bright > 200 && row.shaded > 2000, "Missing caption at " + i);
			}
			assert(
				byFrame.get(249).background > byFrame.get(248).background + 35,
				"The source changed on the wrong frame",
			);
			const highlights = [byFrame.get(75), byFrame.get(90)];
			assert(highlights[0].x < 310 && highlights[1].x > 330, "Emphasis did not move");
			assert(
				byFrame.get(110).gold === 0 && byFrame.get(110).bright > 15,
				"Expected only the cursor",
			);
			for (const [i, row] of highlights.entries()) {
				assert(row.shaded > 2000 && row.gold > 500, "Expected gold over translucent blue");
				assert(
					row.rgb[0] > 220 && row.rgb[1] > 195 && row.rgb[2] < 38,
					"Unexpected highlight color",
				);
				if (baseline) {
					assert(Math.abs(row.x - baseline[i].x) < 1.5);
					assert(Math.abs(row.gold / baseline[i].gold - 1) < 0.1);
					for (let ch = 0; ch < 3; ch++)
						assert(Math.abs(row.rgb[ch] - baseline[i].rgb[ch]) <= 8);
				}
			}
			baseline = highlights;
			console.log(
				transfer,
				mode,
				"frame 10, cut at 249 and highlighted words",
				highlights.map((h) => [h.x, ...h.rgb]),
			);
		}
	}
}
