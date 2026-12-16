import { type ClipRegion, sortClipRegions } from "@/components/video-editor/types";
import { clipClock, clipSourceTimeMs } from "./clipSourceClock";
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
		const clock = clipClock(clip);
		const { sourceStartMs, sourceEndMs, outputStartMs, outputEndMs, speed } = clock;
		if (
			![sourceStartMs, outputStartMs, outputEndMs, speed].every(Number.isFinite) ||
			outputStartMs !== previousOutput ||
			outputStartMs >= outputEndMs ||
			sourceStartMs < previousSource ||
			speed < 0.25 ||
			speed > 30
		)
			return [];

		if (
			(clip.sourceMinMs !== undefined && sourceStartMs < clip.sourceMinMs) ||
			(clip.sourceMaxMs !== undefined && sourceEndMs > clip.sourceMaxMs)
		)
			return [];
		segments.push(clock);
		previousSource = sourceEndMs;
		previousOutput = outputEndMs;
	}
	return segments;
}

/** Zoom regions are on the edited clock. Mouse samples stay on the source
 * clock even when the editor has hidden the cursor overlay. */
export function sourceClock(segments: NativeStaticLayoutTimelineSegment[]) {
	return (outputMs: number) => {
		let lo = 0,
			hi = segments.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (segments[mid].outputEndMs <= outputMs) lo = mid + 1;
			else hi = mid;
		}
		const segment = segments[lo];
		return segment ? clipSourceTimeMs(segment, outputMs) : outputMs;
	};
}
