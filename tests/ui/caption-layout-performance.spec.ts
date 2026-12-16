import { expect, test } from "@playwright/test";

test("the export renderer prepares Korean text once and reuses it across frames and seeks", async ({
	page,
}) => {
	await page.goto("/tests/ui/caption-preview.html?style=classic");
	const result = await page.evaluate(async () => {
		const rendererPath = "/src/lib/exporter/modernFrameCaptions.ts";
		const presetPath = "/src/components/video-editor/captionPresets.ts";
		const typesPath = "/src/components/video-editor/types.ts";
		const { FrameCaptions } = await import(rendererPath);
		const { applyCaptionPreset } = await import(presetPath);
		const { DEFAULT_AUTO_CAPTION_SETTINGS } = await import(typesPath);
		await document.fonts.ready;
		const settings = {
			...applyCaptionPreset(DEFAULT_AUTO_CAPTION_SETTINGS, "classic"),
			enabled: true,
		};
		const cues = Array.from({ length: 240 }, (_, i) => ({
			id: "cue" + i,
			exactTiming: true,
			text: "안녕하세요 화면 녹화와 자막 편집 " + i,
			startMs: i * 1000,
			endMs: i * 1000 + 900,
		}));
		let measurements = 0,
			active = 0,
			matched = 0;
		const timings = [];
		const measure = CanvasRenderingContext2D.prototype.measureText;
		CanvasRenderingContext2D.prototype.measureText = function (text) {
			measurements++;
			return measure.call(this, text);
		};
		try {
			for (let pass = 0; pass < 3; pass++) {
				measurements = 0;
				const start = performance.now();
				const frame = new FrameCaptions({
					config: {
						width: 1920,
						height: 1080,
						autoCaptions: cues,
						autoCaptionSettings: settings,
					},
					scene: {},
				});
				frame.setupCaptionResources();
				const initial = measurements;
				for (let i = 0; i < 300; i++) {
					const ms = (i * 7297) % 240000;
					const state = frame.buildCaptionRenderState(ms);
					const expected = cues[Math.floor(ms / 1000)];
					if (state) active++;
					if (ms < expected.endMs ? state?.layout.cue.id === expected.id : state === null)
						matched++;
				}
				timings.push({ ms: performance.now() - start, initial, measurements });
			}
		} finally {
			CanvasRenderingContext2D.prototype.measureText = measure;
		}
		return { timings, active, matched };
	});
	console.log("Korean caption layout, 240 cues and 300 samples", result.timings);
	expect(result.matched).toBe(900);
	expect(result.active).toBeGreaterThan(750);
	for (const run of result.timings) {
		expect(run.initial).toBeGreaterThan(0);
		expect(run.initial).toBeLessThan(550);
		expect(run.measurements).toBe(run.initial);
	}
});

test("twelve thousand captions remain seekable through exact short gaps", async ({ page }) => {
	await page.goto("/tests/ui/caption-preview.html?style=classic");
	const result = await page.evaluate(async () => {
		const layoutPath = "/src/components/video-editor/captionLayout.ts";
		const presetPath = "/src/components/video-editor/captionPresets.ts";
		const typesPath = "/src/components/video-editor/types.ts";
		const { prepareCaptionLayout } = await import(layoutPath);
		const { applyCaptionPreset } = await import(presetPath);
		const { DEFAULT_AUTO_CAPTION_SETTINGS } = await import(typesPath);
		const settings = {
			...applyCaptionPreset(DEFAULT_AUTO_CAPTION_SETTINGS, "classic"),
			enabled: true,
		};
		const cues = Array.from({ length: 12000 }, (_, i) => ({
			id: "cue" + i,
			exactTiming: true,
			text: "안녕하세요 화면 녹화와 자막 편집 " + i,
			startMs: i * 1000,
			endMs: i * 1000 + 900,
		}));
		const runs = [];
		for (let pass = 0; pass < 4; pass++) {
			const overlap = pass === 3;
			if (overlap)
				cues[0] = { ...cues[0], text: "오래 표시되는 첫 줄\n두 번째 줄", endMs: 3900 };
			const start = performance.now();
			const sample = prepareCaptionLayout({
				cues,
				settings: { ...settings, maxRows: 1 },
				maxWidthPx: 600,
				measureText: (word: string) => word.length * 16,
			});
			const ready = performance.now();
			if (
				overlap &&
				(sample(2400)?.visiblePageIndex !== 1 || sample(2400)?.cue.id !== "cue0")
			)
				throw new Error("Lost the first multi-page cue during an overlap");
			let active = 0,
				matches = 0;
			for (let i = 0; i < 1200; i++) {
				const time = (i * 63617) % 12000000;
				const visible = sample(time);
				const expected = overlap && time < 3900 ? cues[0] : cues[Math.floor(time / 1000)];
				if (visible) active++;
				if (time < expected.endMs ? visible?.cue.id === expected.id : visible === null)
					matches++;
			}
			runs.push({
				prepare: ready - start,
				lookup: performance.now() - ready,
				active,
				matches,
				overlap,
			});
		}
		return runs;
	});
	console.log("Caption layout, 12,000 cues and 1,200 seeks", result);
	for (const run of result) {
		expect(run.matches).toBe(1200);
		if (!run.overlap) expect(run.active).toBe(1079);
	}
});

test("cold Inter loads before export freezes the Ali Abdaal line breaks", async ({ page }) => {
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route("**/Inter-Variable.woff2*", async (route) => {
		await gate;
		await route.continue();
	});
	try {
		await page.goto("/tests/ui/caption-preview.html?style=classic", {
			waitUntil: "domcontentloaded",
		});
		const ready = page.evaluate(async () => {
			const rasterPath = "/src/lib/exporter/captionRaster.ts",
				presetPath = "/src/components/video-editor/captionPresets.ts",
				typesPath = "/src/components/video-editor/types.ts";
			const { ensureCaptionRasterFont, prepareCaptionRaster } = await import(rasterPath);
			const { applyCaptionPreset } = await import(presetPath);
			const { DEFAULT_AUTO_CAPTION_SETTINGS } = await import(typesPath);
			const settings = {
				...applyCaptionPreset(DEFAULT_AUTO_CAPTION_SETTINGS, "aliAbdaal"),
				enabled: true,
				fontSize: 72,
				maxRows: 2,
			};
			const config = {
				width: 1920,
				height: 1080,
				autoCaptionSettings: settings,
				autoCaptions: [
					{ id: "later", text: "INTRODUCING WIDE LETTERS", startMs: 5000, endMs: 6500 },
				],
			};
			const ctx = document.createElement("canvas").getContext("2d")!;
			const font = '700 72px "Inter"';
			const cold = !document.fonts.check(font, "INTRODUCING");
			document.documentElement.dataset.begin = "yes";
			await ensureCaptionRasterFont(config);
			const loaded = document.fonts.check(font, "INTRODUCING");
			const cached = prepareCaptionRaster(config, ctx);
			document.documentElement.dataset.done = "yes";
			await document.fonts.load(font, "INTRODUCING");
			const fresh = prepareCaptionRaster(config, ctx);
			return {
				cold,
				loaded,
				cached: cached(5500)?.boxWidth,
				fresh: fresh(5500)?.boxWidth,
				lines: cached(5500)?.layout.visibleLines.length,
			};
		});
		await expect(page.locator("html")).toHaveAttribute("data-begin", "yes");
		await expect(page.locator("html")).not.toHaveAttribute("data-done", "yes");
		release();
		const result = await ready;
		expect(result.cold).toBe(true);
		expect(result.loaded).toBe(true);
		expect(result.cached).toBe(result.fresh);
		expect(result.lines).toBe(1);
	} finally {
		release();
	}
});

test("prepared and fresh captions match during fades, emphasis, gaps and backward seeks", async ({
	page,
}) => {
	await page.goto("/tests/ui/caption-preview.html?style=classic");
	const result = await page.evaluate(async () => {
		const rasterPath = "/src/lib/exporter/captionRaster.ts",
			presetPath = "/src/components/video-editor/captionPresets.ts",
			typesPath = "/src/components/video-editor/types.ts",
			directPath = "/src/lib/exporter/captionRenderer.ts";
		const { ensureCaptionRasterFont, prepareCaptionRaster, paintCaptionRaster } = await import(
			rasterPath
		);
		const { prepareDirectCaptions, renderCaptions } = await import(directPath);
		const { applyCaptionPreset } = await import(presetPath);
		const { DEFAULT_AUTO_CAPTION_SETTINGS } = await import(typesPath);
		const width = 640,
			height = 360;
		const makeCanvas = () => {
			const canvas = document.createElement("canvas");
			canvas.width = width;
			canvas.height = height;
			return canvas.getContext("2d", { willReadFrequently: true })!;
		};
		const a = makeCanvas(),
			b = makeCanvas(),
			sprite = makeCanvas(),
			uncachedSprite = makeCanvas();
		const cues = [
			{
				id: "intro",
				startMs: 50,
				endMs: 1400,
				exactTiming: true,
				text: "안녕하세요 jshow",
				words: [
					{ text: "안녕하세요", startMs: 100, endMs: 500 },
					{ text: "jshow", startMs: 550, endMs: 1200, leadingSpace: true },
				],
			},
			{
				id: "text",
				startMs: 1500,
				endMs: 2700,
				exactTiming: true,
				text: "화면을 보여 주세요\njust showing",
			},
		];
		let measures = 0,
			drawn = 0,
			states = 0;
		for (const style of [
			"reveal",
			"classic",
			"aliAbdaal",
			"tiktok",
			"serif",
			"dreamy",
			"imanLuxury",
		]) {
			const settings = {
				...applyCaptionPreset(DEFAULT_AUTO_CAPTION_SETTINGS, style),
				enabled: true,
				fontSize: 64,
				maxRows: 2,
			};
			const config = { width, height, autoCaptionSettings: settings, autoCaptions: cues };
			await ensureCaptionRasterFont(config);
			const sample = prepareCaptionRaster(config, sprite),
				draw = prepareDirectCaptions(a, cues, settings, width, height);
			for (const ms of [
				100, 175, 330, 1400, 1550, 590, 1350, 60, 2100, 2700, 725, 120, 2600, 0,
			]) {
				for (const ctx of [a, b, sprite, uncachedSprite])
					ctx.clearRect(0, 0, width, height);
				const measure = CanvasRenderingContext2D.prototype.measureText;
				CanvasRenderingContext2D.prototype.measureText = function (text) {
					measures++;
					return measure.call(this, text);
				};
				let cached;
				try {
					draw(ms);
					cached = sample(ms);
					if (cached) paintCaptionRaster(sprite, settings, cached);
				} finally {
					CanvasRenderingContext2D.prototype.measureText = measure;
				}
				const fresh = prepareCaptionRaster(config, b)(ms);
				if (JSON.stringify(cached) !== JSON.stringify(fresh))
					throw new Error(style + " at " + ms + "ms layout differs");
				// Compare cached metrics with an independent canvas measurement at paint time.
				if (fresh)
					paintCaptionRaster(uncachedSprite, settings, { ...fresh, metrics: undefined });
				const raster = sprite.getImageData(0, 0, width, height).data,
					baseline = uncachedSprite.getImageData(0, 0, width, height).data;
				for (let i = 0; i < raster.length; i++)
					if (raster[i] !== baseline[i])
						throw new Error(style + " at " + ms + "ms painted with different metrics");
				states++;
				renderCaptions(b, cues, settings, width, height, ms);
				const original = a.getImageData(0, 0, width, height).data,
					reference = b.getImageData(0, 0, width, height).data;
				let visible = false;
				for (let i = 0; i < original.length; i++) {
					if (original[i] !== reference[i])
						throw new Error(style + " at " + ms + "ms rendered pixels differ");
					if (original[i] > 0) visible = true;
				}
				if (visible) drawn++;
				if ((ms === 0 || ms === 1400 || ms === 2700) && visible)
					throw new Error("Caption painted during a gap");
				if (ms === 725 && cached.layout.activeWordIndex !== 1)
					throw new Error("Highlight handoff failed");
			}
		}
		return { measures, drawn, states };
	});
	expect(result.measures).toBe(0);
	expect(result.drawn).toBeGreaterThan(40);
	expect(result.states).toBe(98);
});
