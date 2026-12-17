import type { AutoCaptionSettings, CaptionCue } from "@/components/video-editor/types";
import { paintCaptionRaster, prepareCaptionRaster } from "./captionRaster";
import type { ExportDiagnosticCallbacks } from "./types";

/** Legacy MP4 and GIF paint directly into the composite canvas, preserving
 * subpixel centering without allocating an intermediate sprite per frame. */
export function prepareDirectCaptions(
	ctx: CanvasRenderingContext2D,
	cues: CaptionCue[],
	settings: AutoCaptionSettings,
	width: number,
	height: number,
	fontFamily?: string,
	onDiagnostic?: ExportDiagnosticCallbacks["onDiagnostic"],
) {
	ctx.save();
	const sample = prepareCaptionRaster(
		{ width, height, autoCaptions: cues, autoCaptionSettings: settings, onDiagnostic },
		ctx,
		{ direct: true, fontFamily },
	);
	ctx.restore();
	return (timeMs: number) => {
		const state = sample(timeMs);
		if (!state) return;
		ctx.save();
		ctx.translate(state.centerX, state.centerY + state.layout.translateY);
		ctx.scale(state.layout.scale, state.layout.scale);
		ctx.globalAlpha = state.layout.opacity;
		ctx.translate(
			-state.boxWidth / 2 - state.rasterMargin.x,
			-state.boxHeight / 2 - state.rasterMargin.y,
		);
		paintCaptionRaster(ctx, settings, state);
		ctx.restore();
	};
}

/** Draw one frame without retaining layout resources. */
export function renderCaptions(
	ctx: CanvasRenderingContext2D,
	cues: CaptionCue[],
	settings: AutoCaptionSettings,
	width: number,
	height: number,
	timeMs: number,
) {
	prepareDirectCaptions(ctx, cues, settings, width, height)(timeMs);
}
