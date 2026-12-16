import type {
	CursorClickEffectStyle,
	CursorStyle,
	CursorTelemetryPoint,
	ResolvedClickEffect,
} from "../types";
import { getCursorPressButton, getCursorPressState } from "./cursorPress";
import { resolvePixelGlovePose } from "./pixelGloveMotion";

export function findLatestSample(samples: CursorTelemetryPoint[], timeMs: number) {
	if (samples.length === 0) return null;

	let lo = 0;
	let hi = samples.length - 1;
	while (lo < hi) {
		const mid = Math.ceil((lo + hi) / 2);
		if (samples[mid].timeMs <= timeMs) {
			lo = mid;
		} else {
			hi = mid - 1;
		}
	}

	return samples[lo]?.timeMs <= timeMs ? samples[lo] : null;
}

// Legacy recordings can contain many motion samples without a shape. Index
// stable changes once per immutable timeline to avoid scanning backwards
// through the whole recording for each output frame.
const stableTypes = new WeakMap<
	CursorTelemetryPoint[],
	{ length: number; points: CursorTelemetryPoint[] }
>();

export function findLatestStableCursorType(samples: CursorTelemetryPoint[], timeMs: number) {
	let index = stableTypes.get(samples);
	if (!index || index.length !== samples.length) {
		const points: CursorTelemetryPoint[] = [];
		for (const sample of samples) {
			if (
				!sample.cursorType ||
				sample.cursorType === points[points.length - 1]?.cursorType ||
				sample.interactionType === "click" ||
				sample.interactionType === "double-click" ||
				sample.interactionType === "right-click" ||
				sample.interactionType === "middle-click"
			)
				continue;
			points.push(sample);
		}
		index = { length: samples.length, points };
		stableTypes.set(samples, index);
	}
	return (
		findLatestSample(index.points, timeMs)?.cursorType ??
		findLatestSample(samples, timeMs)?.cursorType ??
		"arrow"
	);
}

export function getCursorVisualState(
	samples: CursorTelemetryPoint[],
	timeMs: number,
	sharedClickBounceDuration: number,
	sharedClickEffectDurationMs: number,
	style?: CursorStyle,
	sharedClickBounce = 1,
	sharedClickEffect: CursorClickEffectStyle = "none",
	/** Settings of the button behind a press; omit to use the shared ones for every button. */
	resolveClickEffect?: (
		mouseButton: number,
	) => Pick<ResolvedClickEffect, "effect" | "durationMs" | "bounce" | "bounceDurationMs">,
) {
	const sharedPress = getCursorPressState(samples, timeMs, sharedClickBounceDuration);
	const clickButton = sharedPress.downSample ? getCursorPressButton(sharedPress.downSample) : 1;
	const resolved = resolveClickEffect?.(clickButton);
	const clickEffect = resolved?.effect ?? sharedClickEffect;
	const clickEffectDurationMs = resolved?.durationMs ?? sharedClickEffectDurationMs;
	const clickBounce = resolved?.bounce ?? sharedClickBounce;
	const clickBounceDuration = resolved?.bounceDurationMs ?? sharedClickBounceDuration;
	// The bounce timing depends on the pressed button, so re-read the press with its own duration.
	const press =
		clickBounceDuration === sharedClickBounceDuration
			? sharedPress
			: getCursorPressState(samples, timeMs, clickBounceDuration);
	const clickEffectAgeMs = press.ageMs - clickBounceDuration * 0.5;
	let clickProgress = press.pressed
		? 0.75
		: press.releaseAgeMs !== null
			? 0.75 * Math.max(0, 1 - press.releaseAgeMs / clickEffectDurationMs)
			: clickEffectAgeMs >= 0
				? Math.max(0, 1 - clickEffectAgeMs / clickEffectDurationMs)
				: 0;
	if ((clickEffect === "ripple" || clickEffect === "burst") && press.sample) {
		// Each click is a short expanding pulse that fades completely, even
		// when the mouse remains held. Time-based progress also supports seeking.
		clickProgress = Math.max(0, 1 - press.ageMs / (clickEffectDurationMs * 0.5));
	}
	return {
		cursorType: resolvePixelGlovePose(
			style,
			findLatestStableCursorType(samples, timeMs),
			press.pressed ? 0 : press.ageMs,
			clickBounceDuration,
			clickBounce,
		),
		clickSample: clickEffect === "burst" ? press.downSample : press.sample,
		clickButton,
		clickBounce,
		isPressed: press.pressed,
		clickBounceProgress: press.bounceProgress,
		clickProgress,
	};
}
