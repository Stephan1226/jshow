import { useEffect, useMemo, useState } from "react";
import { onCustomFontsChanged } from "@/lib/customFonts";
import { withMediaDeadline } from "@/lib/exporter/mediaDeadline";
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
		const controller = new AbortController();
		const { signal } = controller;
		const preset = getCaptionPreset(style);
		void withMediaDeadline(
			async (attempt) => {
				await ensureCaptionFontLoaded({ style, fontFamily: family, fontOverride });
				attempt.throwIfAborted();
				// Preview wraps with upright metrics, including italic styles. Wait
				// for every language used in the cues before measuring their lines.
				const descriptor = `${preset.fontWeight} 16px ${family}`;
				await Promise.all([
					document.fonts.load(descriptor, sample),
					...(preset.italic ? [document.fonts.load("italic " + descriptor, sample)] : []),
				]);
			},
			{ signal, timeoutMs: 8000, message: "Caption font load timed out" },
		).then(
			() => {
				if (!signal.aborted) setResolved({ request, fallback: false });
			},
			() => {
				if (!signal.aborted) setResolved({ request, fallback: true });
			},
		);
		return () => controller.abort();
	}, [needsLoad, request]);
	const fallback = Boolean(needsLoad && resolved?.request === request && resolved.fallback);
	return {
		fontFamily: fallback ? getDefaultCaptionFontFamily() : family,
		ready: !needsLoad || resolved?.request === request,
		fallback,
	};
}
