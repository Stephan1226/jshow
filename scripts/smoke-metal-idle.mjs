import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { convert, renderFixture, size } from "./metal-export-fixture.mjs";

if (process.platform !== "darwin" || process.arch !== "arm64") {
	console.log("SKIP · Apple Silicon required");
	process.exit(0);
}
const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), "jshow-idle-"));
const source = path.join(dir, "recordings", "reappear.mp4"),
	project = path.join(dir, "idle.jshow");
// Use the cursor's contrast against gray to measure its center, spread,
// peak and energy, without assuming a particular shape or body color.
function signal(bytes, index) {
	const frame = bytes.subarray(index * size, (index + 1) * size),
		base = frame[0];
	let weight = 0,
		x = 0,
		y = 0,
		r2 = 0,
		peak = 0,
		e = 0;
	for (let i = 0; i < size; i++) {
		const d = Math.abs(frame[i] - base);
		if (d <= 4) continue;
		peak = Math.max(peak, d);
		weight += d;
		e += d * d;
		const px = i % 640,
			py = Math.floor(i / 640);
		x += d * px;
		y += d * py;
		r2 += d * (px * px + py * py);
	}
	x /= weight;
	y /= weight;
	return {
		weight,
		peak,
		x,
		y,
		r: Math.sqrt(Math.max(0, r2 / weight - x * x - y * y)),
		e: Math.sqrt(e),
	};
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
		"color=gray:s=1280x720:r=30:d=4",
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
		timeMs: i * 10,
		cx: i <= 240 ? 0.5 : 0.5 + 0.09 * Math.sin((i - 240) / 19),
		cy: i <= 240 ? 0.5 : 0.5 + 0.085 * Math.sin((i - 240) / 23),
		cursorType: "arrow",
		interactionType: "move",
	}));
	await writeFile(source + ".cursor.json", JSON.stringify({ version: 1, samples }));
	for (const variant of ["tahoe", "windows11", "dot", "zoom"]) {
		const zoom = variant === "zoom";
		const editor = {
			wallpaper: "#808080",
			padding: 0,
			borderRadius: 0,
			shadowIntensity: 0,
			showCursor: true,
			cursorStyle: zoom ? "tahoe" : variant,
			cursorSize: 2.6,
			cursorZoomScaling: 0.6,
			zoomMotionBlur: 0.35,
			cursorMotionBlur: 0.5,
			zoomRegions: zoom
				? [
						{
							id: "zoom",
							mode: "manual",
							depth: 3,
							startMs: 0,
							endMs: 3500,
							focus: { cx: 0.5, cy: 0.5 },
						},
					]
				: [],
		};
		await writeFile(project, JSON.stringify({ version: 2, videoPath: source, editor }));
		const stream = await renderFixture({ dir, source, project }, "stream", variant),
			metal = await renderFixture({ dir, source, project }, "metal", variant);
		const base = signal(stream, 1).e;
		assert(base > 400, "The stream must contain a visible cursor");
		let visible = 0,
			hidden = 0,
			maxDistance = 0,
			maxSpread = 0,
			maxEnergy = 0,
			maxPeak = 0;
		for (let i = 0; i < 120; i++) {
			const a = signal(stream, i),
				b = signal(metal, i);
			if (i >= 24 && i <= 72) {
				assert(a.peak < 6 && b.peak < 6, "Ghost pointer during the pause at frame " + i);
				hidden++;
				continue;
			}
			maxEnergy = Math.max(maxEnergy, Math.abs(a.e - b.e) / base);
			maxPeak = Math.max(maxPeak, Math.abs(a.peak - b.peak));
			// Faint codec residue cannot provide a reliable center or radius.
			if (a.e < 0.1 * base && b.e < 0.1 * base) continue;
			visible++;
			maxDistance = Math.max(maxDistance, Math.hypot(a.x - b.x, a.y - b.y));
			maxSpread = Math.max(maxSpread, Math.abs(a.r - b.r));
		}
		console.log({ variant, visible, hidden, maxDistance, maxSpread, maxEnergy, maxPeak });
		assert(visible >= 63 && hidden === 49);
		assert(maxDistance < 1.6 && maxSpread < 1.6);
		assert(maxEnergy < 0.13 && maxPeak <= 16);
		for (const data of [stream, metal]) {
			const fading = signal(data, 19).e,
				returned = signal(data, 78).e;
			assert(
				fading > 0.1 * base && fading < 0.7 * base && returned > 0.55 * base,
				"Missing fade or failed wake-up",
			);
		}
	}
	console.log(
		"PASS · Cursor fade, full pause and wake-up including zoom, shadow and motion blur",
	);
} finally {
	await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
