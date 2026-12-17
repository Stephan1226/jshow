// Run from either revision after installing dependencies. Compare the layout
// hash on the same machine, browser version and system fonts. This deliberately
// excludes painting, video decoding and encoding.

import { createHash } from "node:crypto";
import { chromium } from "@playwright/test";
import { createServer } from "vite";
import { guardPlaywright } from "./fixtures/desktop-access.mjs";

guardPlaywright();

process.env.JSHOW_UI_TEST_RUN = "1";
process.env.JSHOW_RENDERER_ONLY = "1";
process.env.JSHOW_VITE_CACHE_DIR = "node_modules/.vite-ui-layoutbench";
const server = await createServer({
	mode: "ui",
	server: { host: "127.0.0.1", port: 5185 },
	logLevel: "error",
});
let browser;
try {
	await server.listen();
	browser = await chromium.launch();
	const page = await browser.newPage();

	const origin = server.resolvedUrls.local[0];
	await page.goto(origin + "tests/ui/caption-preview.html?style=classic");

	const result = await page.evaluate(async () => {
		const { FrameCaptions } = await import("/src/lib/exporter/modernFrameCaptions.ts");
		const { applyCaptionPreset } = await import(
			"/src/components/video-editor/captionPresets.ts"
		);
		const { DEFAULT_AUTO_CAPTION_SETTINGS } = await import(
			"/src/components/video-editor/types.ts"
		);
		const { prepareCaptionLayout } = await import(
			"/src/components/video-editor/captionLayout.ts"
		);
		await document.fonts.ready;
		const settings = {
			...applyCaptionPreset(DEFAULT_AUTO_CAPTION_SETTINGS, "classic"),
			enabled: true,
		};
		let measurements = 0;
		const measure = CanvasRenderingContext2D.prototype.measureText;
		CanvasRenderingContext2D.prototype.measureText = function (word) {
			measurements++;
			return measure.call(this, word);
		};
		const cues = (count) =>
			Array.from({ length: count }, (_, i) => ({
				id: "cue" + i,
				exactTiming: true,
				text: "안녕하세요 화면 녹화와 자막 편집 " + i,
				startMs: i * 1000,
				endMs: i * 1000 + 900,
			}));
		const small = cues(240),
			large = cues(12000);
		const timings = [],
			long = [],
			outputs = [];
		for (let iteration = 0; iteration < 3; iteration++) {
			measurements = 0;
			const start = performance.now();
			const frame = new FrameCaptions({
				config: {
					width: 1920,
					height: 1080,
					autoCaptions: small,
					autoCaptionSettings: settings,
				},
				scene: {},
			});
			frame.setupCaptionResources();
			for (let i = 0; i < 300; i++) {
				const s = frame.buildCaptionRenderState((i * 7297) % 240000);
				if (iteration === 0)
					outputs.push(
						s
							? [
									s.key,
									s.boxWidth,
									s.boxHeight,
									s.centerX,
									s.centerY,
									s.layout.opacity,
									s.layout.visibleLines.map((l) =>
										l.words.map((w) => [w.text, w.state]),
									),
								]
							: null,
					);
			}
			timings.push({ ms: performance.now() - start, measurements });
			const st = performance.now();
			const sample = prepareCaptionLayout({
				cues: large,
				settings,
				maxWidthPx: 600,
				measureText: (t) => t.length * 16,
			});
			const ready = performance.now();
			let active = 0;
			for (let i = 0; i < 1200; i++) if (sample((i * 63617) % 12000000)) active++;
			long.push({ prepare: ready - st, lookup: performance.now() - ready, active });
		}
		return { timings, long, outputs };
	});
	const hash = createHash("sha256").update(JSON.stringify(result.outputs)).digest("hex");
	console.log({
		samples: result.outputs.length,
		timings: result.timings,
		long: result.long,
		hash,
	});
} finally {
	await browser?.close();
	await server.close();
}
