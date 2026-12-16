import { expect, it } from "vitest";
import { captionInOverview, captionViewport } from "./captionViewport";
import type { TimelineRenderItem } from "./timelineTypes";

const range = { start: 0, end: 12_000_000 };
const clips = [{ span: range, displaySpan: range }];
const items = Array.from(
	{ length: 12000 },
	(_, n): TimelineRenderItem => ({
		id: "part" + n,
		rowId: "captions",
		variant: "caption",
		label: String(n),
		span: { start: n * 1000, end: n * 1000 + 900 },
	}),
);
it("keeps the full transcript addressable in an overview with a selected draggable cue", () => {
	const { blocks, groups } = captionViewport(items, clips, range, 10000, "part44");
	expect(blocks.map((b) => b.item.id)).toEqual(["part44"]);
	expect(groups.length).toBeLessThan(60);
	expect(groups.flatMap((g) => g.blocks)).toHaveLength(11999);
	expect(captionInOverview(groups[0], 0)).toBe(items[0]);
	expect(captionInOverview(groups[0], 0.5)).toBe(items[160]);
	expect(captionInOverview(groups[0], 1)).toBe(items[319]);
});
it("restores individual drag handles on zoom and retains a selected item offscreen", () => {
	const { blocks, groups } = captionViewport(
		items,
		clips,
		{ start: 100000, end: 110000 },
		10,
		"part9999",
	);
	expect(groups).toEqual([]);
	expect(blocks.length).toBeLessThan(20);
	expect(blocks.map((b) => b.item.id)).toEqual(
		expect.arrayContaining(["part100", "part108", "part9999"]),
	);
});
it("never merges across a visible gap between source clips", () => {
	const halves = [
		{ span: { start: 0, end: 6000000 }, displaySpan: { start: 0, end: 5800000 } },
		{ span: { start: 6000000, end: 12000000 }, displaySpan: { start: 6200000, end: 12000000 } },
	];
	const { groups } = captionViewport(items, halves, range, 10000);
	expect(groups.every((g) => g.start >= 6200000 || g.end <= 5800000)).toBe(true);
});
