import { describe, expect, it } from "vitest";
import { renderFrameCount } from "@/shared/renderFrameCount";
import { sourceMicros } from "@/shared/sourceTime";
import { metalClipTimeline, sourceClock } from "./metalTimeline";

describe("Metal clip selection", () => {
	const first = { id: "a", sourceStartMs: 1000, startMs: 0, endMs: 1200, speed: 2 };
	const second = { id: "b", sourceStartMs: 3600, startMs: 1200, endMs: 1800, speed: 0.5 };
	it("maps timeline placement, trim and speed from the original clip bounds", () => {
		expect(metalClipTimeline([second, first])).toEqual([
			{
				sourceStartMs: 1000,
				sourceEndMs: 3400,
				outputStartMs: 0,
				outputEndMs: 1200,
				speed: 2,
			},
			{
				sourceStartMs: 3600,
				sourceEndMs: 3900,
				outputStartMs: 1200,
				outputEndMs: 1800,
				speed: 0.5,
			},
		]);
	});
	it.each([
		{ startMs: 1250 },
		{ startMs: 900 },
		{ sourceStartMs: 0 },
		{ speed: 0 },
		{ speed: NaN },
		{ sourceMaxMs: 3800 },
		{ sourceMinMs: 3800 },
	])("rejects a gap, overlap or invalid range %o", (patch) => {
		expect(metalClipTimeline([first, { ...second, ...patch }])).toEqual([]);
	});
	it("keeps subframe endings but avoids an extra frame at 31/30", () => {
		expect(renderFrameCount(31 / 30, 30)).toBe(31);
		expect(renderFrameCount(31 / 30 + 0.00001, 30)).toBe(32);
	});
});

describe("stream and Metal clip sampling", () => {
	it.each([
		[30, 3, 0, 0, 0.319995, 32],
		[30, 2, 0, 0, 2.0849925, 139],
		[30, 3, 0, 0, 0.31999499, 31.999],
		[24, 6, 249, 349, 0.9995, 350],
		[30, 10, 296, 100, 0.75, 128],
		[30, 10, 282, 300, 3, 454],
	])("uses the same %i fps clock on frame %i at cut %i starting at %i and %f×", async (fps, frame, startMs, sourceStartMs, speed, expected) => {
		const { buildClipDecodeRuns, segmentSourceTime, sliceVideoSegmentsToFrameWindow } =
			await import("./videoTimelineSegments");
		const clips = [
			...(startMs
				? [{ id: "first", startMs: 0, endMs: startMs, speed: 0.25, sourceStartMs: 0 }]
				: []),
			{ id: "clip", startMs, endMs: startMs + 1000, speed, sourceStartMs },
		];
		const segments = buildClipDecodeRuns(clips).flat();
		const [window] = sliceVideoSegmentsToFrameWindow(segments, fps, frame, 1);
		const native = sourceClock(metalClipTimeline(clips))((frame * 1000) / fps);
		const streamed = segmentSourceTime(window, 0, fps) * 1000;
		expect(sourceMicros(native) / 1000).toBe(expected);
		expect(sourceMicros((streamed * 1000) / 1000) / 1000).toBe(expected);
	});
});
