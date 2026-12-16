import type { Span } from "dnd-timeline";
import { type ClipPresentation, getEmbeddedCaptionSpan } from "./clipPresentation";
import type { TimelineRenderItem } from "./timelineTypes";

interface CaptionBlock {
	item: TimelineRenderItem;
	displaySpan: Span;
}
interface Overview {
	start: number;
	end: number;
	blocks: CaptionBlock[];
}

// Subpixel cues in a long recording cannot be dragged independently until
// zoomed in. Keep a compact overview clickable, and always mount the selected
// item with its normal handles so the inspector and keyboard stay usable.
export function captionViewport(
	items: TimelineRenderItem[],
	clips: ClipPresentation[],
	range: Span,
	msPerPixel: number,
	selected?: string | null,
) {
	const dense = items.length > 240 && msPerPixel > 0;
	const blocks: CaptionBlock[] = [];
	const groups: Overview[] = [];
	const visible: CaptionBlock[] = [];
	for (const item of items) {
		const displaySpan = getEmbeddedCaptionSpan(item.span, clips);
		if (!displaySpan) continue;
		if (
			dense &&
			selected !== item.id &&
			(displaySpan.end < range.start - 12 * msPerPixel ||
				displaySpan.start > range.end + 12 * msPerPixel)
		)
			continue;
		visible.push({ item, displaySpan });
	}
	if (!dense || visible.length <= 240) return { blocks: visible, groups };
	visible.sort((a, b) => a.displaySpan.start - b.displaySpan.start);
	for (const block of visible) {
		const { start, end } = block.displaySpan;
		if (block.item.id === selected || end - start >= msPerPixel * 10) {
			blocks.push(block);
			continue;
		}
		const last = groups[groups.length - 1];
		if (last && start - last.end < msPerPixel * 2 && start - last.start < msPerPixel * 32) {
			last.end = Math.max(last.end, end);
			last.blocks.push(block);
		} else groups.push({ start, end, blocks: [block] });
	}
	return { blocks, groups };
}

export function captionInOverview(group: Overview, fraction: number) {
	const time = group.start + (group.end - group.start) * fraction;
	return (
		group.blocks.find((block) => block.displaySpan.end > time) ??
		group.blocks[group.blocks.length - 1]
	).item;
}
