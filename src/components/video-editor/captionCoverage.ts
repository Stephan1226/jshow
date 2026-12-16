import type { CaptionCue } from "./types";
export const CAPTION_BLOCK_GAP_BREAK_MS = 500;

export function captionCoverageEnd(cue: CaptionCue, next?: CaptionCue) {
	if (
		next &&
		!cue.exactTiming &&
		!next.exactTiming &&
		next.startMs - cue.endMs < CAPTION_BLOCK_GAP_BREAK_MS
	) {
		return Math.max(cue.endMs, next.startMs);
	}
	return cue.endMs;
}

// Exported text and warnings must include the same held phrases as the preview,
// even if trimming retained only the short pause between generated phrases.
export function visibleCaptionSpans(cues: CaptionCue[]) {
	const sorted = [...cues].sort((a, b) => a.startMs - b.startMs);
	return sorted.map((cue, index) => ({
		...cue,
		endMs: captionCoverageEnd(cue, sorted[index + 1]),
	}));
}
