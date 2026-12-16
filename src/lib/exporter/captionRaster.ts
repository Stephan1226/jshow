import {
	ensureCaptionFontLoaded,
	getCaptionFontFamily,
} from "@/components/video-editor/captionFonts";
import { prepareCaptionLayout } from "@/components/video-editor/captionLayout";
import {
	drawCaptionBoxBorder,
	getCaptionBackground,
	getCaptionDisplayText,
	getCaptionPreset,
	getCaptionRasterMargin,
} from "@/components/video-editor/captionPresets";
import {
	CAPTION_LINE_HEIGHT,
	getCaptionBoxCenter,
	getCaptionPadding,
	getCaptionScaledFontSize,
	getCaptionScaledRadius,
	getCaptionTextMaxWidth,
} from "@/components/video-editor/captionStyle";
import { drawSquircleOnCanvas, SQUIRCLE_RADIUS_SCALE } from "@/lib/geometry/squircle";
import { drawCaptionLine } from "./captionText";
import type { CaptionRenderState, FrameRenderConfig } from "./modernFrameTypes";

type CaptionConfig = Pick<
	FrameRenderConfig,
	"width" | "height" | "autoCaptionSettings" | "autoCaptions"
>;
type CaptionSettings = NonNullable<CaptionConfig["autoCaptionSettings"]>;

function captionFont(settings: CaptionSettings, width: number) {
	const family = getCaptionFontFamily(settings);
	const size = getCaptionScaledFontSize(settings.fontSize, width, settings.maxWidth);
	const preset = getCaptionPreset(settings.style);
	return {
		family,
		size,
		descriptor: `${preset.italic ? "italic " : ""}${preset.fontWeight} ${size}px ${family}`,
	};
}

/** Wait for the selected face and unicode ranges before caching line breaks.
 * The project can open on a gap, before any preview glyph has been drawn. */
export async function ensureCaptionRasterFont(config: CaptionConfig) {
	const { autoCaptions: cues, autoCaptionSettings: settings } = config;
	if (!settings?.enabled || !cues?.length) return;
	await ensureCaptionFontLoaded(settings);
	if (typeof document === "undefined" || !document.fonts?.load) return;
	const glyphs = new Set("Hg ");
	for (const cue of cues) {
		const text = cue.words?.length ? cue.words.map((word) => word.text).join(" ") : cue.text;
		for (const glyph of getCaptionDisplayText(text, settings.style)) glyphs.add(glyph);
	}
	try {
		await document.fonts.load(
			captionFont(settings, config.width).descriptor,
			[...glyphs].join(""),
		);
	} catch {
		// A missing optional web font should still allow an offline export.
		console.warn("Caption font unavailable, using the browser fallback");
	}
}

/** Create once per export after fonts are ready. Settings and dimensions
 * are immutable for the lifetime of an export, never shared across projects. */
export function prepareCaptionRaster(
	config: CaptionConfig,
	measureCtx: CanvasRenderingContext2D,
): (timeMs: number) => CaptionRenderState | null {
	const { autoCaptions: cues, autoCaptionSettings: settings } = config;
	if (!settings?.enabled || !cues?.length) return () => null;
	const { family: fontFamily, size: fontSize, descriptor } = captionFont(settings, config.width);
	measureCtx.font = descriptor;
	const widths = new Map<string, number>([[" ", measureCtx.measureText(" ").width]]);
	const metrics = { baseline: measureCtx.measureText("Hg"), widths };
	const sample = prepareCaptionLayout({
		cues,
		settings,
		maxWidthPx: getCaptionTextMaxWidth(
			config.width,
			settings.maxWidth,
			fontSize,
			settings.style,
		),
		measureText: (text) => {
			let width = widths.get(text);
			if (width === undefined) {
				width = measureCtx.measureText(text).width;
				widths.set(text, width);
			}
			return width;
		},
	});
	return (timeMs: number) => {
		const layout = sample(timeMs);
		if (!layout) {
			return null;
		}

		const padding = getCaptionPadding(fontSize, settings.style);
		const lineHeight = fontSize * CAPTION_LINE_HEIGHT;
		const textBlockHeight = layout.visibleLines.length * lineHeight;
		const boxHeight = textBlockHeight + padding.y * 2;
		const maxMeasuredWidth = layout.visibleLines.reduce(
			(largest, line) => Math.max(largest, line.width),
			0,
		);
		const boxWidth = Math.min(
			config.width * (settings.maxWidth / 100) + padding.x * 2,
			maxMeasuredWidth + padding.x * 2,
		);
		const { centerX, centerY } = getCaptionBoxCenter({
			width: config.width,
			height: config.height,
			boxWidth,
			boxHeight,
			horizontalPosition: settings.horizontalPosition,
			bottomOffset: settings.bottomOffset,
		});

		return {
			metrics,
			rasterMargin: getCaptionRasterMargin(
				settings.style,
				fontSize,
				maxMeasuredWidth,
				boxWidth,
			),
			key: `${layout.blockKey}:${layout.visiblePageIndex}:${layout.activeWordIndex}:${layout.visibleLines.flatMap((line) => line.words.map((word) => word.revealProgress?.toFixed(4) ?? "")).join(",")}`,
			layout,
			fontFamily,
			fontSize,
			lineHeight,
			boxWidth,
			boxHeight,
			centerX,
			centerY,
		};
	};
}

export function captionPixelSize(state: CaptionRenderState) {
	const margin = state.rasterMargin;
	return {
		width: Math.max(1, Math.ceil(state.boxWidth + margin.x * 2)),
		height: Math.max(1, Math.ceil(state.boxHeight + margin.y * 2)),
	};
}

/** Paint an unscaled caption at the current origin of a cleared canvas. */
export function paintCaptionRaster(
	ctx: CanvasRenderingContext2D,
	settings: CaptionSettings,
	state: CaptionRenderState,
) {
	const margin = state.rasterMargin;
	const preset = getCaptionPreset(settings.style);

	ctx.save();
	ctx.translate(margin.x, margin.y);
	ctx.font = `${preset.italic ? "italic " : ""}${preset.fontWeight} ${state.fontSize}px ${state.fontFamily}`;
	ctx.fillStyle = getCaptionBackground(settings);
	const radius =
		getCaptionScaledRadius(settings.boxRadius, state.fontSize) * SQUIRCLE_RADIUS_SCALE;
	drawSquircleOnCanvas(ctx, {
		x: 0,
		y: 0,
		width: state.boxWidth,
		height: state.boxHeight,
		radius,
	});
	ctx.fill();
	drawCaptionBoxBorder(
		ctx,
		settings.style,
		0,
		0,
		state.boxWidth,
		state.boxHeight,
		radius,
		state.fontSize,
	);

	const padding = getCaptionPadding(state.fontSize, settings.style);
	state.layout.visibleLines.forEach((line, index) => {
		drawCaptionLine(
			ctx,
			line,
			settings,
			state.fontSize,
			state.fontFamily,
			state.boxWidth / 2,
			padding.y + state.lineHeight * index,
			state.layout.hasWordTimings,
			state.metrics,
		);
	});
	ctx.restore();
}
