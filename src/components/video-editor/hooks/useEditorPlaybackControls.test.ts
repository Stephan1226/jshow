import { expect, it, vi } from "vitest";
import type { VideoPlaybackRef } from "../VideoPlayback";
import { useEditorPlaybackControls } from "./useEditorPlaybackControls";

vi.mock("react", () => ({ useCallback: (callback: unknown) => callback }));

function setup(isPreviewReady: boolean, hasClip: boolean) {
	const playback = {
		video: {},
		canPlay: true,
		isPlaying: false,
		play: vi.fn(async () => {}),
		pause: vi.fn(),
	};
	const audio = vi.fn();
	const controls = useEditorPlaybackControls({
		isPreviewReady,
		videoPlaybackRef: { current: playback as unknown as VideoPlaybackRef },
		timelineRef: { current: null },
		playSourceAudioPreview: audio,
		onPreviewSeek: vi.fn(),
		clipRegions: hasClip ? [{ id: "first", startMs: 0, endMs: 2000, speed: 1 }] : [],
		zoomRegions: [],
		timelinePlayheadTime: 0,
		timelineDuration: 2,
	});
	return { playback, controls, audio };
}

it.each([
	{ ready: false, clip: true },
	{ ready: true, clip: false },
])("keeps video and source audio stopped with ready=$ready and clip=$clip", ({ ready, clip }) => {
	const { playback, controls, audio } = setup(ready, clip);
	expect(controls.canStartPlayback).toBe(false);
	controls.togglePlayPause();
	controls.startPlayback();
	expect(audio).not.toHaveBeenCalled();
	expect(playback.play).not.toHaveBeenCalled();
});

it("checks the current transport when a shortcut retains an earlier ready render", () => {
	const { playback, controls, audio } = setup(true, true);
	playback.canPlay = false;
	controls.startPlayback();
	controls.togglePlayPause();
	expect(audio).not.toHaveBeenCalled();
	expect(playback.play).not.toHaveBeenCalled();
});

it("starts both tracks on the first valid press", () => {
	const { playback, controls, audio } = setup(true, true);
	expect(controls.canStartPlayback).toBe(true);
	controls.togglePlayPause();
	expect(audio).toHaveBeenCalledOnce();
	expect(playback.play).toHaveBeenCalledOnce();
});

it("can still pause an active transport while readiness is resetting", () => {
	const { playback, controls, audio } = setup(false, true);
	playback.isPlaying = true;
	controls.togglePlayPause();
	expect(playback.pause).toHaveBeenCalledOnce();
	expect(audio).not.toHaveBeenCalled();
	expect(playback.play).not.toHaveBeenCalled();
});
