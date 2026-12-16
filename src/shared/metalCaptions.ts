// Must match electron/native/render/src/captions.rs. The editor prepares
// glyphs. Neither transcript text nor a caller-supplied path is needed.
export const CAPTION_ATLAS_EDGE = 8192;
export const CAPTION_ATLAS_PIXELS = 32 * 1024 * 1024;
export const CAPTION_ATLAS_BYTES = 32 * 1024 * 1024;
export const CAPTION_FRAME_LIMIT = 240000;

export type CaptionRect = [x: number, y: number, width: number, height: number];

export interface MetalCaptionSpan {
	firstFrame: number;
	endFrame: number;
	rect: CaptionRect;
	centerX: number;
	centerY: number;
	scale: number;
	opacity: number;
}

export interface MetalCaptionLayer {
	track: { width: number; height: number; spans: MetalCaptionSpan[] };
	/** zlib over big-endian uint32 dimensions, then straight RGBA8 rows. */
	packed: ArrayBuffer;
}
