/** Same rounding rule as Scene::frame_count in electron/native/render. */
export function renderFrameCount(durationSec: number, fps: number) {
	const frames = durationSec * fps;
	const whole = Math.round(frames);
	return whole >= 1 && Math.abs(frames - whole) <= Number.EPSILON * frames * 2
		? whole
		: Math.ceil(frames);
}
