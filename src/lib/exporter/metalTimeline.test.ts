import { describe, expect, it } from "vitest";
import { renderFrameCount } from "@/shared/renderFrameCount";
import { metalClipTimeline } from "./metalTimeline";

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
