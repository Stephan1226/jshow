import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { enablePitchPreservingPlayback } from "@/lib/mediaTiming";
import { findClipAtTimelineTime } from "../types";
import type { PlaybackProps } from "./playbackProps";
import { supportsPreviewPlaybackRate } from "./playbackRate";
import type { usePlaybackLayout } from "./usePlaybackLayout";
import type { usePlaybackState } from "./usePlaybackState";
import type { usePlaybackWebcamLayout } from "./usePlaybackWebcamLayout";
import {
	createWebcamSeeker,
	decodedWebcamSize,
	getWebcamMediaTargetTimeSeconds,
	getWebcamSeekTime,
	isWebcamMediaSynchronized,
	shouldSeekWebcamMedia,
} from "./webcamSync";
export type usePlaybackWebcamSyncInput = Pick<
	ReturnType<typeof usePlaybackState> &
		ReturnType<typeof usePlaybackWebcamLayout> &
		PlaybackProps &
		ReturnType<typeof usePlaybackLayout>,
	| "pixiReady"
	| "videoReady"
	| "applyWebcamBubbleLayout"
	| "animationStateRef"
	| "webcamVideoRef"
	| "webcamEnabled"
	| "webcam"
	| "webcamVideoPath"
	| "currentTimeRef"
	| "webcamTimeOffsetMs"
	| "webcamSynchronizedPathRef"
	| "setWebcamSynchronizedPath"
	| "lastWebcamSyncTimeRef"
	| "timelineTime"
	| "clipRegions"
	| "isPlaying"
	| "setWebcamVideoDimensions"
	| "webcamMotionBlurRef"
	| "lastBackgroundSyncTimeRef"
	| "wallpaper"
	| "overlayRef"
	| "selectedZoom"
>;
export function usePlaybackWebcamSync(input: usePlaybackWebcamSyncInput) {
	const {
		pixiReady,
		videoReady,
		applyWebcamBubbleLayout,
		animationStateRef,
		webcamVideoRef,
		webcamEnabled,
		webcam,
		webcamVideoPath,
		currentTimeRef,
		webcamTimeOffsetMs,
		webcamSynchronizedPathRef,
		setWebcamSynchronizedPath,
		lastWebcamSyncTimeRef,
		timelineTime,
		clipRegions,
		isPlaying,
		setWebcamVideoDimensions,
		webcamMotionBlurRef,
		lastBackgroundSyncTimeRef,
		wallpaper,
		overlayRef,
		selectedZoom,
	} = input;

	useEffect(() => {
		if (!pixiReady || !videoReady) return;
		applyWebcamBubbleLayout(animationStateRef.current.appliedScale || 1);
	}, [applyWebcamBubbleLayout, pixiReady, videoReady, animationStateRef]);

	const seeker = useRef(createWebcamSeeker());
	const overlayMounted = pixiReady && videoReady;
	const syncWebcamMedia = useCallback(() => {
		const webcamVideo = webcamVideoRef.current;
		if (
			!overlayMounted ||
			!webcamVideo ||
			!webcamEnabled ||
			!webcamVideoPath ||
			webcamVideo.currentSrc !== webcamVideo.src
		) {
			return;
		}

		const webcamDuration = Number.isFinite(webcamVideo.duration) ? webcamVideo.duration : null;
		const targetTime = getWebcamMediaTargetTimeSeconds({
			currentTime: currentTimeRef.current / 1000,
			webcamDuration,
			timeOffsetMs: webcamTimeOffsetMs,
			loop: webcam?.loop,
		});
		const mediaTargetTime = getWebcamSeekTime(targetTime, webcamVideo);

		if (
			webcamSynchronizedPathRef.current !== webcamVideoPath &&
			!isWebcamMediaSynchronized({
				currentTime: webcamVideo.currentTime,
				targetTime: mediaTargetTime,
				readyState: webcamVideo.readyState,
				isSeeking: webcamVideo.seeking,
			})
		) {
			webcamVideo.pause();
			seeker.current.sync(
				webcamVideo,
				mediaTargetTime,
				webcamVideo.readyState >= HTMLMediaElement.HAVE_METADATA,
			);
			return;
		}

		if (webcamSynchronizedPathRef.current !== webcamVideoPath) {
			webcamSynchronizedPathRef.current = webcamVideoPath;
			setWebcamSynchronizedPath(webcamVideoPath);
			lastWebcamSyncTimeRef.current = targetTime;
		}

		const targetPlaybackRate =
			findClipAtTimelineTime(timelineTime * 1000, clipRegions)?.speed ?? 1;
		if (!supportsPreviewPlaybackRate(targetPlaybackRate)) {
			webcamVideo.pause();
			return;
		}
		enablePitchPreservingPlayback(webcamVideo);
		if (Math.abs(webcamVideo.playbackRate - targetPlaybackRate) > 0.001) {
			webcamVideo.playbackRate = targetPlaybackRate;
		}

		const previousTimelineTime = lastWebcamSyncTimeRef.current;
		seeker.current.sync(
			webcamVideo,
			mediaTargetTime,
			shouldSeekWebcamMedia({
				desiredTime: mediaTargetTime,
				isPlaying,
				isSeeking: webcamVideo.seeking,
				previousTimelineTime,
				timelineTime: targetTime,
				webcamCurrentTime: webcamVideo.currentTime,
			}),
			isPlaying,
		);

		if (isPlaying) {
			const playPromise = webcamVideo.play();
			if (playPromise) {
				playPromise.catch(() => undefined);
			}
		} else {
			webcamVideo.pause();
		}

		lastWebcamSyncTimeRef.current = targetTime;
	}, [
		overlayMounted,
		timelineTime,
		clipRegions,
		isPlaying,
		webcamEnabled,
		webcam?.loop,
		webcamTimeOffsetMs,
		webcamVideoPath,
		webcamVideoRef,
		currentTimeRef,
		webcamSynchronizedPathRef,
		setWebcamSynchronizedPath,
		lastWebcamSyncTimeRef,
	]);

	const handleWebcamMediaReady = useCallback(
		(event: React.SyntheticEvent<HTMLVideoElement>) => {
			const video = event.currentTarget;
			if (video !== webcamVideoRef.current || video.currentSrc !== video.src) return;
			if (event.type === "progress") {
				if (
					video.paused &&
					video.readyState >= HTMLMediaElement.HAVE_METADATA &&
					!video.seeking
				)
					syncWebcamMedia();
				return;
			}
			const size = decodedWebcamSize(video);
			if (size) setWebcamVideoDimensions(size);
			syncWebcamMedia();
			// Paused preview ticks can finish before the independent camera decoder.
			applyWebcamBubbleLayout(animationStateRef.current.appliedScale || 1);
		},
		[
			syncWebcamMedia,
			setWebcamVideoDimensions,
			applyWebcamBubbleLayout,
			animationStateRef,
			webcamVideoRef,
		],
	);

	// Reset before synchronization so a cached first frame cannot be cleared afterwards.
	// biome-ignore lint/correctness/useExhaustiveDependencies: A replacement camera element needs fresh readiness even at the same path.
	useLayoutEffect(() => {
		seeker.current.reset();
		webcamMotionBlurRef.current.reset();
		webcamSynchronizedPathRef.current = null;
		setWebcamSynchronizedPath(null);
		setWebcamVideoDimensions(decodedWebcamSize(webcamVideoRef.current));
		lastWebcamSyncTimeRef.current = null;
	}, [
		overlayMounted,
		webcamVideoPath,
		webcamVideoRef,
		webcamMotionBlurRef,
		webcamSynchronizedPathRef,
		setWebcamSynchronizedPath,
		setWebcamVideoDimensions,
		lastWebcamSyncTimeRef,
	]);

	useEffect(() => {
		syncWebcamMedia();
	}, [syncWebcamMedia]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: The wallpaper identity intentionally resets media synchronization.
	useEffect(() => {
		lastBackgroundSyncTimeRef.current = null;
	}, [wallpaper, lastBackgroundSyncTimeRef]);

	useEffect(() => {
		const overlayEl = overlayRef.current;
		if (!overlayEl) return;
		if (!selectedZoom || selectedZoom.mode !== "manual") {
			overlayEl.style.cursor = "default";
			overlayEl.style.pointerEvents = "none";
			return;
		}
		overlayEl.style.cursor = isPlaying ? "not-allowed" : "crosshair";
		overlayEl.style.pointerEvents = isPlaying ? "none" : "auto";
	}, [selectedZoom, isPlaying, overlayRef]);
	return { syncWebcamMedia, handleWebcamMediaReady };
}
