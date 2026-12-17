import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_AUTO_CAPTION_SETTINGS,
	getDefaultCaptionFontFamily,
} from "@/components/video-editor/types";
import { captionPixelSize, ensureCaptionRasterFont, prepareCaptionRaster } from "./captionRaster";

const config = {
	width: 1920,
	height: 1080,
	autoCaptions: [{ id: "a", text: "First SECOND", startMs: 0, endMs: 2000 }],
	autoCaptionSettings: {
		...DEFAULT_AUTO_CAPTION_SETTINGS,
		enabled: true,
		style: "imanLuxury" as const,
		fontSize: 30,
		maxWidth: 62,
		maxRows: 1,
	},
};
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("caption raster preparation", () => {
	it("keeps legacy upright wrapping while using the italic face for drawing", async () => {
		const load = vi.fn(async () => []);
		vi.stubGlobal("document", { fonts: { load } });
		await ensureCaptionRasterFont(config, undefined, true);
		expect(load).toHaveBeenCalledWith(
			'italic 700 30px "Playfair Display", Georgia, serif',
			expect.stringContaining("First"),
		);
		expect(load).toHaveBeenCalledWith(
			'700 30px "Playfair Display", Georgia, serif',
			expect.any(String),
		);
		// The 1124px text area fits both words in upright but only one in italic.
		const context = {
			font: "",
			measureText(text: string) {
				const space = text.startsWith(" ") ? 10 : 0;
				return {
					width: space + (text.trim() ? (this.font.startsWith("italic") ? 620 : 500) : 0),
				};
			},
		};
		const ctx = context as unknown as CanvasRenderingContext2D;
		const explicit = {
			...config,
			autoCaptionSettings: { ...config.autoCaptionSettings, fontOverride: "DM Sans" },
		};
		await ensureCaptionRasterFont(explicit);
		expect(load).toHaveBeenCalledWith(
			expect.stringMatching(/^italic 700 30px "DM Sans"/),
			expect.any(String),
		);
		expect(load).toHaveBeenCalledWith(
			expect.stringMatching(/^700 30px "DM Sans"/),
			expect.any(String),
		);
		for (const direct of [true, false]) {
			const measure = prepareCaptionRaster(explicit, ctx, { direct });
			const state = measure(1200)!;
			expect(state.layout.visiblePageIndex).toBe(0);
			expect(state.layout.visibleLines[0].width).toBe(1010);
			expect(captionPixelSize(state).width).toBeGreaterThanOrEqual(1250);
			expect(measure(1200)?.layout.visibleLines[0].width).toBe(1010);
			expect(measure(1200)?.metrics.widths.get("First")).toBe(620);
		}
		const direct = prepareCaptionRaster(config, ctx, { direct: true }),
			modern = prepareCaptionRaster(config, ctx);
		for (const time of [200, 1200]) {
			expect(direct(time)?.layout.visiblePageIndex).toBe(0);
			expect(direct(time)?.layout.visibleLines[0].width).toBe(1010);
			expect(direct(time)?.metrics.widths.get("First")).toBe(620);
			expect(modern(time)?.layout.visiblePageIndex).toBe(time < 1000 ? 0 : 1);
			expect(modern(time)?.layout.visibleLines[0].width).toBe(620);
		}
	});

	it("does not wait for a stalled font after an export is cancelled", async () => {
		const load = vi.fn(() => new Promise(() => {}));
		vi.stubGlobal("document", { fonts: { load } });
		const abort = new AbortController();
		const pending = ensureCaptionRasterFont(config, abort.signal);
		await Promise.resolve();
		expect(load).toHaveBeenCalledOnce();
		abort.abort();
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
	});
	it("pins a local family for the entire export on a web font timeout", async () => {
		vi.useFakeTimers();
		vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.stubGlobal("document", { fonts: { load: () => new Promise(() => {}) } });
		const pending = ensureCaptionRasterFont(config);
		await vi.advanceTimersByTimeAsync(8000);
		const fontFamily = await pending;
		expect(fontFamily).toBe(getDefaultCaptionFontFamily());
		const ctx = { measureText: () => ({ width: 10 }) } as unknown as CanvasRenderingContext2D;
		expect(prepareCaptionRaster(config, ctx, { fontFamily })(400)?.fontFamily).toBe(fontFamily);
		expect(vi.getTimerCount()).toBe(0);
	});
});

it.each([
	[1.5 * (9 / 30) * 1000, 450],
	[(0.021 + 1) * 1000, 1021],
	[300 + ((10 * 1000) / 30 - 282) * 3, 454],
	[(2.3 + (33 / 30 - 0.8)) * 1000, 2600],
])("resolves a clock value of %s on the %s ms cue boundary", (clock, boundary) => {
	const ctx = { measureText: () => ({ width: 10 }) } as unknown as CanvasRenderingContext2D;
	const sample = prepareCaptionRaster(
		{
			...config,
			autoCaptions: [
				{ id: "first", text: "before", startMs: 0, endMs: boundary, exactTiming: true },
				{
					id: "second",
					text: "after",
					startMs: boundary,
					endMs: boundary + 46,
					exactTiming: true,
				},
			],
		},
		ctx,
	);
	expect(sample(clock)?.layout.cue.id).toBe("second");
	expect(sample(clock - 0.001)?.layout.cue.id).toBe("first");
	expect(sample(clock + 46)).toBeNull();
});

it("falls back to local metrics when an unregistered Google font replaces a bundled preset", async () => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.stubGlobal("window", {
		electronAPI: { getAppSettingWithStatus: () => ({ success: true, found: true, value: [] }) },
	});
	const settings = {
		...config.autoCaptionSettings,
		style: "tiktok" as const,
		fontOverride: "google:Unavailable",
	};
	const onDiagnostic = vi.fn();
	expect(
		await ensureCaptionRasterFont({ ...config, onDiagnostic, autoCaptionSettings: settings }),
	).toEqual(getDefaultCaptionFontFamily());
	const ctx = { measureText: () => ({ width: 10 }) } as unknown as CanvasRenderingContext2D;
	const sample = prepareCaptionRaster(
		{ ...config, onDiagnostic, autoCaptionSettings: settings },
		ctx,
		{ fontFamily: getDefaultCaptionFontFamily() },
	);
	expect(sample(3000)).toBeNull();
	expect(onDiagnostic).not.toHaveBeenCalled();
	expect(sample(500)).not.toBeNull();
	expect(sample(550)).not.toBeNull();
	expect(onDiagnostic).toHaveBeenCalledExactlyOnceWith("renderer-caption-font", {
		fallback: true,
	});
	await ensureCaptionRasterFont({
		...config,
		onDiagnostic,
		autoCaptionSettings: { ...settings, enabled: false },
	});
	expect(onDiagnostic).toHaveBeenCalledTimes(1);
});
