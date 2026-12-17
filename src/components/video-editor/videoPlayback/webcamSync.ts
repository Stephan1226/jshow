import { clampMediaTimeToDuration } from "@/lib/mediaTiming";

const HAVE_CURRENT_DATA_READY_STATE = 2;
const FIRST_FRAME_SEEK = 1 / 60;

/**
 * Maps the editor timeline time to the corresponding webcam media timestamp,
 * accounting for the webcam start offset and whether the footage repeats.
 */
export function getWebcamMediaTargetTimeSeconds({
	currentTime,
	webcamDuration,
	timeOffsetMs,
	loop,
}: {
	currentTime: number;
	webcamDuration?: number | null;
	timeOffsetMs?: number | null;
	loop?: boolean;
}): number {
	const safeOffsetMs = Number.isFinite(timeOffsetMs) ? (timeOffsetMs ?? 0) : 0;
	const shiftedTime = currentTime - safeOffsetMs / 1000;
	if (loop && webcamDuration != null && Number.isFinite(webcamDuration) && webcamDuration > 0) {
		return Math.max(0, shiftedTime) % webcamDuration;
	}
	return clampMediaTimeToDuration(shiftedTime, webcamDuration);
}

export const getWebcamPreviewTargetTimeSeconds = getWebcamMediaTargetTimeSeconds;

/** Some decoders need a small initial seek to produce the first image.
 * They may land back at zero. Do not keep seeking away from that decoded frame. */
export function getWebcamSeekTime(
	target: number,
	video: Pick<HTMLMediaElement, "duration" | "readyState" | "currentTime"> & {
		seekable?: Pick<TimeRanges, "length" | "start">;
	},
): number {
	if (!Number.isFinite(video.duration) || video.duration <= 0) return target;
	// An edited file can begin after zero. Compare against the first reachable
	// timestamp without relaxing the sync tolerance for the rest of the clip.
	if (
		video.readyState < HAVE_CURRENT_DATA_READY_STATE ||
		target < video.currentTime ||
		target === 0
	) {
		const ranges = video.seekable;
		if (ranges?.length) {
			const first = ranges.start(0);
			if (target < first && first <= video.duration) return first;
		}
	}
	if (target !== 0) return target;
	const start = Math.min(FIRST_FRAME_SEEK, video.duration);
	if (
		video.readyState >= HAVE_CURRENT_DATA_READY_STATE &&
		video.currentTime >= 0 &&
		video.currentTime <= start
	)
		return video.currentTime;
	return start;
}

type WebcamDecoder = Pick<HTMLMediaElement, "readyState" | "currentTime" | "seeking"> & {
	seekable?: Pick<TimeRanges, "length" | "start" | "end">;
};

function closestSeekableTime(video: WebcamDecoder, target: number) {
	const ranges = video.seekable;
	if (!ranges) return target;
	let nearest: number | null = null;
	for (let i = 0; i < ranges.length; i++) {
		const candidate = Math.max(ranges.start(i), Math.min(target, ranges.end(i)));
		if (candidate === target) return target;
		if (nearest === null || Math.abs(candidate - target) < Math.abs(nearest - target))
			nearest = candidate;
	}
	return nearest;
}

/** A seek can land on the closest available sample. Remember that exact
 * result only until the decoder moves, the requested time changes or the
 * source resets. Retrying it on every seeked event can block a paused preview. */
export function createWebcamSeeker() {
	let last: { target: number; landed: number | null; nearest: number | null } | null = null;
	return {
		reset() {
			last = null;
		},
		sync(video: WebcamDecoder, target: number, shouldSeek: boolean, playing = false) {
			// A playback clock can advance between a seek and its completion.
			// Only a paused decoder can report a stable, clamped position.
			if (playing) last = null;
			// Progress can move the closest available sample even before the
			// file covers the exact paused target.
			if (
				last &&
				last.nearest !== target &&
				closestSeekableTime(video, target) !== last.nearest
			)
				last = null;
			// Even a scrub that needs no write invalidates an older target.
			if (
				last &&
				(last.target !== target ||
					(last.landed !== null && last.landed !== video.currentTime))
			) {
				last = null;
			}
			if (video.seeking) return;
			if (video.readyState < HAVE_CURRENT_DATA_READY_STATE) {
				// An empty seekable range can silently ignore a write. Wait for
				// progress to expose a legal timestamp before the first attempt.
				if (video.seekable?.length === 0) {
					last = null;
					return;
				}
				if (last) return;
			}
			// loadeddata/canplay may see a decoded result before seeked is delivered.
			if (
				last &&
				(last.nearest !== target ||
					isWebcamMediaSynchronized({
						currentTime: video.currentTime,
						targetTime: target,
						readyState: video.readyState,
						isSeeking: video.seeking,
					}))
			) {
				last.landed = video.currentTime;
				return;
			}
			if (!shouldSeek) return;
			const nearest = playing ? null : closestSeekableTime(video, target);
			try {
				video.currentTime = target;
				last = playing ? null : { target, landed: null, nearest };
			} catch {
				// A later readiness event may retry a rejected seek.
				last = null;
			}
		},
	};
}

export function decodedWebcamSize(
	video: Pick<
		HTMLVideoElement,
		"src" | "currentSrc" | "readyState" | "videoWidth" | "videoHeight"
	> | null,
) {
	if (
		!video ||
		!video.currentSrc ||
		video.currentSrc !== video.src ||
		video.readyState < HAVE_CURRENT_DATA_READY_STATE ||
		video.videoWidth <= 0 ||
		video.videoHeight <= 0
	)
		return null;
	return { width: video.videoWidth, height: video.videoHeight };
}

/** Older projects only identify recorded webcam footage by its paired filename. */
export function shouldLoopWebcamSource(
	videoPath: string | null,
	webcamPath: string | null,
	timeOffsetMs = 0,
): boolean {
	if (!videoPath || !webcamPath || timeOffsetMs !== 0) return false;
	const stem = (path: string) => path.replace(/\\/g, "/").replace(/\.[^./]+$/, "");
	const filename = (path: string) => path.slice(path.lastIndexOf("/") + 1);
	const videoStem = stem(videoPath);
	const webcamStem = stem(webcamPath);
	return webcamStem !== videoStem && filename(webcamStem) !== `${filename(videoStem)}-webcam`;
}

export function isWebcamMediaSynchronized({
	currentTime,
	targetTime,
	readyState,
	isSeeking,
	toleranceSeconds = 0.12,
}: {
	currentTime: number;
	targetTime: number;
	readyState: number;
	isSeeking: boolean;
	toleranceSeconds?: number;
}): boolean {
	return (
		readyState >= HAVE_CURRENT_DATA_READY_STATE &&
		!isSeeking &&
		Math.abs(currentTime - targetTime) <= toleranceSeconds
	);
}

/**
 * Decides whether the webcam media element needs a corrective seek for the
 * current preview frame, while avoiding repeated seeks during active media seeks.
 */
export function shouldSeekWebcamMedia({
	desiredTime,
	isPlaying,
	isSeeking,
	previousTimelineTime,
	timelineTime,
	webcamCurrentTime,
}: {
	desiredTime: number;
	isPlaying: boolean;
	isSeeking: boolean;
	previousTimelineTime: number | null;
	timelineTime: number;
	webcamCurrentTime: number;
}): boolean {
	if (isSeeking) {
		return false;
	}

	const timelineJumped =
		previousTimelineTime === null || Math.abs(timelineTime - previousTimelineTime) > 0.25;
	const driftThreshold = isPlaying ? 0.35 : 0.01;

	return timelineJumped || Math.abs(webcamCurrentTime - desiredTime) > driftThreshold;
}

/** Missing ranges means an original recording; an empty list means no webcam frames. */
export function isWebcamVisibleAtSourceTime(
	webcam: { visibleRanges?: { startMs: number; endMs: number }[] } | undefined,
	sourceTimeSeconds: number,
): boolean {
	return (
		!webcam?.visibleRanges ||
		webcam.visibleRanges.some(
			({ startMs, endMs }) =>
				sourceTimeSeconds * 1000 >= startMs && sourceTimeSeconds * 1000 < endMs,
		)
	);
}
