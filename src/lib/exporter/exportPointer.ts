import {
	DEFAULT_CURSOR_CONFIG,
	PixiCursorOverlay,
} from "@/components/video-editor/videoPlayback/cursorRenderer";
import type { FrameRenderConfig } from "./modernFrameTypes";

// Shared by streaming composition and the native renderer's frame sampler.
export function createExportPointer(config: Partial<FrameRenderConfig>) {
	return new PixiCursorOverlay({
		idleHide: config.cursorIdleHide,
		dotRadius: DEFAULT_CURSOR_CONFIG.dotRadius * (config.cursorSize ?? 1.4),
		style: config.cursorStyle ?? "tahoe",
		smoothingFactor: config.cursorSmoothing ?? DEFAULT_CURSOR_CONFIG.smoothingFactor,
		springTuning: {
			stiffnessMultiplier: config.cursorSpringStiffnessMultiplier,
			dampingMultiplier: config.cursorSpringDampingMultiplier,
			massMultiplier: config.cursorSpringMassMultiplier,
		},
		motionBlur: config.cursorMotionBlur ?? 0,
		clickEffect: config.cursorClickEffect ?? DEFAULT_CURSOR_CONFIG.clickEffect,
		clickEffectColor: config.cursorClickEffectColor ?? DEFAULT_CURSOR_CONFIG.clickEffectColor,
		perButtonClickEffects:
			config.cursorPerButtonClickEffects ?? DEFAULT_CURSOR_CONFIG.perButtonClickEffects,
		clickEffectScale: config.cursorClickEffectScale ?? DEFAULT_CURSOR_CONFIG.clickEffectScale,
		clickEffectOpacity:
			config.cursorClickEffectOpacity ?? DEFAULT_CURSOR_CONFIG.clickEffectOpacity,
		clickEffectDurationMs:
			config.cursorClickEffectDurationMs ?? DEFAULT_CURSOR_CONFIG.clickEffectDurationMs,
		clickBounce: config.cursorClickBounce ?? DEFAULT_CURSOR_CONFIG.clickBounce,
		clickBounceDuration:
			config.cursorClickBounceDuration ?? DEFAULT_CURSOR_CONFIG.clickBounceDuration,
		sway: config.cursorSway ?? DEFAULT_CURSOR_CONFIG.sway,
		zoomScaling: config.cursorZoomScaling ?? DEFAULT_CURSOR_CONFIG.zoomScaling,
	});
}
