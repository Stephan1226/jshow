import {
	type ClipRegion,
	getClipSourceStartMs,
	sortClipRegions,
} from "@/components/video-editor/types";
import type { NativeStaticLayoutTimelineSegment } from "./nativeExportTimeline";

export function metalEnabled() {
	return typeof window !== "undefined" && window.electronAPI?.rustMetalAvailable === true;
}

/** Clip placement is authoritative. Never flatten gaps, overlaps or reverse
 * edits into a different timeline just to use a forward-only decoder. */
export function metalClipTimeline(clips: ClipRegion[]): NativeStaticLayoutTimelineSegment[] {
	const segments: NativeStaticLayoutTimelineSegment[] = [];
	let previousOutput = 0;
	let previousSource = 0;
	for (const clip of sortClipRegions(clips)) {
		const sourceStartMs = getClipSourceStartMs(clip);
		const { startMs: outputStartMs, endMs: outputEndMs, speed } = clip;
		if (
			![sourceStartMs, outputStartMs, outputEndMs, speed].every(Number.isFinite) ||
			outputStartMs !== previousOutput ||
			outputStartMs >= outputEndMs ||
			sourceStartMs < previousSource ||
			speed < 0.25 ||
			speed > 30
		)
			return [];
		const sourceEndMs = sourceStartMs + (outputEndMs - outputStartMs) * speed;
		if (
			(clip.sourceMinMs !== undefined && sourceStartMs < clip.sourceMinMs) ||
			(clip.sourceMaxMs !== undefined && sourceEndMs > clip.sourceMaxMs)
		)
			return [];
		segments.push({ sourceStartMs, sourceEndMs, outputStartMs, outputEndMs, speed });
		previousSource = sourceEndMs;
		previousOutput = outputEndMs;
	}
	return segments;
}
