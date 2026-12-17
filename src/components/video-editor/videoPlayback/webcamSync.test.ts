import { describe, expect, it } from "vitest";
import {
	createWebcamSeeker,
	decodedWebcamSize,
	getWebcamMediaTargetTimeSeconds,
	getWebcamPreviewTargetTimeSeconds,
	getWebcamSeekTime,
	isWebcamMediaSynchronized,
	isWebcamVisibleAtSourceTime,
	shouldLoopWebcamSource,
	shouldSeekWebcamMedia,
} from "./webcamSync";

describe("getWebcamPreviewTargetTimeSeconds", () => {
	it("subtracts positive webcam offsets when the webcam started after the main capture", () => {
		expect(
			getWebcamPreviewTargetTimeSeconds({
				currentTime: 10,
				webcamDuration: 20,
				timeOffsetMs: 250,
			}),
		).toBe(9.75);
	});

	it("adds negative webcam offsets when the webcam started before the main capture", () => {
		expect(
			getWebcamPreviewTargetTimeSeconds({
				currentTime: 0.1,
				webcamDuration: 20,
				timeOffsetMs: -250,
			}),
		).toBe(0.35);
	});

	it("falls back to the unshifted time when the offset is invalid", () => {
		expect(
			getWebcamPreviewTargetTimeSeconds({
				currentTime: 3.5,
				webcamDuration: 20,
				timeOffsetMs: Number.NaN,
			}),
		).toBe(3.5);
	});

	it("clamps to the webcam duration", () => {
		expect(
			getWebcamPreviewTargetTimeSeconds({
				currentTime: 8.9,
				webcamDuration: 9,
				timeOffsetMs: -500,
			}),
		).toBe(9);
	});
});

describe("getWebcamMediaTargetTimeSeconds", () => {
	it("wraps an uploaded clip after its end and keeps the source offset", () => {
		const webcam = { webcamDuration: 4, timeOffsetMs: 250, loop: true };
		expect(getWebcamMediaTargetTimeSeconds({ ...webcam, currentTime: 0.1 })).toBe(0);
		expect(getWebcamMediaTargetTimeSeconds({ ...webcam, currentTime: 4.25 })).toBe(0);
		expect(getWebcamMediaTargetTimeSeconds({ ...webcam, currentTime: 9.25 })).toBe(1);
	});

	it("clamps positive offsets at zero when the main timeline is earlier than the webcam start", () => {
		expect(
			getWebcamMediaTargetTimeSeconds({
				currentTime: 0.1,
				webcamDuration: 20,
				timeOffsetMs: 250,
			}),
		).toBe(0);
	});
});

it("repeats older uploads while preserving timing for paired webcam recordings", () => {
	expect(shouldLoopWebcamSource("/clips/demo.mp4", "/downloads/camera.mp4")).toBe(true);
	expect(shouldLoopWebcamSource("/clips/demo.mp4", "/downloads/demo.mp4")).toBe(true);
	expect(shouldLoopWebcamSource("/clips/demo.mp4", "/clips/demo.webm")).toBe(false);
	expect(shouldLoopWebcamSource("/clips/demo.mp4", "/clips/demo-webcam.webm")).toBe(false);
	expect(shouldLoopWebcamSource("/clips/demo.mp4", "/relocated/demo-webcam.webm")).toBe(false);
	expect(shouldLoopWebcamSource("C:\\clips\\demo.mp4", "D:\\relocated\\demo-webcam.webm")).toBe(
		false,
	);
	expect(shouldLoopWebcamSource("/clips/demo.mp4", "/camera.mp4", 150)).toBe(false);
});

describe("shouldSeekWebcamMedia", () => {
	it("does not issue another corrective seek while the webcam element is already seeking", () => {
		expect(
			shouldSeekWebcamMedia({
				desiredTime: 10.5,
				isPlaying: true,
				isSeeking: true,
				previousTimelineTime: 10,
				timelineTime: 10.5,
				webcamCurrentTime: 9.8,
			}),
		).toBe(false);
	});

	it("seeks when playback drift grows beyond the active threshold", () => {
		expect(
			shouldSeekWebcamMedia({
				desiredTime: 10.5,
				isPlaying: true,
				isSeeking: false,
				previousTimelineTime: 10,
				timelineTime: 10.5,
				webcamCurrentTime: 9.8,
			}),
		).toBe(true);
	});

	it("does not seek when the clamped media target is already correct", () => {
		expect(
			shouldSeekWebcamMedia({
				desiredTime: 1 / 60,
				isPlaying: false,
				isSeeking: false,
				previousTimelineTime: 0,
				timelineTime: 0,
				webcamCurrentTime: 1 / 60,
			}),
		).toBe(false);
	});
});

describe("isWebcamMediaSynchronized", () => {
	it("waits for current frame data and a completed seek", () => {
		expect(
			isWebcamMediaSynchronized({
				currentTime: 10,
				targetTime: 10,
				readyState: 1,
				isSeeking: false,
			}),
		).toBe(false);
		expect(
			isWebcamMediaSynchronized({
				currentTime: 10,
				targetTime: 10,
				readyState: 2,
				isSeeking: true,
			}),
		).toBe(false);
	});

	it("accepts a loaded webcam only when it is anchored to the timeline", () => {
		expect(
			isWebcamMediaSynchronized({
				currentTime: 9.95,
				targetTime: 10,
				readyState: 2,
				isSeeking: false,
			}),
		).toBe(true);
		expect(
			isWebcamMediaSynchronized({
				currentTime: 9.5,
				targetTime: 10,
				readyState: 2,
				isSeeking: false,
			}),
		).toBe(false);
	});
});

describe("imported webcam visibility", () => {
	it("hides screen-only spans and uses source-time boundaries", () => {
		const webcam = {
			visibleRanges: [
				{ startMs: 1200, endMs: 2000 },
				{ startMs: 4000, endMs: 5000 },
			],
		};
		expect(isWebcamVisibleAtSourceTime(webcam, 1)).toBe(false);
		expect(isWebcamVisibleAtSourceTime(webcam, 1.2)).toBe(true);
		expect(isWebcamVisibleAtSourceTime(webcam, 2)).toBe(false);
		expect(isWebcamVisibleAtSourceTime(webcam, 4.5)).toBe(true);
		expect(isWebcamVisibleAtSourceTime({ visibleRanges: [] }, 0)).toBe(false);
		expect(isWebcamVisibleAtSourceTime({}, 0)).toBe(true);
	});
});

describe("webcam startup and source changes", () => {
	it("keeps a decoded first frame even when the initial seek is clamped back to zero", () => {
		const video = { duration: 6, currentTime: 0, readyState: 1 };
		expect(getWebcamSeekTime(0, video)).toBe(1 / 60);
		video.readyState = 4;
		for (const landed of [0, 0.001, 1 / 60]) {
			video.currentTime = landed;
			const desiredTime = getWebcamSeekTime(0, video);
			expect(desiredTime).toBe(landed);
			expect(
				shouldSeekWebcamMedia({
					desiredTime,
					isPlaying: false,
					isSeeking: false,
					previousTimelineTime: 0,
					timelineTime: 0,
					webcamCurrentTime: landed,
				}),
			).toBe(false);
		}
	});

	it("still seeks on rewind and respects nonzero targets and short clips", () => {
		const video = { duration: 6, currentTime: 3, readyState: 4 };
		expect(getWebcamSeekTime(0, video)).toBe(1 / 60);
		expect(getWebcamSeekTime(0.007, video)).toBe(0.007);
		expect(getWebcamSeekTime(0, { ...video, duration: 0.014 })).toBe(0.014);
		expect(getWebcamSeekTime(0, { ...video, duration: Number.NaN })).toBe(0);
	});

	it("picks up decoded dimensions without another event and rejects previous media", () => {
		const video = {
			src: "camera-b",
			currentSrc: "camera-b",
			readyState: 2,
			videoWidth: 640,
			videoHeight: 360,
		};
		expect(decodedWebcamSize(video)).toEqual({ width: 640, height: 360 });
		expect(decodedWebcamSize(null)).toBeNull();
		expect(decodedWebcamSize({ ...video, currentSrc: "camera-a" })).toBeNull();
		expect(decodedWebcamSize({ ...video, readyState: 1 })).toBeNull();
		expect(decodedWebcamSize({ ...video, videoWidth: 0 })).toBeNull();
		expect(decodedWebcamSize({ ...video, videoHeight: 0 })).toBeNull();
	});
});

describe("camera seek completion", () => {
	it.each([
		[1 / 60, 1 / 30],
		[0.012, 0],
		[0.012, 0.033],
		[0.025, 0],
		[0.2, 0.233],
	])("does not keep requesting %s after landing at %s", (target, firstSample) => {
		const writer = createWebcamSeeker();
		const requests: number[] = [];
		let position = 1;
		const video = {
			seeking: false,
			readyState: 4,
			get currentTime() {
				return position;
			},
			set currentTime(time) {
				requests.push(time);
				position = time === target ? firstSample : time;
			},
		};
		for (let i = 0; i < 6; i++) {
			writer.sync(video, target, true);
		}
		expect(requests).toEqual([target]);
		writer.sync(video, 1.25, true);
		expect(video.currentTime).toBe(1.25);
		writer.sync(video, target, true);
		writer.sync(video, target, false);
		position = 3;
		writer.sync(video, target, true);
		writer.sync(video, target, false);
		writer.reset();
		writer.sync(video, target, true);
		expect(requests).toEqual([target, 1.25, target, target, target]);
	});

	it("lets an intervening no-write trim invalidate a previous clamped result", () => {
		const writer = createWebcamSeeker();
		const calls: number[] = [];
		let at = 0;
		const video = {
			seeking: false,
			readyState: 4,
			get currentTime() {
				return at;
			},
			set currentTime(value) {
				calls.push(value);
				at = calls.length === 1 ? 0.033 : value;
			},
		};
		writer.sync(video, 0.012, true);
		// A readiness event can beat the seeked notification.
		writer.sync(video, 0.012, true);
		expect(calls).toEqual([0.012]);
		writer.sync(video, 0.033, false);
		writer.sync(video, 0.012, true);
		expect(calls).toEqual([0.012, 0.012]);
		expect(at).toBe(0.012);
	});

	it("respects a nonzero first seekable time, even after the seekable range expands", () => {
		let first = 0.2;
		const video = {
			duration: 6,
			currentTime: 0.2,
			readyState: 4,
			seekable: { length: 1, start: () => first },
		};
		expect(getWebcamSeekTime(0, video)).toBe(0.2);
		expect(getWebcamSeekTime(0.012, video)).toBe(0.2);
		expect(getWebcamSeekTime(0.5, video)).toBe(0.5);
		first = 0;
		expect(getWebcamSeekTime(0.012, video)).toBe(0.012);
	});

	it.each([
		0, 0.005, 0.012,
	])("starts a metadata-only clip at the first legal sample for target %s", (target) => {
		for (let at of [0, 0.2]) {
			const writer = createWebcamSeeker();
			const calls: number[] = [];
			const video = {
				duration: 6,
				readyState: 1,
				seeking: false,
				seekable: { length: 1, start: () => 0.2, end: () => 6 },
				get currentTime() {
					return at;
				},
				set currentTime(value) {
					calls.push(value);
					if (value < 0.2) throw new Error("Outside the seekable range");
					at = value;
				},
			};
			for (let i = 0; i < 3; i++) writer.sync(video, getWebcamSeekTime(target, video), true);
			expect(calls).toEqual([0.2]);
			video.readyState = 4;
			expect(
				isWebcamMediaSynchronized({
					currentTime: at,
					targetTime: getWebcamSeekTime(target, video),
					isSeeking: video.seeking,
					readyState: video.readyState,
				}),
			).toBe(true);
		}
	});

	it.each([
		3, 0.012,
	])("corrects paused drift at %s if playback advanced before completion", (target) => {
		const writer = createWebcamSeeker();
		const video = { currentTime: 0, readyState: 4, seeking: false };
		writer.sync(video, target, true, true);
		video.currentTime = target + 0.05;
		writer.sync(video, target, true, false);
		expect(video.currentTime).toBe(target);
	});

	it("waits for seekable metadata and requests an unchanged target once on progress", () => {
		const writer = createWebcamSeeker();
		const calls: number[] = [];
		const video = {
			seeking: false,
			readyState: 1,
			seekable: { length: 0, start: () => 0, end: () => 6 },
			get currentTime() {
				return 0;
			},
			set currentTime(value) {
				calls.push(value);
			},
		};
		writer.sync(video, 1 / 60, true);
		expect(calls).toEqual([]);
		video.seekable.length = 1;
		writer.sync(video, 1 / 60, true);
		writer.sync(video, 1 / 60, true);
		expect(calls).toEqual([1 / 60]);
	});

	it.each([
		3.1, 1,
	])("retries a paused trim when the seekable end advances from %s", (initialEnd) => {
		const writer = createWebcamSeeker();
		const calls: number[] = [];
		let end = initialEnd;
		let at = 0;
		const video = {
			readyState: 4,
			seeking: false,
			seekable: { length: 1, start: () => 0, end: () => end },
			get currentTime() {
				return at;
			},
			set currentTime(value) {
				calls.push(value);
				at = Math.min(end, value);
			},
		};
		writer.sync(video, 3.15, true);
		writer.sync(video, 3.15, true);
		expect(at).toBe(initialEnd);
		expect(calls).toEqual([3.15]);
		end = 4;
		writer.sync(video, 3.15, true);
		expect(at).toBe(3.15);
		expect(calls).toEqual([3.15, 3.15]);
	});

	it("retries once for each closer seekable endpoint before the target becomes available", () => {
		const writer = createWebcamSeeker();
		let at = 0;
		let end = 1;
		const requests: number[] = [];
		const video = {
			readyState: 4,
			seeking: false,
			seekable: {
				length: 2,
				start: (i: number) => (i === 0 ? 0 : 6),
				end: (i: number) => (i === 0 ? end : 7),
			},
			get currentTime() {
				return at;
			},
			set currentTime(value) {
				requests.push(value);
				at = Math.min(value, end);
			},
		};
		for (end of [1, 3.1, 4]) {
			for (let i = 0; i < 4; i++) writer.sync(video, 3.15, true);
			expect(at).toBe(Math.min(end, 3.15));
		}
		expect(requests).toEqual([3.15, 3.15, 3.15]);
	});

	it("allows a later seek after rejection, while waiting for pending and decoded frames", () => {
		const writer = createWebcamSeeker();
		let attempts = 0;
		const video = {
			seeking: true,
			readyState: 1,
			get currentTime() {
				return 0;
			},
			set currentTime(time) {
				attempts++;
				if (attempts === 1) throw new Error(String(time));
			},
		};
		writer.sync(video, 0.012, true);
		expect(attempts).toBe(0);
		video.seeking = false;
		writer.sync(video, 0.012, true);
		writer.sync(video, 0.012, true);
		writer.sync(video, 0.012, false);
		writer.sync(video, 0.012, true);
		expect(attempts).toBe(2);
		video.readyState = 4;
		writer.sync(video, 0.012, false);
		writer.sync(video, 0.012, true);
		expect(attempts).toBe(2);
	});
});
