import { type RefObject, useCallback } from "react";
import type { TimelineEditorHandle } from "../timeline/TimelineEditor";
import type { ClipRegion, ZoomRegion } from "../types";
import type { VideoPlaybackRef } from "../VideoPlayback";

interface UseEditorPlaybackControlsParams {
	isPreviewReady: boolean;
	videoPlaybackRef: RefObject<VideoPlaybackRef | null>;
	timelineRef: RefObject<TimelineEditorHandle | null>;
	playSourceAudioPreview: () => void;
	onPreviewSeek: () => void;
	clipRegions: readonly ClipRegion[];
	zoomRegions: readonly ZoomRegion[];
	timelinePlayheadTime: number;
	timelineDuration: number;
}

export function useEditorPlaybackControls({
	isPreviewReady,
	videoPlaybackRef,
	timelineRef,
	playSourceAudioPreview,
	onPreviewSeek,
	clipRegions,
	zoomRegions,
	timelinePlayheadTime,
	timelineDuration,
}: UseEditorPlaybackControlsParams) {
	const getActivePlayback = useCallback(() => videoPlaybackRef.current, [videoPlaybackRef]);

	// The video can decode before the preview has a playback transport.
	// Apply the same gate to Play, the keyboard shortcut and source audio.
	const canStartPlayback = isPreviewReady && clipRegions.length > 0;
	const startPlayback = useCallback(() => {
		const playback = getActivePlayback();
		// A key handler may outlive the render that installed it.
		if (!canStartPlayback || !playback?.video || !playback.canPlay) return;

		playSourceAudioPreview();
		playback.play().catch((error) => console.error("Video play failed:", error));
	}, [canStartPlayback, getActivePlayback, playSourceAudioPreview]);

	const togglePlayPause = useCallback(() => {
		const playback = getActivePlayback();
		const video = playback?.video;
		if (!playback || !video) return;

		if (playback.isPlaying) playback.pause();
		else startPlayback();
	}, [getActivePlayback, startPlayback]);

	const handleSeek = useCallback(
		(time: number, options: { pause?: boolean } = {}) => {
			const playback = getActivePlayback();
			const video = playback?.video;
			if (!video) return;

			if (options.pause) playback.pause();
			playback.seekTimeline(time);
			onPreviewSeek();
		},
		[getActivePlayback, onPreviewSeek],
	);

	const handleTimelineSeek = useCallback(
		(time: number) => handleSeek(time, { pause: true }),
		[handleSeek],
	);

	const handlePreviewSkip = useCallback(
		(direction: "backward" | "forward") => {
			const forward = direction === "forward";
			const currentMs = timelinePlayheadTime * 1000;
			const durationMs = timelineDuration * 1000;
			const points = [
				...clipRegions.map((clip) => clip.startMs),
				...zoomRegions.map((zoom) => zoom.startMs),
				...(timelineRef.current?.keyframes ?? []).map((keyframe) => keyframe.time),
			];
			let targetMs = forward ? durationMs : 0;
			for (const point of points) {
				const nearer = forward
					? point > currentMs + 1 && point < targetMs
					: point < currentMs - 1 && point > targetMs;
				if (nearer) targetMs = point;
			}
			handleSeek(targetMs / 1000);
		},
		[clipRegions, handleSeek, timelineDuration, timelinePlayheadTime, timelineRef, zoomRegions],
	);

	return {
		canStartPlayback,
		startPlayback,
		togglePlayPause,
		handleSeek,
		handleTimelineSeek,
		handlePreviewSkip,
	};
}
