import {
	captionGlyphSample,
	ensureCaptionFontLoaded,
	getCaptionFontFamily,
	needsBundledTikTok,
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
import { getDefaultCaptionFontFamily } from "@/components/video-editor/types";
import { drawSquircleOnCanvas, SQUIRCLE_RADIUS_SCALE } from "@/lib/geometry/squircle";
import { sourceMicros } from "@/shared/sourceTime";
import { drawCaptionLine } from "./captionText";
import { withMediaDeadline } from "./mediaDeadline";
import type { CaptionRenderState, FrameRenderConfig } from "./modernFrameTypes";
import { RENDERER_CAPTION_FONT_EVENT } from "./rendererMedia";

type CaptionConfig = Pick<
	FrameRenderConfig,
	"width" | "height" | "autoCaptionSettings" | "autoCaptions" | "onDiagnostic"
>;
type CaptionSettings = NonNullable<CaptionConfig["autoCaptionSettings"]>;

function captionFont(
	settings: CaptionSettings,
	width: number,
	family = getCaptionFontFamily(settings),
) {
	const size = getCaptionScaledFontSize(settings.fontSize, width, settings.maxWidth);
	const preset = getCaptionPreset(settings.style);
	const upright = `${preset.fontWeight} ${size}px ${family}`;
	return { family, size, upright, descriptor: preset.italic ? "italic " + upright : upright };
}

/** Wait for the selected face and unicode ranges before caching line breaks.
 * The project can open on a gap, before any preview glyph has been drawn. */
export async function ensureCaptionRasterFont(
	config: CaptionConfig,
	signal?: AbortSignal,
	direct = false,
): Promise<string | undefined> {
	const { autoCaptions: cues, autoCaptionSettings: settings } = config;
	if (!settings?.enabled || !cues?.length) return;
	try {
		await withMediaDeadline(
			async (attempt) => {
				await ensureCaptionFontLoaded(settings);
				attempt.throwIfAborted();
				if (typeof document === "undefined" || !document.fonts?.load) return;
				const sample = captionGlyphSample(cues, settings.style);
				const { descriptor, upright } = captionFont(settings, config.width);
				const fonts =
					(direct || !!settings.fontOverride) && descriptor !== upright
						? [descriptor, upright]
						: [descriptor];
				await Promise.all(fonts.map((font) => document.fonts.load(font, sample)));
			},
			{ signal, timeoutMs: 8000, message: "Caption font load timed out" },
		);
	} catch (error) {
		signal?.throwIfAborted();
		if (needsBundledTikTok(settings)) throw error;
		// Pin a local fallback so a slow web font cannot change halfway through a clip.
		if (settings.fontOverride)
			config.onDiagnostic?.(RENDERER_CAPTION_FONT_EVENT, { fallback: true });
		console.warn("Caption font unavailable, using a local fallback for this export");
		return getDefaultCaptionFontFamily();
	}
	// A later attempt can succeed after a native preflight timed out. Report
	// only the choice actually used, without recording font or caption text.
	if (settings.fontOverride)
		config.onDiagnostic?.(RENDERER_CAPTION_FONT_EVENT, { fallback: false });
}

/** Create once per export after fonts are ready. Settings and dimensions
 * are immutable for the lifetime of an export, never shared across projects. */
export function prepareCaptionRaster(
	config: CaptionConfig,
	measureCtx: CanvasRenderingContext2D,
	{ direct, fontFamily: override }: { direct?: boolean; fontFamily?: string } = {},
): (timeMs: number) => CaptionRenderState | null {
	const { autoCaptions: cues, autoCaptionSettings: settings } = config;
	if (!settings?.enabled || !cues?.length) return () => null;
	const {
		family: fontFamily,
		size: fontSize,
		descriptor,
		upright,
	} = captionFont(settings, config.width, override);
	// Use preview's upright wrapping for explicit choices in every exporter.
	// Preserve the historical wrapping of projects without an override.
	const separatePaintMetrics = (direct || !!settings.fontOverride) && descriptor !== upright;
	measureCtx.font = separatePaintMetrics ? upright : descriptor;
	const widths = new Map<string, number>([[" ", measureCtx.measureText(" ").width]]);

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
	if (separatePaintMetrics) {
		measureCtx.font = descriptor;
		for (const text of widths.keys()) widths.set(text, measureCtx.measureText(text).width);
	}
	const metrics = { baseline: measureCtx.measureText("Hg"), widths };
	return (timeMs: number) => {
		// The decoder computes in seconds, the native planner in milliseconds.
		// Compare cue and word boundaries on the WebCodecs microsecond grid.
		const layout = sample(sourceMicros(timeMs) / 1000);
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

		// Wrap and position the box as in the preview. An italic face can
		// paint wider than its upright measurements, including word spaces.
		let paintWidth = maxMeasuredWidth;
		if (separatePaintMetrics && settings.fontOverride) {
			for (const line of layout.visibleLines) {
				let length = 0;
				for (const word of line.words) {
					if (word.leadingSpace) length += widths.get(" ") ?? 0;
					length += widths.get(getCaptionDisplayText(word.text, settings.style)) ?? 0;
				}
				paintWidth = Math.max(paintWidth, length);
			}
		}
		const rasterMargin = getCaptionRasterMargin(settings.style, fontSize, paintWidth, boxWidth);
		if (paintWidth > maxMeasuredWidth) {
			rasterMargin.x = Math.max(
				rasterMargin.x,
				Math.ceil((paintWidth - boxWidth) / 2 + fontSize * 0.3),
			);
		}
		return {
			metrics,
			rasterMargin,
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
