import { useEffect, useMemo, useState } from "react";
import { onCustomFontsChanged } from "@/lib/customFonts";
import { normalizeCaptionFontChoice } from "./captionFontChoices";
import {
	type CaptionFontSettings,
	captionGlyphSample,
	ensureCaptionFontLoaded,
	getCaptionFontFamily,
	needsBundledTikTok,
} from "./captionFonts";
import { getCaptionPreset } from "./captionPresets";
import { type CaptionCue, getDefaultCaptionFontFamily } from "./types";

const noCues: CaptionCue[] = [];

export function useCaptionFont(
	settings?: CaptionFontSettings,
	cues: readonly CaptionCue[] = noCues,
) {
	const style = settings?.style;
	const fontOverride = normalizeCaptionFontChoice(settings?.fontOverride);
	const family = getCaptionFontFamily(settings);
	const needsLoad = Boolean(fontOverride || needsBundledTikTok(settings));
	const onlineFont = fontOverride?.startsWith("google:");
	const sample = useMemo(
		() => (onlineFont ? captionGlyphSample(cues, style) : "Hg "),
		[onlineFont, cues, style],
	);
	const [revision, setRevision] = useState(0);
	useEffect(() => {
		if (!onlineFont) return;
		const retry = () => setRevision((current) => current + 1);
		window.addEventListener("online", retry);
		const unsubscribe = onCustomFontsChanged(retry);
		return () => {
			window.removeEventListener("online", retry);
			unsubscribe();
		};
	}, [onlineFont]);

	const request = useMemo(
		() => ({ family, fontOverride, style, sample, revision }),
		[family, fontOverride, style, sample, revision],
	);
	const [resolved, setResolved] = useState<{ request: typeof request; fallback: boolean }>();
	useEffect(() => {
		if (!needsLoad) return;
		const { family, fontOverride, style, sample } = request;
		let active = true;
		const preset = getCaptionPreset(style);
		// The shared stylesheet can still finish after an export's deadline.
		// Show a stable placeholder immediately, and reflow the active request
		// only when all the ranges required by this document have loaded.
		const load = async () => {
			await ensureCaptionFontLoaded({ style, fontFamily: family, fontOverride });
			if (!active) return;
			const descriptor = `${preset.fontWeight} 16px ${family}`;
			await Promise.all([
				document.fonts.load(descriptor, sample),
				...(preset.italic ? [document.fonts.load("italic " + descriptor, sample)] : []),
			]);
		};
		void load().then(
			() => {
				if (active) setResolved({ request, fallback: false });
			},
			() => {
				if (active) setResolved({ request, fallback: true });
			},
		);
		return () => {
			active = false;
		};
	}, [needsLoad, request]);
	const pending = needsLoad && resolved?.request !== request;
	const fallback = Boolean(needsLoad && !pending && resolved?.fallback);
	return {
		fontFamily: pending || fallback ? getDefaultCaptionFontFamily() : family,
		ready: !!fontOverride || !pending,
		fallback,
	};
}
