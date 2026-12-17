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
	previewOnly = false,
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
		if (!onlineFont || previewOnly) return;
		const retry = () => setRevision((current) => current + 1);
		window.addEventListener("online", retry);
		const unsubscribe = onCustomFontsChanged(retry);
		return () => {
			window.removeEventListener("online", retry);
			unsubscribe();
		};
	}, [onlineFont, previewOnly]);

	const request = useMemo(
		() => ({ family, fontOverride, style, sample, revision, previewOnly }),
		[family, fontOverride, style, sample, revision, previewOnly],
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
		// A dashboard thumbnail must not give way to text that jumps when
		// a slow web font arrives. Freeze its local fallback for this hover
		// before the dashboard gives up on the complete composition.
		let timer: ReturnType<typeof setTimeout> | undefined;
		const finish = (fallback: boolean) => {
			if (!active) return;
			active = false;
			clearTimeout(timer);
			setResolved({ request, fallback });
		};
		if (request.previewOnly && fontOverride?.startsWith("google:")) {
			timer = setTimeout(() => finish(true), 2200);
		}
		void load().then(
			() => finish(false),
			() => finish(true),
		);
		return () => {
			active = false;
			clearTimeout(timer);
		};
	}, [needsLoad, request]);
	const pending = needsLoad && resolved?.request !== request;
	const fallback = Boolean(needsLoad && !pending && resolved?.fallback);
	return {
		fontFamily: pending || fallback ? getDefaultCaptionFontFamily() : family,
		ready: (!previewOnly && !!fontOverride) || !pending,
		fallback,
	};
}
