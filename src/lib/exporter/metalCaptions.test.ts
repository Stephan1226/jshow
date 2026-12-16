import { describe, expect, it } from "vitest";
import { DEFAULT_AUTO_CAPTION_SETTINGS } from "@/components/video-editor/types";
import {
	CAPTION_ATLAS_PIXELS,
	CAPTION_FRAME_LIMIT,
	type CaptionRect,
} from "@/shared/metalCaptions";
import { buildMetalCaptions, CaptionAtlasLimit, packCaptionRects } from "./metalCaptions";

const config = {
	width: 1920,
	height: 1080,
	frameRate: 30,
	autoCaptionSettings: { ...DEFAULT_AUTO_CAPTION_SETTINGS, enabled: true },
	autoCaptions: [{ id: "1", text: "화면", startMs: 0, endMs: 400 }],
};
describe("Metal caption sprites", () => {
	it("packs heterogeneous rectangles without crossing a shelf or exceeding the budget", () => {
		const rects: CaptionRect[] = Array.from({ length: 160 }, (_, i) => [
			0,
			0,
			64 + ((29 * i) % 1193),
			20 + ((23 * i) % 251),
		]);
		const { width, height } = packCaptionRects(rects);
		expect(width * height).toBeLessThanOrEqual(CAPTION_ATLAS_PIXELS);
		for (const [i, [x, y, w, h]] of rects.entries()) {
			expect(x >= 0 && x + w <= width && y >= 0 && y + h <= height).toBe(true);
			for (const [a, b, c, d] of rects.slice(i + 1)) {
				if (x < a + c && a < x + w && y < b + d && b < y + h)
					throw new Error("Overlapping caption sprites");
			}
		}
	});
	it("accepts the exact Metal texture limit and rejects a one-pixel overrun", () => {
		expect(packCaptionRects([[0, 0, 8192, 4096]])).toEqual({ width: 8192, height: 4096 });
		for (const rects of [
			[],
			[[0, 0, 8192, 4097]],
			[[0, 0, 8193, 1]],
			[[0, 0, 1, 8193]],
			[
				[0, 0, 8192, 4096],
				[0, 0, 1, 1],
			],
		] as CaptionRect[][])
			expect(() => packCaptionRects(rects)).toThrow(CaptionAtlasLimit);
	});
	it("checks hidden tracks, frame limits and cancellation before creating a canvas", async () => {
		const abort = new AbortController();
		await expect(
			buildMetalCaptions(
				{
					...config,
					autoCaptionSettings: { ...config.autoCaptionSettings, enabled: false },
				},
				100,
				undefined,
				abort.signal,
			),
		).resolves.toBeUndefined();
		await expect(
			buildMetalCaptions(config, CAPTION_FRAME_LIMIT + 1, undefined, abort.signal),
		).rejects.toThrow(CaptionAtlasLimit);
		abort.abort();
		await expect(
			buildMetalCaptions(config, 100, undefined, abort.signal),
		).rejects.toMatchObject({ name: "AbortError" });
	});
});

it("declines pathological restored caption payloads before measuring glyphs", async () => {
	const cue = config.autoCaptions[0],
		signal = new AbortController().signal;
	for (const words of [
		[{ ...cue, text: "A".repeat(5000) }],
		Array(5000).fill({ ...cue, text: "\u200b" }),
	]) {
		await expect(
			buildMetalCaptions(
				{ ...config, autoCaptions: [{ ...cue, words }] },
				30,
				undefined,
				signal,
			),
		).rejects.toThrow(CaptionAtlasLimit);
	}
});
