import { Sprite, Texture } from "pixi.js";
import { captionPixelSize, paintCaptionRaster, prepareCaptionRaster } from "./captionRaster";
import type { FrameRenderContext } from "./modernFrameRenderer";
import type { CaptionRenderState, MutableVideoTextureSource } from "./modernFrameTypes";
import { configureHighQuality2DContext } from "./modernFrameUtils";

/** Owns captions resources for one export renderer. */
export class FrameCaptions {
	constructor(private readonly context: Pick<FrameRenderContext, "scene" | "config">) {}

	captionMeasureCanvas: HTMLCanvasElement | null = null;

	captionMeasureCtx: CanvasRenderingContext2D | null = null;

	captionCanvas: HTMLCanvasElement | null = null;

	captionCtx: CanvasRenderingContext2D | null = null;

	captionSprite: Sprite | null = null;

	captionTextureSource: MutableVideoTextureSource | null = null;

	captionRenderKey: string | null = null;

	drawCaptionOverlay(context: CanvasRenderingContext2D): void {
		if (
			!this.context.scene.captionContainer?.visible ||
			!this.captionSprite?.visible ||
			!this.captionCanvas
		) {
			return;
		}

		const drawWidth = this.captionCanvas.width * this.captionSprite.scale.x;
		const drawHeight = this.captionCanvas.height * this.captionSprite.scale.y;
		const drawX = this.captionSprite.x - drawWidth * this.captionSprite.anchor.x;
		const drawY = this.captionSprite.y - drawHeight * this.captionSprite.anchor.y;

		context.save();
		context.globalAlpha = this.captionSprite.alpha;
		context.drawImage(this.captionCanvas, drawX, drawY, drawWidth, drawHeight);
		context.restore();
	}

	setupCaptionResources(fontFamily?: string): void {
		if (!this.context.config.autoCaptions?.length || !this.context.config.autoCaptionSettings) {
			return;
		}

		this.captionMeasureCanvas = document.createElement("canvas");
		this.captionMeasureCanvas.width = 1;
		this.captionMeasureCanvas.height = 1;
		this.captionMeasureCtx = configureHighQuality2DContext(
			this.captionMeasureCanvas.getContext("2d"),
		);
		if (!this.captionMeasureCtx) throw new Error("Failed to create caption measurement canvas");
		this.sampleCaption = prepareCaptionRaster(this.context.config, this.captionMeasureCtx, {
			fontFamily,
		});
	}

	sampleCaption: ReturnType<typeof prepareCaptionRaster> | null = null;

	buildCaptionRenderState(timeMs: number): CaptionRenderState | null {
		return this.sampleCaption?.(timeMs) ?? null;
	}

	ensureCaptionCanvas(width: number, height: number): void {
		const targetWidth = Math.max(1, Math.ceil(width));
		const targetHeight = Math.max(1, Math.ceil(height));

		if (
			this.captionCanvas &&
			this.captionCanvas.width === targetWidth &&
			this.captionCanvas.height === targetHeight &&
			this.captionCtx &&
			this.captionSprite
		) {
			return;
		}

		this.captionCanvas = document.createElement("canvas");
		this.captionCanvas.width = targetWidth;
		this.captionCanvas.height = targetHeight;
		this.captionCtx = configureHighQuality2DContext(this.captionCanvas.getContext("2d"));

		if (!this.captionCtx) {
			throw new Error("Failed to create caption export canvas");
		}

		const nextTexture = Texture.from(this.captionCanvas);
		if (this.captionSprite) {
			const previousTexture = this.captionSprite.texture;
			this.captionSprite.texture = nextTexture;
			this.captionTextureSource = nextTexture.source as unknown as MutableVideoTextureSource;
			previousTexture.destroy(true);
		} else {
			this.captionSprite = new Sprite(nextTexture);
			this.captionSprite.anchor.set(0.5);
			this.context.scene.captionContainer?.addChild(this.captionSprite);
			this.captionTextureSource = nextTexture.source as unknown as MutableVideoTextureSource;
		}
	}

	rasterizeCaptionSprite(state: CaptionRenderState): void {
		const settings = this.context.config.autoCaptionSettings;
		if (!settings) {
			return;
		}
		const { width, height } = captionPixelSize(state);
		this.ensureCaptionCanvas(width, height);
		if (!this.captionCtx || !this.captionCanvas || !this.captionSprite) return;
		this.captionCtx.clearRect(0, 0, width, height);
		paintCaptionRaster(this.captionCtx, settings, state);
		this.captionTextureSource?.update();
		this.captionRenderKey = state.key;
	}

	updateCaptionLayer(timeMs: number): void {
		const state = this.buildCaptionRenderState(timeMs);
		const settings = this.context.config.autoCaptionSettings;
		if (!state || !settings || !this.context.scene.captionContainer) {
			if (this.captionSprite) {
				this.captionSprite.visible = false;
			}
			if (this.context.scene.captionContainer) {
				this.context.scene.captionContainer.visible = false;
			}
			this.captionRenderKey = null;
			return;
		}

		const { width: targetWidth, height: targetHeight } = captionPixelSize(state);
		const needsReraster =
			!this.captionSprite ||
			!this.captionCanvas ||
			this.captionCanvas.width !== targetWidth ||
			this.captionCanvas.height !== targetHeight ||
			this.captionRenderKey !== state.key;

		if (needsReraster) {
			this.rasterizeCaptionSprite(state);
		}

		if (!this.captionSprite) {
			return;
		}

		this.context.scene.captionContainer.visible = true;
		this.captionSprite.visible = true;
		this.captionSprite.position.set(state.centerX, state.centerY + state.layout.translateY);
		this.captionSprite.scale.set(state.layout.scale);
		this.captionSprite.alpha = state.layout.opacity;
	}
}
