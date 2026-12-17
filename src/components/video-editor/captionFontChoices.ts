import { isGoogleFontFamily } from "@/lib/customFontStore";

export const TIKTOK_CAPTION_FONT_NAME = "TikTok Sans";
export const LOCAL_CAPTION_FONTS = [
	"Apple SD Gothic Neo",
	"DM Sans",
	"Inter",
	TIKTOK_CAPTION_FONT_NAME,
	"Georgia",
	"Courier New",
] as const;

export function availableCaptionFont(name: string) {
	if (name === "Apple SD Gothic Neo")
		return typeof navigator === "undefined" || /^Mac/.test(navigator.platform);
	return true;
}

// A project can request a font name. The URL and display label stay in
// the profile of the person who added that font, outside the project.
export function normalizeCaptionFontChoice(value: unknown): string | undefined {
	if (typeof value !== "string") return;
	if (LOCAL_CAPTION_FONTS.some((font) => value === font)) return value;
	if (value.startsWith("google:") && isGoogleFontFamily(value.slice(7))) return value;
}

export function captionChoiceFamily(value: string) {
	return value.startsWith("google:") ? value.slice(7) : value;
}
