import { expect, test } from "@playwright/test";

test("the packed layer preserves the editor's frame times and glyph pixels", async ({ page }) => {
	await page.goto("/tests/ui/caption-preview.html?style=classic");
	const result = await page.evaluate(async () => {
		const planner = "/src/lib/exporter/metalCaptions.ts",
			raster = "/src/lib/exporter/captionRaster.ts",
			settings = "/src/components/video-editor/types.ts",
			presets = "/src/components/video-editor/captionPresets.ts";
		const { buildMetalCaptions } = await import(planner);
		const { paintCaptionRaster, prepareCaptionRaster, captionPixelSize } = await import(raster);
		const { DEFAULT_AUTO_CAPTION_SETTINGS } = await import(settings);
		const { applyCaptionPreset } = await import(presets);
		const segments = [
			{ sourceStartMs: 500, sourceEndMs: 1250, outputStartMs: 0, outputEndMs: 750, speed: 1 },
			{
				sourceStartMs: 2000,
				sourceEndMs: 4500,
				outputStartMs: 750,
				outputEndMs: 2000,
				speed: 2,
			},
		];
		const autoCaptions = [
			{
				id: "first",
				text: "바로 jshow",
				startMs: 600,
				endMs: 1200,
				exactTiming: true,
				words: [
					{ text: "바로", startMs: 600, endMs: 800 },
					{ text: "jshow", startMs: 850, endMs: 1100, leadingSpace: true },
				],
			},
			{ id: "trim", text: "Removed", startMs: 1250, endMs: 2000, exactTiming: true },
			{
				id: "second",
				text: "반갑습니다\n편집해 봐요",
				startMs: 2000,
				endMs: 3700,
				exactTiming: true,
			},
		];
		const results = [];
		for (const style of ["reveal", "tiktok", "aliAbdaal", "classic"]) {
			const autoCaptionSettings = {
				...applyCaptionPreset(DEFAULT_AUTO_CAPTION_SETTINGS, style),
				enabled: true,
				fontSize: 52,
				maxRows: 2,
				animationStyle: style === "tiktok" ? "none" : "pop",
			};
			const config = {
				width: 960,
				height: 540,
				frameRate: 24,
				autoCaptionSettings,
				autoCaptions,
			};
			const { track, packed } = await buildMetalCaptions(
				config,
				48,
				segments,
				new AbortController().signal,
			);
			const inflated = await new Response(
				new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate")),
			).arrayBuffer();
			const header = new DataView(inflated);
			const { width, height, spans } = track;
			if (
				inflated.byteLength !== 8 + 4 * width * height ||
				header.getUint32(0) !== width ||
				header.getUint32(4) !== height
			)
				throw new Error("Invalid RGBA stream");
			const atlas = new Uint8Array(inflated, 8);
			const canvas = document.createElement("canvas"),
				ctx = canvas.getContext("2d", { willReadFrequently: true })!;
			const sample = prepareCaptionRaster(config, ctx);
			let active = 0,
				gaps = 0,
				bytes = 0,
				diff = 0,
				maxError = 0;
			for (let frame = 0; frame < 48; frame++) {
				const at = (frame * 1000) / 24;
				const source = at < 750 ? 500 + at : 2000 + (at - 750) * 2;
				const state = sample(source);
				const span = spans.find(
					(s: { firstFrame: number; endFrame: number }) =>
						s.firstFrame <= frame && frame < s.endFrame,
				);
				if (!state || state.layout.opacity === 0) {
					if (span) throw new Error("Non-empty caption gap at " + frame);
					gaps++;
					continue;
				}
				if (
					!span ||
					span.centerX !== state.centerX ||
					span.centerY !== state.centerY + state.layout.translateY ||
					span.scale !== state.layout.scale ||
					span.opacity !== state.layout.opacity
				)
					throw new Error("Caption layer pose mismatch at " + frame);
				const [x, y, w, h] = span.rect,
					expected = captionPixelSize(state);
				if (w !== expected.width || h !== expected.height)
					throw new Error("Caption tile size mismatch");
				canvas.width = w;
				canvas.height = h;
				paintCaptionRaster(ctx, autoCaptionSettings, state);
				const raw = ctx.getImageData(0, 0, w, h).data;
				for (let j = 0; j < h; j++) {
					let k = 4 * ((j + y) * width + x);
					for (let i = 0; i < w * 4; i++) {
						const delta = Math.abs(raw[4 * w * j + i] - atlas[k++]);
						maxError = Math.max(delta, maxError);
						diff += delta;
					}
				}
				bytes += raw.length;
				active++;
			}
			results.push({
				style,
				active,
				gaps,
				spans: spans.length,
				error: diff / bytes,
				maxError,
			});
		}
		return results;
	});
	console.log("Atlas and independent single-tile canvases", result);
	for (const row of result) {
		expect(row.gaps).toBeGreaterThan(8);
		expect(row.active).toBeGreaterThan(30);
		expect(row.error).toBeLessThan(0.01);
		expect(row.maxError).toBeLessThanOrEqual(1);
		if (row.style === "tiktok") expect(row.spans).toBe(3);
	}
});

test("trimmed tracks produce no layer, and cancelling a pixel read stops the job", async ({
	page,
}) => {
	await page.goto("/tests/ui/caption-preview.html?style=classic");
	const result = await page.evaluate(async () => {
		const planner = "/src/lib/exporter/metalCaptions.ts",
			settings = "/src/components/video-editor/types.ts";
		const { buildMetalCaptions } = await import(planner);
		const { DEFAULT_AUTO_CAPTION_SETTINGS } = await import(settings);
		const config = {
			width: 1920,
			height: 1080,
			frameRate: 30,
			autoCaptionSettings: {
				...DEFAULT_AUTO_CAPTION_SETTINGS,
				style: "classic",
				enabled: true,
			},
			autoCaptions: [{ id: "a", text: "조정", startMs: 0, endMs: 900, exactTiming: true }],
		};
		const abort = new AbortController();
		const empty = await buildMetalCaptions(
			config,
			30,
			[
				{
					sourceStartMs: 2000,
					sourceEndMs: 3000,
					outputStartMs: 0,
					outputEndMs: 1000,
					speed: 1,
				},
			],
			abort.signal,
		);
		const large = {
			...config,
			autoCaptionSettings: {
				...config.autoCaptionSettings,
				fontSize: 72,
				animationStyle: "none",
			},
			autoCaptions: Array.from({ length: 120 }, (_, i) => ({
				id: "dense" + i,
				text: "취소 동작 확인 " + i,
				startMs: Math.floor((i * 1000) / 30),
				endMs: Math.floor(((i + 1) * 1000) / 30),
				exactTiming: true,
			})),
		};
		let canvas: HTMLCanvasElement | undefined,
			area = 0,
			read = 0;
		const original = CanvasRenderingContext2D.prototype.getImageData;
		CanvasRenderingContext2D.prototype.getImageData = function (x, y, w, h) {
			if (!canvas) {
				canvas = this.canvas;
				area = canvas.width * canvas.height;
				// Simulate a real task such as a cancel click, not a synchronous abort.
				setTimeout(() => abort.abort(), 0);
			}
			read += w * h;
			return original.call(this, x, y, w, h);
		};
		try {
			await buildMetalCaptions(large, 120, undefined, abort.signal);
			throw new Error("Ignored cancellation");
		} catch (error) {
			return {
				noLayer: empty === undefined,
				area,
				read,
				name: (error as Error).name,
				width: canvas?.width,
				height: canvas?.height,
			};
		} finally {
			CanvasRenderingContext2D.prototype.getImageData = original;
		}
	});
	console.log("Cancelled a running atlas read", result);
	expect(result).toMatchObject({ noLayer: true, name: "AbortError", width: 1, height: 1 });
	expect(result.area).toBeGreaterThan(12 * 1024 * 1024);
	expect(result.read).toBeLessThan(result.area);
});
