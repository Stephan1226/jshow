import { type ClipRegion, getClipSourceStartMs } from "@/components/video-editor/types";
import { sourceMicros } from "@/shared/sourceTime";
import type { NativeStaticLayoutTimelineSegment } from "./nativeExportTimeline";

/** Retain the original millisecond bounds even for a trimmed decode window.
 * A seconds round-trip can change the result at a half-microsecond tie. */
export function clipClock(clip: ClipRegion): NativeStaticLayoutTimelineSegment {
	const { startMs: outputStartMs, endMs: outputEndMs, speed } = clip;
	const sourceStartMs = getClipSourceStartMs(clip);
	const sourceEndMs = sourceStartMs + (outputEndMs - outputStartMs) * speed;
	return { sourceStartMs, sourceEndMs, outputStartMs, outputEndMs, speed };
}

export function clipSourceTimeMs(clip: NativeStaticLayoutTimelineSegment, outputMs: number) {
	const ms = clip.sourceStartMs + Math.max(0, outputMs - clip.outputStartMs) * clip.speed;
	// Preserve the decoder's fractional presentation timestamp. Quantize
	// only for frame/caption selection and to enforce the exclusive end.
	return Math.min(ms, (sourceMicros(clip.sourceEndMs) - 1) / 1000);
}
