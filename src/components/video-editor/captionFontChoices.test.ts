import { afterEach, describe, expect, it, vi } from "vitest";
import {
	annotationFontFamily,
	findCustomFont,
	googleFontFaceName,
	registeredFontFaceName,
} from "@/lib/customFontStore";
import { LOCAL_CAPTION_FONTS, normalizeCaptionFontChoice } from "./captionFontChoices";
import { captionGlyphSample, ensureCaptionFontLoaded, getCaptionFontFamily } from "./captionFonts";
import { applyCaptionPreset, CAPTION_PRESETS } from "./captionPresets";
import { normalizeProjectCaptions } from "./projectCaptionsNormalization";
import { DEFAULT_AUTO_CAPTION_SETTINGS } from "./types";

const base = { ...DEFAULT_AUTO_CAPTION_SETTINGS, style: "tiktok" as const, enabled: true };
afterEach(() => vi.unstubAllGlobals());

describe("explicit caption typefaces", () => {
	it("keeps web fonts separate from all local and preset font stacks", () => {
		const names = new Set<string>(LOCAL_CAPTION_FONTS);
		for (const { fontFamily } of CAPTION_PRESETS) {
			for (const match of (fontFamily ?? "").matchAll(/"([^"]+)"/g)) names.add(match[1]);
		}
		for (const name of names) {
			expect(googleFontFaceName(name)).toBe("jshow web " + name);
			expect(annotationFontFamily(name)).toContain(googleFontFaceName(name));
		}
		const entry = {
			id: "1",
			name: "My font",
			fontFamily: "Inter",
			importUrl: "https://fonts.googleapis.com/css2?family=Inter",
		};
		expect(findCustomFont([entry], "inter")).toBe(entry);
		const legacy = {
			...entry,
			fontFamily: "Playfair Display",
			importUrl: "https://fonts.googleapis.com/css2?family=Playfair+Display",
		};
		expect(registeredFontFaceName(legacy)).toBe("Playfair Display");
		expect(registeredFontFaceName({ ...legacy, isolated: true })).toBe(
			"jshow web Playfair Display",
		);
		expect(getCaptionFontFamily({ ...base, style: "imanLuxury" })).toContain(
			'"Playfair Display"',
		);
		expect(
			getCaptionFontFamily({ ...base, fontOverride: "google:Playfair Display" }),
		).toContain('"jshow web Playfair Display", "Playfair Display"');
	});
	it.each([
		...LOCAL_CAPTION_FONTS,
		"google:Noto Sans KR",
		"google:42dot Sans",
	])("keeps %s through preset changes and project normalization", (fontOverride) => {
		const next = applyCaptionPreset({ ...base, fontOverride }, "serif");
		const { normalizedAutoCaptionSettings: saved } = normalizeProjectCaptions({
			autoCaptionSettings: next,
		});
		expect(saved.fontOverride).toBe(fontOverride);
		expect(getCaptionFontFamily(saved, "sans-serif")).toEqual(
			`"${fontOverride.replace(/^google:/, "")}", sans-serif`,
		);
		expect(getCaptionFontFamily({ ...saved, fontOverride: undefined })).toMatch(
			/Times New Roman/,
		);
	});
	it("retains legacy preset precedence unless explicitly overridden", async () => {
		expect(getCaptionFontFamily({ ...base, fontFamily: "Old font" })).toContain("TikTok Sans");
		await expect(
			ensureCaptionFontLoaded({ ...base, fontOverride: "Georgia" }),
		).resolves.toBeUndefined();
		expect(getCaptionFontFamily({ ...base, fontOverride: "Courier New" })).toContain(
			"Courier New",
		);
	});
	it("drops external URLs, font stacks and malformed values without touching document fonts", async () => {
		const read = vi.fn();
		vi.stubGlobal("window", { electronAPI: { getAppSettingWithStatus: read } });
		for (const value of [
			null,
			42,
			[],
			{ importUrl: "https://example.org/" },
			"https://fonts.googleapis.com/css2?family=Roboto",
			"google:url(other)",
			"google:One,serif",
			'google:X"bad',
			"google: ",
			"google:" + "X".repeat(129),
			"local:Unknown",
		]) {
			expect(normalizeCaptionFontChoice(value)).toBeUndefined();
			const { normalizedAutoCaptionSettings: saved } = normalizeProjectCaptions({
				autoCaptionSettings: { ...base, style: "reveal", fontOverride: value as string },
			});
			expect(saved).not.toHaveProperty("fontOverride");
			await ensureCaptionFontLoaded(saved);
		}
		expect(read).not.toHaveBeenCalled();
	});
	it("cannot register an unknown web font from a project", async () => {
		const createElement = vi.fn();
		vi.stubGlobal("window", {
			electronAPI: {
				getAppSettingWithStatus: () => ({ found: true, success: true, value: [] }),
			},
		});
		vi.stubGlobal("document", { createElement });
		await expect(
			ensureCaptionFontLoaded({ ...base, fontOverride: "google:Example" }),
		).rejects.toThrow(/not registered/);
		expect(createElement).not.toHaveBeenCalled();
	});
	it("requests actual uppercase words and later scripts, once per code point", () => {
		const sample = captionGlyphSample(
			[
				{ id: "a", text: "mix", startMs: 0, endMs: 500 },
				{
					id: "b",
					text: "later",
					startMs: 500,
					endMs: 1000,
					words: [{ text: "한글🎬한글", startMs: 500, endMs: 1000 }],
				},
			],
			"tiktok",
		);
		expect(sample).toContain("MIX한글🎬");
		expect(sample).not.toContain("LATER");
		expect(new Set(sample).size).toBe([...sample].length);
	});
});
