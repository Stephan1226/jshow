import tikTokSansUrl from "@/assets/fonts/tiktok-sans/TikTokSans-Variable.ttf?url";
import { findCustomFont, googleFontFaceName } from "@/lib/customFontStore";
import { getCustomFonts, loadFont } from "@/lib/customFonts";
import {
	availableCaptionFont,
	captionChoiceFamily,
	normalizeCaptionFontChoice,
	TIKTOK_CAPTION_FONT_NAME,
} from "./captionFontChoices";
import { getCaptionDisplayText, getCaptionPreset } from "./captionPresets";
import { type AutoCaptionSettings, type CaptionCue, getDefaultCaptionFontFamily } from "./types";

export type CaptionFontSettings = Pick<
	AutoCaptionSettings,
	"style" | "fontFamily" | "fontOverride"
>;

export { TIKTOK_CAPTION_FONT_NAME };

export function captionGlyphSample(
	cues: readonly CaptionCue[],
	style: AutoCaptionSettings["style"],
) {
	const glyphs = new Set("Hg ");
	for (const cue of cues) {
		const text = cue.words?.length ? cue.words.map((word) => word.text).join(" ") : cue.text;
		for (const glyph of getCaptionDisplayText(text, style)) glyphs.add(glyph);
	}
	return [...glyphs].join("");
}

export function needsBundledTikTok(settings?: CaptionFontSettings) {
	const choice = normalizeCaptionFontChoice(settings?.fontOverride);
	return choice ? choice === TIKTOK_CAPTION_FONT_NAME : settings?.style === "tiktok";
}

export function getCaptionFontFamily(
	settings?: CaptionFontSettings,
	fallback = getDefaultCaptionFontFamily(),
) {
	const choice = normalizeCaptionFontChoice(settings?.fontOverride);
	if (choice) {
		const family = captionChoiceFamily(choice);
		const name = choice.startsWith("google:") ? googleFontFaceName(family) : family;
		// Registrations from 3.0.0 still supply the unprefixed name.
		return name === family ? `"${name}", ${fallback}` : `"${name}", "${family}", ${fallback}`;
	}
	// Older TikTok presets saved the system font in fontFamily. The selected style
	// still owns its typeface, so those projects also receive the real bundled font.
	return settings?.style === "tiktok"
		? `"${TIKTOK_CAPTION_FONT_NAME}", ${fallback}`
		: getCaptionPreset(settings?.style).fontFamily || settings?.fontFamily || fallback;
}

let tikTokFontReady: Promise<void> | undefined;

/** Only locally registered Google fonts may trigger stylesheet requests. */
export function ensureCaptionFontLoaded(settings?: CaptionFontSettings): Promise<void> {
	const choice = normalizeCaptionFontChoice(settings?.fontOverride);
	if (choice && !availableCaptionFont(choice))
		return Promise.reject(new Error("System font unavailable"));
	if (choice?.startsWith("google:")) {
		const family = captionChoiceFamily(choice);
		const font = findCustomFont(getCustomFonts(), family);
		if (!font)
			return Promise.reject(new Error("Caption font is not registered on this device"));
		return loadFont(font);
	}
	if (!needsBundledTikTok(settings)) return Promise.resolve();
	if (tikTokFontReady) return tikTokFontReady;
	if (typeof document === "undefined" || typeof FontFace === "undefined" || !document.fonts) {
		return Promise.reject(new Error("TikTok Sans requires browser font loading support"));
	}
	const fonts = document.fonts;
	tikTokFontReady = (async () => {
		const face = new FontFace(TIKTOK_CAPTION_FONT_NAME, `url("${tikTokSansUrl}")`, {
			style: "normal",
			weight: "300 900",
		});
		const loaded = await face.load();
		fonts.add(loaded);
		// FontFace.load resolves only once the bundled font has decoded; adding that
		// loaded face makes it available to DOM and both canvas export renderers.
	})().catch((error: unknown) => {
		// A temporary asset-loading failure must be retryable on the next attempt.
		tikTokFontReady = undefined;
		throw error;
	});
	return tikTokFontReady;
}
