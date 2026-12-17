import { MAX_CAPTION_LENGTH, MAX_CUES, MAX_TEXT_LENGTH, MAX_WORDS } from "@/shared/captionLimits";
import {
	CAPTION_ATLAS_BYTES,
	CAPTION_ATLAS_EDGE,
	CAPTION_ATLAS_PIXELS,
	CAPTION_FRAME_LIMIT,
	type CaptionRect,
	type MetalCaptionLayer,
	type MetalCaptionSpan,
} from "@/shared/metalCaptions";
import {
	captionPixelSize,
	ensureCaptionRasterFont,
	paintCaptionRaster,
	prepareCaptionRaster,
} from "./captionRaster";
import { sourceClock } from "./metalTimeline";
import type { CaptionRenderState } from "./modernFrameTypes";
import type { VideoExporterConfig } from "./modernVideoExporterConfig";
import type { NativeStaticLayoutTimelineSegment } from "./nativeExportTimeline";

type Config = Pick<
	VideoExporterConfig,
	"width" | "height" | "frameRate" | "autoCaptions" | "autoCaptionSettings" | "onDiagnostic"
>;
type Tile = { rect: CaptionRect; state: CaptionRenderState };
export class CaptionAtlasLimit extends Error {
	constructor() {
		super("Caption layer exceeds the native export limit");
	}
}

// A shared rect object is retained by every span referring to the same tile.
// Try several shelf widths and pack only the occupied part of the best fit.
export function packCaptionRects(rects: CaptionRect[]) {
	const ordered = [...rects].sort((a, b) => b[3] - a[3] || b[2] - a[2]);
	let bestArea = CAPTION_ATLAS_PIXELS + 1;
	let best: { width: number; height: number } | undefined;
	for (const limit of [1024, 1536, 2048, 3072, 4096, 5120, 6144, 7168, CAPTION_ATLAS_EDGE]) {
		let x = 0,
			y = 0,
			width = 0,
			height = 0;
		const positions = [];
		for (const [, , w, h] of ordered) {
			if (w > limit) break;
			if (x + w > limit) {
				x = 0;
				y = height;
			}
			if (y + h > CAPTION_ATLAS_EDGE) break;
			positions.push({ x, y });
			x += w;
			width = Math.max(width, x);
			height = Math.max(height, y + h);
		}
		if (positions.length !== rects.length || width * height >= bestArea) continue;
		bestArea = width * height;
		best = { width, height };
		positions.forEach(({ x, y }, i) => {
			ordered[i][0] = x;
			ordered[i][1] = y;
		});
	}
	if (!best || !bestArea) throw new CaptionAtlasLimit();
	return best;
}

function checkCanvas(ctx: CanvasRenderingContext2D) {
	if (ctx.isContextLost()) throw new Error("Lost caption canvas");
}

// Read at most 2 MiB at a time and drain deflate under backpressure. Avoid
// a second uncompressed copy of an entire 128 MiB texture in the renderer.
async function packPixels(ctx: CanvasRenderingContext2D, signal: AbortSignal) {
	const { width, height } = ctx.canvas;
	const rows = Math.max(1, Math.floor((2 * 1024 * 1024) / (4 * width)));
	const yieldIfBusy = cooperativeYield(signal);
	let y = 0;
	const pixels = new ReadableStream<Uint8Array<ArrayBuffer>>({
		start(controller) {
			const header = new DataView(new ArrayBuffer(8));
			header.setUint32(0, width);
			header.setUint32(4, height);
			controller.enqueue(new Uint8Array(header.buffer));
		},
		async pull(controller) {
			// Stream promises can drain as microtasks. Let cancel clicks run
			// between strips even during a very compressible, nearly empty atlas.
			await yieldIfBusy();
			const count = Math.min(rows, height - y);
			const { data } = ctx.getImageData(0, y, width, count);
			checkCanvas(ctx);
			controller.enqueue(new Uint8Array(data.buffer));
			y += count;
			if (y >= height) controller.close();
		},
	});
	const reader = pixels.pipeThrough(new CompressionStream("deflate"), { signal }).getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			signal.throwIfAborted();
			const { value, done } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > CAPTION_ATLAS_BYTES) throw new CaptionAtlasLimit();
			chunks.push(value);
		}
	} catch (error) {
		await reader.cancel().catch(() => undefined);
		throw error;
	} finally {
		reader.releaseLock();
	}
	signal.throwIfAborted();
	const output = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		output.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return output.buffer;
}

function cooperativeYield(signal: AbortSignal) {
	let last = performance.now();
	return async () => {
		if (performance.now() - last > 12) {
			await new Promise<void>((resolve) => setTimeout(resolve, 0));
			last = performance.now();
		}
		signal.throwIfAborted();
	};
}

/** Sample the same source-time layout used by the MP4 renderer. Text and
 * highlights live in the texture. Position, opacity and scale are per span. */
export async function buildMetalCaptions(
	config: Config,
	totalFrames: number,
	segments: NativeStaticLayoutTimelineSegment[] | undefined,
	signal: AbortSignal,
): Promise<MetalCaptionLayer | undefined> {
	const settings = config.autoCaptionSettings;
	if (!settings?.enabled || !config.autoCaptions?.length) return;
	if (!Number.isSafeInteger(totalFrames) || totalFrames < 1 || totalFrames > CAPTION_FRAME_LIMIT)
		throw new CaptionAtlasLimit();
	// Keep a speculative native attempt bounded on very large saved projects.
	// A fallback can still render the original track without building an atlas.
	signal.throwIfAborted();
	if (config.autoCaptions.length > MAX_CUES) throw new CaptionAtlasLimit();
	let wordCount = 0,
		characterCount = 0;
	for (const cue of config.autoCaptions) {
		if (cue.text.length > MAX_CAPTION_LENGTH || (cue.words?.length ?? 0) > MAX_CAPTION_LENGTH)
			throw new CaptionAtlasLimit();
		const glyphCount = cue.words?.reduce((n, word) => n + word.text.length, 0) ?? 0;
		if (glyphCount > MAX_CAPTION_LENGTH) throw new CaptionAtlasLimit();
		characterCount += Math.max(cue.text.length, glyphCount);
		wordCount += cue.words?.length || cue.text.match(/\S+/g)?.length || 0;
		if (wordCount > MAX_WORDS || characterCount > MAX_TEXT_LENGTH)
			throw new CaptionAtlasLimit();
	}
	const fontFamily = await ensureCaptionRasterFont(config, signal);
	signal.throwIfAborted();
	const canvas = document.createElement("canvas");
	const ctx = canvas.getContext("2d", { willReadFrequently: true });
	if (!ctx) throw new Error("Cannot create caption canvas");
	try {
		const yieldIfBusy = cooperativeYield(signal);
		const sample = prepareCaptionRaster(config, ctx, { fontFamily });
		const toSource = sourceClock(segments ?? []);
		const tiles = new Map<string, Tile>();
		const spans: MetalCaptionSpan[] = [];
		let area = 0;
		for (let frame = 0; frame < totalFrames; frame++) {
			if (frame % 32 === 0) await yieldIfBusy();
			const state = sample(toSource((frame * 1000) / config.frameRate));
			if (!state || state.layout.opacity <= 0) continue;
			const { width, height } = captionPixelSize(state);
			const { opacity, scale, translateY, hasWordTimings, visiblePageIndex, visibleLines } =
				state.layout;
			// An imported phrase without word timing never changes emphasis.
			// Reveal still changes the visible word count and blur at each step.
			const key = hasWordTimings
				? state.key
				: visiblePageIndex +
					"|" +
					visibleLines
						.flatMap((line) =>
							line.words.map((word) => word.revealProgress?.toFixed(4) ?? ""),
						)
						.join(",");
			let tile = tiles.get(key);
			if (!tile) {
				area += width * height;
				if (
					area > CAPTION_ATLAS_PIXELS ||
					width > CAPTION_ATLAS_EDGE ||
					height > CAPTION_ATLAS_EDGE ||
					tiles.size >= 4096
				)
					throw new CaptionAtlasLimit();
				tile = { state, rect: [0, 0, width, height] };
				tiles.set(key, tile);
			}
			const centerX = state.centerX,
				centerY = state.centerY + translateY;
			const prev = spans[spans.length - 1];
			if (
				prev &&
				prev.endFrame === frame &&
				prev.rect === tile.rect &&
				prev.opacity === opacity &&
				prev.scale === scale &&
				prev.centerX === centerX &&
				prev.centerY === centerY
			) {
				prev.endFrame++;
			} else {
				spans.push({
					firstFrame: frame,
					endFrame: frame + 1,
					rect: tile.rect,
					centerX,
					centerY,
					scale,
					opacity,
				});
			}
		}
		if (!spans.length) return;
		const { width, height } = packCaptionRects([...tiles.values()].map((t) => t.rect));
		canvas.width = width;
		canvas.height = height;
		checkCanvas(ctx);
		for (const {
			state,
			rect: [x, y, w, h],
		} of tiles.values()) {
			await yieldIfBusy();
			ctx.save();
			ctx.translate(x, y);
			ctx.beginPath();
			ctx.rect(0, 0, w, h);
			ctx.clip();
			paintCaptionRaster(ctx, settings, state);
			ctx.restore();
		}
		return { track: { width, height, spans }, packed: await packPixels(ctx, signal) };
	} finally {
		canvas.width = canvas.height = 1;
	}
}
