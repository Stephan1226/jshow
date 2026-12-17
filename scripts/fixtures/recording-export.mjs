import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "@playwright/test";

// Use the project the HUD just created, with the default cursor behavior
// and default export settings. Only the OS destination picker is replaced.
export async function exportRecordingWithCaptions({ editor, app, profile, file, ffmpeg }) {
	const before = await readFile(file);
	const editButton = (name) => editor.getByRole("button", { name, exact: true });
	await editor.getByRole("radio", { name: "Captions", exact: true }).click();
	await editButton("Edit & import captions").click();
	const captions = editor.getByRole("dialog", { name: "Edit & import captions" });
	const fixture =
		"1\n00:00:00,200 --> 00:00:00,950\n일시 정지 전\n\n2\n00:00:01,750 --> 00:00:02,300\n이어서 녹화\n";
	await captions.locator("input[type=file]").setInputFiles({
		name: "한글 자막.srt",
		mimeType: "application/x-subrip",
		buffer: Buffer.from(fixture),
	});
	await expect(captions.getByText("2 captions")).toBeVisible();
	await editButton("Apply").click();
	await expect(editor.locator('[data-variant="caption"]')).toHaveCount(2);
	const routes = [];
	async function save(name, withText) {
		const saved = path.join(profile, name + ".mp4");
		await app.evaluate(({ dialog }, dst) => {
			dialog.showSaveDialog = async () => ({ canceled: false, filePath: dst });
		}, saved);
		await editButton("Export").click();
		const burn = editor.getByRole("switch", { name: "Burn captions into video", exact: true });
		if (withText) {
			await expect(burn).toBeChecked();
			await expect(editor.locator("[data-caption-burn-warning]")).toBeInViewport({
				ratio: 1,
			});
		} else {
			await burn.press("Space");
			await expect(burn).not.toBeChecked();
			await expect(
				editor.getByRole("switch", { name: "Export captions file", exact: true }),
			).toBeChecked();
			await expect(editor.locator("[data-caption-burn-warning]")).toHaveCount(0);
		}
		await editButton("Export Video").click();
		const activity = editor.getByRole("region", { name: "Export", exact: true });
		await expect(activity.getByText("Export complete", { exact: true })).toBeVisible({
			timeout: 60000,
		});
		// Keep warnings visible. A persistent warning must never intercept
		// hover or the real close action on the completed export.
		const warnings = await editor
			.locator('[data-slot="toast"].toast--warning')
			.allTextContents();
		if (warnings.length) console.log("Export warnings", warnings);
		await activity.hover();
		await activity.getByRole("button", { name: "Close", exact: true }).click();
		await expect(activity).toHaveCount(0);
		const latest = async () => {
			const snapshot = await editor.evaluate(() => window.electronAPI.getExportDiagnostics());
			assert(snapshot.success);
			const prefix = "[export] rendered ";
			const entry = snapshot.logs.filter((line) => line.includes(prefix)).at(-1);
			return entry && JSON.parse(entry.split(prefix)[1]);
		};
		await expect
			.poll(async () => {
				const route = await latest();
				return !!route && !routes.some((r) => r.attempt === route.attempt);
			})
			.toBe(true);
		const route = await latest();
		if (process.arch === "arm64")
			assert.equal(route.encoderName, "rust-metal", route.nativeStaticLayoutSkipReason);
		routes.push(route);
		return saved;
	}
	const burned = await save("합성", true);
	const clean = await save("자막 분리", false);
	for (const ext of [".srt", ".vtt"]) {
		const body = await readFile(clean.replace(/\.mp4$/, ext), "utf8");
		assert(body.includes("일시 정지 전") && body.includes("이어서 녹화"));
		const stamp = ext === ".srt" ? "," : ".";
		for (const [a, b] of [
			["00:00:00#200", "00:00:00#950"],
			["00:00:01#750", "00:00:02#300"],
		]) {
			assert(body.includes(a.replace("#", stamp) + " --> " + b.replace("#", stamp)));
		}
	}
	function inspectVideo(file) {
		const {
			streams: [v],
		} = JSON.parse(
			execFileSync(
				ffmpeg + ".ffprobe",
				[
					"-v",
					"error",
					"-of",
					"json",
					"-show_entries",
					"stream=codec_name,width,height,duration,nb_frames,avg_frame_rate,color_transfer",
					file,
				],
				{ encoding: "utf8", timeout: 15000 },
			),
		);

		assert.equal(v.codec_name, "h264");
		return v;
	}
	const original = inspectVideo(file),
		first = inspectVideo(burned),
		second = inspectVideo(clean);
	assert(Math.abs(Number(original.duration) - Number(first.duration)) < 0.08);
	assert.equal(first.nb_frames, second.nb_frames);
	for (const v of [first, second]) {
		assert.equal(v.width, 1920);
		assert.equal(v.height, 1080);
		assert.equal(v.avg_frame_rate, "30/1");
	}
	for (const r of routes) assert.equal(r.frameCount, Number(first.nb_frames));
	const sample = (file, at) =>
		execFileSync(
			ffmpeg,
			[
				"-v",
				"error",
				"-ss",
				String(at),
				"-i",
				file,
				"-frames:v",
				"1",
				"-vf",
				"scale=640:360",
				"-pix_fmt",
				"rgb24",
				"-f",
				"rawvideo",
				"-",
			],
			{ timeout: 15000 },
		);
	// Each input column is a solid color. A vertical difference around
	// the cursor isolates it even when the moving white bar is underneath.
	for (const [label, output] of [
		["burned", burned],
		["clean", clean],
	]) {
		const cursorEnergy = [0.15, 0.65, 1.1].map((at) => {
			const pixels = sample(output, at);
			assert.equal(pixels.length, 640 * 360 * 3);
			let sum = 0;
			for (let y = 75; y < 130; y++)
				for (let x = 530; x < 585; x++) {
					const contrast = pixels[(y * 640 + x) * 3] - pixels[(55 * 640 + x) * 3];
					if (Math.abs(contrast) > 8) sum += contrast * contrast;
				}
			return Math.round(Math.sqrt(sum));
		});
		const [visible, fading, hidden] = cursorEnergy;
		console.log("Cursor contrast before, during and after idle fade", label, cursorEnergy);
		assert(
			visible > 300 &&
				fading > visible * 0.06 &&
				fading < visible * 0.7 &&
				hidden < visible * 0.06,
		);
	}
	const changedByTime = [];
	for (const at of [0.05, 0.87, 1.2, 2.25]) {
		const a = sample(burned, at),
			b = sample(clean, at);
		assert.equal(a.length, 640 * 360 * 3);
		assert.equal(a.length, b.length);
		let changed = 0;
		for (let i = 0; i < a.length; i += 3) {
			if (
				Math.abs(a[i] - b[i]) +
					Math.abs(a[i + 1] - b[i + 1]) +
					Math.abs(a[i + 2] - b[i + 2]) >
				160
			)
				changed++;
		}
		changedByTime.push(changed);
		if (at === 0.87 || at === 2.25) assert(changed > 60, "Missing burned caption at " + at);
		else assert(changed < 20, "Unexpected caption at " + at);
	}
	assert(before.equals(await readFile(file)), "Source recording changed during export");
	return {
		changedByTime,
		frames: Number(first.nb_frames),
		encoders: routes.map((r) => r.encoderName),
	};
}
