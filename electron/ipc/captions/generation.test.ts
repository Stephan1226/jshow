import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	access: vi.fn(),
	exec: vi.fn(),
	readFile: vi.fn(),
	stat: vi.fn(),
	rm: vi.fn(),
	mkdtemp: vi.fn(),
	companions: vi.fn(),
	delay: vi.fn(),
	session: vi.fn(),
	parakeet: vi.fn(),
	managedModel: vi.fn(),
	recordAppProcessDiagnostic: vi.fn(),
}));
vi.mock("../mediaToolProcess", async (importOriginal) => ({
	...(await importOriginal<typeof import("../mediaToolProcess")>()),
	runMediaTool: async (...args: unknown[]) => (await mocks.exec(...args)) ?? { stderr: "" },
}));
vi.mock("node:fs/promises", () => ({
	default: {
		access: mocks.access,
		readFile: mocks.readFile,
		stat: mocks.stat,
		rm: mocks.rm,
		mkdtemp: mocks.mkdtemp,
	},
}));
vi.mock("electron", () => ({ app: { getPath: () => "/tmp" } }));
vi.mock("../ffmpeg/binary", () => ({ getFfmpegBinaryPath: () => "/ffmpeg" }));
vi.mock("../paths/binaries", () => ({ getBundledWhisperExecutableCandidates: () => ["/whisper"] }));
vi.mock("../project/session", () => ({ resolveRecordingSession: mocks.session }));
vi.mock("../recording/diagnostics", () => ({
	getUsableCompanionAudioCandidates: mocks.companions,
	getCompanionAudioStartDelayMs: mocks.delay,
}));
vi.mock("../register/exportDiagnostics", () => ({
	recordAppProcessDiagnostic: mocks.recordAppProcessDiagnostic,
}));
vi.mock("../utils", () => ({ normalizeVideoSourcePath: (value: string) => value }));

vi.mock("./parakeet", () => ({ transcribeParakeetAudio: mocks.parakeet }));
vi.mock("./captionModels", () => ({ resolveInstalledCaptionModel: mocks.managedModel }));
vi.mock("./parakeetModel", () => ({
	getParakeetModelStatus: async () => ({ success: true, exists: true, path: "/parakeet-model" }),
}));

import { generateAutoCaptionsFromVideo } from "./generate";
import * as captionSegmentation from "./segment";

const options = { videoPath: "/video.mp4", whisperModelPath: "/model.bin" };
const srt = "1\n00:00:00,000 --> 00:00:02,000\nHello world.\n";
const json = JSON.stringify({
	transcription: [
		{
			offsets: { from: 0, to: 2000 },
			text: "Hello world.",
			tokens: [
				{ text: "Hello", offsets: { from: 0, to: 900 } },
				{ text: " world.", offsets: { from: 900, to: 2000 } },
			],
		},
	],
});

beforeEach(() => {
	vi.clearAllMocks();
	mocks.parakeet.mockReset();
	mocks.access.mockReset().mockResolvedValue(undefined);
	mocks.managedModel
		.mockReset()
		.mockResolvedValue({ id: "whisper-base", engine: "whisper", path: "/verified/base.bin" });
	mocks.session.mockReset().mockResolvedValue(null);
	mocks.companions.mockReset().mockResolvedValue([]);
	mocks.delay.mockReset().mockResolvedValue(null);
	mocks.exec.mockReset().mockResolvedValue({ stderr: "" });
	mocks.readFile
		.mockReset()
		.mockImplementation(async (file: string) => (file.endsWith(".json") ? json : srt));
	mocks.stat.mockReset().mockResolvedValue({ size: 44 + 2 * 32000 });
	mocks.rm.mockReset().mockResolvedValue(undefined);
	mocks.mkdtemp.mockReset().mockResolvedValue("/temp/private-caption-job");
});

const whisperPath = path.resolve("/whisper");
const whisperCalls = () => mocks.exec.mock.calls.filter(([file]) => file === whisperPath);

describe("caption generation pipeline", () => {
	it.each([
		{ minutes: 2, expectedMinutes: 30 },
		{ minutes: 40, expectedMinutes: 120 },
	])("gives Whisper $expectedMinutes minutes for $minutes minutes of extracted PCM", async ({
		minutes,
		expectedMinutes,
	}) => {
		mocks.stat.mockResolvedValue({ size: 44 + minutes * 60 * 32_000 });
		await generateAutoCaptionsFromVideo(options);
		expect(whisperCalls()).toHaveLength(1);
		expect(whisperCalls()[0][2]).toMatchObject({ timeout: expectedMinutes * 60_000 });
	});

	it("transcribes both sidecars independently, preserving the microphone delay", async () => {
		mocks.companions.mockResolvedValue([
			{
				platform: "mac",
				micPath: "/video.mic.wav",
				systemPath: "/video.system.wav",
				usablePaths: ["/video.system.wav", "/video.mic.wav"],
			},
		]);
		mocks.delay.mockResolvedValue(450);
		const result = await generateAutoCaptionsFromVideo(options);
		expect(result.audioSourceLabel).toBe("microphone and system audio");
		expect(whisperCalls()).toHaveLength(2);
		expect(mocks.exec.mock.calls.some(([, args]) => args.includes("/video.system.wav"))).toBe(
			true,
		);
		expect(mocks.exec.mock.calls[0][1]).toEqual(
			expect.arrayContaining(["-i", "/video.mic.wav", "-af", "adelay=450:all=1"]),
		);
	});

	it("falls back to embedded audio when the microphone cannot be extracted", async () => {
		mocks.companions.mockResolvedValue([
			{
				platform: "mac",
				micPath: "/video.mic.wav",
				systemPath: "/video.system.wav",
				usablePaths: ["/video.mic.wav"],
			},
		]);
		mocks.exec.mockImplementation(async (_file: string, args: string[]) => {
			if (args.includes("/video.mic.wav")) throw new Error("unreadable microphone");
			return { stderr: "" };
		});
		expect((await generateAutoCaptionsFromVideo(options)).cues[0].text).toBe("Hello world.");
		expect(mocks.recordAppProcessDiagnostic).toHaveBeenCalledWith(
			"warn",
			expect.stringContaining(
				'"source":"microphone audio sidecar","reason":"extraction-failed"',
			),
		);
	});

	it.each([
		"",
		"0:a:0",
	])("reports no audio only for a missing FFmpeg stream (%s)", async (map) => {
		mocks.exec.mockRejectedValue(
			Object.assign(new Error("FFmpeg exited"), {
				code: 234,
				stderr: `Input #0, mov, from '/private/video.mp4':\r\nStream map '${map}' matches no streams.\r\n`,
			}),
		);
		await expect(generateAutoCaptionsFromVideo(options)).rejects.toThrow("No audio was found");
		expect(mocks.recordAppProcessDiagnostic).toHaveBeenCalledExactlyOnceWith(
			"warn",
			'[caption-audio] {"outcome":"failed","failures":[{"source":"recording","reason":"no-audio-stream","code":234}]}',
		);
		expect(whisperCalls()).toHaveLength(0);
	});

	it("reports an unreadable recording separately and omits its path", async () => {
		mocks.access.mockImplementation(async (file: string) => {
			if (file === options.videoPath)
				throw Object.assign(new Error("Access denied to /private/video.mp4"), {
					code: "EACCES",
				});
		});
		await expect(generateAutoCaptionsFromVideo(options)).rejects.toThrow("could not read");
		expect(mocks.recordAppProcessDiagnostic).toHaveBeenCalledExactlyOnceWith(
			"warn",
			'[caption-audio] {"outcome":"failed","failures":[{"source":"recording","reason":"source-unreadable","code":"EACCES"}]}',
		);
		expect(mocks.exec).not.toHaveBeenCalled();
	});

	it("reports an FFmpeg extraction failure even if another track has no audio", async () => {
		mocks.companions.mockResolvedValue([
			{
				platform: "win32",
				micPath: "/video.mic.wav",
				systemPath: "/video.system.wav",
				usablePaths: ["/video.mic.wav"],
			},
		]);
		mocks.exec.mockImplementation(async (_file: string, args: string[]) => {
			throw Object.assign(new Error("FFmpeg exited"), {
				code: 1,
				stderr: args.includes("/video.mic.wav")
					? "Invalid data found when processing input /private/recording.mic.wav"
					: "Stream map '' matches no streams.",
			});
		});
		await expect(generateAutoCaptionsFromVideo(options)).rejects.toThrow(
			"could not extract audio",
		);
		expect(mocks.recordAppProcessDiagnostic.mock.calls).toEqual([
			[
				"warn",
				'[caption-audio] {"outcome":"failed","failures":[{"source":"microphone audio sidecar","reason":"extraction-failed","code":1}]}',
			],
			[
				"warn",
				'[caption-audio] {"outcome":"failed","failures":[{"source":"recording","reason":"no-audio-stream","code":1}]}',
			],
		]);
		expect(whisperCalls()).toHaveLength(0);
	});

	it("extracts mono audio, transcribes, segments word timings and cleans up", async () => {
		const result = await generateAutoCaptionsFromVideo(options);
		expect(result.cues[0].text).toBe("Hello world.");
		expect(result.cues[0].words).toHaveLength(2);
		expect(mocks.exec.mock.calls[0][1]).toEqual(
			expect.arrayContaining(["-ac", "1", "-ar", "16000"]),
		);
		expect(whisperCalls()).toHaveLength(1);
		expect(whisperCalls()[0][1]).toEqual(expect.arrayContaining(["-mc", "0"]));
		expect(mocks.exec.mock.calls[0][1].at(-1)).toBe(
			path.join("/temp/private-caption-job", "input.wav"),
		);
		expect(mocks.rm).toHaveBeenCalledTimes(1);
		expect(mocks.rm).toHaveBeenCalledWith("/temp/private-caption-job", {
			recursive: true,
			force: true,
			maxRetries: 3,
		});
	});

	it("uses the selected managed model over stale engine paths and requests word timestamps", async () => {
		const result = await generateAutoCaptionsFromVideo({
			videoPath: "/video.mp4",
			captionModelId: "whisper-base",
			engine: "parakeet",
			parakeetModelPath: "/stale/parakeet",
		});
		expect(mocks.managedModel).toHaveBeenCalledWith("whisper-base");
		expect(mocks.parakeet).not.toHaveBeenCalled();
		expect(whisperCalls()[0][1]).toEqual(
			expect.arrayContaining(["-m", "/verified/base.bin", "-ojf", "-l", "auto"]),
		);
		expect(result.cues[0].words?.[0]).toMatchObject({ text: "Hello", startMs: 0, endMs: 900 });
	});
	it("does not start transcription if the selected installation is unavailable", async () => {
		mocks.managedModel.mockRejectedValue(
			new Error("Download the selected caption model first."),
		);
		await expect(
			generateAutoCaptionsFromVideo({
				videoPath: "/video.mp4",
				captionModelId: "whisper-small",
			}),
		).rejects.toThrow("Download");
		expect(whisperCalls()).toHaveLength(0);
	});

	it("retries SRT only for a runtime that rejects full JSON", async () => {
		mocks.exec.mockImplementation(async (file: string, args: string[]) => {
			if (file === whisperPath && args.includes("-ojf"))
				throw new Error("unknown argument: -ojf");
			return { stderr: "" };
		});
		expect((await generateAutoCaptionsFromVideo(options)).cues).toHaveLength(1);
		expect(whisperCalls()).toHaveLength(2);
		expect(whisperCalls()[1][1]).not.toContain("-ojf");
	});

	it("keeps transcription when optional silence detection fails", async () => {
		mocks.exec.mockImplementation(async (_file: string, args: string[]) => {
			if (args.includes("-af")) throw new Error("silence filter failed");
			return { stderr: "" };
		});
		expect((await generateAutoCaptionsFromVideo(options)).cues[0].text).toBe("Hello world.");
	});

	it("still returns the transcript when both segmentation attempts fail", async () => {
		const segment = vi
			.spyOn(captionSegmentation, "segmentCuesIntoPhrases")
			.mockImplementation(() => {
				throw new Error("segmentation unavailable");
			});
		try {
			expect((await generateAutoCaptionsFromVideo(options)).cues[0].text).toBe(
				"Hello world.",
			);
		} finally {
			segment.mockRestore();
		}
	});

	it("keeps Parakeet phrase boundaries and word timings when silence detection fails", async () => {
		mocks.managedModel.mockResolvedValue({
			id: "parakeet-en",
			engine: "parakeet",
			path: "/verified/parakeet",
		});
		const words = [
			{ text: "Hello", startMs: 0, endMs: 900 },
			{ text: "world.", startMs: 1000, endMs: 1800, leadingSpace: true },
			{ text: "Next", startMs: 2500, endMs: 3000, leadingSpace: true },
			{ text: "phrase.", startMs: 3100, endMs: 3900, leadingSpace: true },
		];
		mocks.parakeet.mockResolvedValue([
			{
				id: "caption-1",
				startMs: 0,
				endMs: 3900,
				text: "Hello world. Next phrase.",
				words,
			},
		]);
		mocks.exec.mockImplementation(async (_file: string, args: string[]) => {
			if (args.includes("-af")) throw new Error("silence filter failed");
			return { stderr: "" };
		});
		const result = await generateAutoCaptionsFromVideo({
			videoPath: "/video.mp4",
			captionModelId: "parakeet-en",
		});
		expect(result.cues.map(({ text }) => text)).toEqual(["Hello world.", "Next phrase."]);
		expect(
			result.cues
				.flatMap((cue) => cue.words ?? [])
				.map(({ text, startMs, endMs }) => ({
					text,
					startMs,
					endMs,
				})),
		).toEqual(words.map(({ text, startMs, endMs }) => ({ text, startMs, endMs })));
	});
});

it("falls back to linked webcam audio when mic exists and other secondary sources fail", async () => {
	mocks.session.mockResolvedValue({ webcamPath: "/webcam.mp4" });
	mocks.companions.mockResolvedValue([
		{
			platform: "mac",
			micPath: "/video.mic.wav",
			systemPath: "/video.system.wav",
			usablePaths: ["/video.mic.wav", "/video.system.wav"],
		},
	]);
	mocks.exec.mockImplementation(async (file: string, args: string[]) => {
		if (file === "/ffmpeg" && args.includes("pcm_s16le")) {
			const source = args[args.indexOf("-i") + 1];
			if (source === "/video.mp4" || source === "/video.system.wav")
				throw new Error("No audio");
		}
		return { stderr: "" };
	});
	const result = await generateAutoCaptionsFromVideo(options);
	expect(result.cues.length).toBeGreaterThan(0);
	expect(
		mocks.exec.mock.calls.some(
			([file, args]) => file === "/ffmpeg" && args.includes("/webcam.mp4"),
		),
	).toBe(true);
});

describe("canceling a caption request", () => {
	it("retains normal source lookup when cancellation is available", async () => {
		const signal = new AbortController().signal;
		const result = await generateAutoCaptionsFromVideo(options, signal);
		expect(mocks.companions).toHaveBeenCalledWith(options.videoPath, undefined);
		expect(mocks.session).toHaveBeenCalledWith(options.videoPath, undefined);
		expect(result.cues[0].text).toBe("Hello world.");
	});
	it("does not wait for metadata on a disconnected volume or start extraction later", async () => {
		const controller = new AbortController();
		let resume!: () => void;
		mocks.companions.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					resume = () => resolve([]);
				}),
		);
		const job = generateAutoCaptionsFromVideo(options, controller.signal);
		controller.abort();
		await expect(job).rejects.toMatchObject({ name: "AbortError" });
		resume();
		await new Promise((resolve) => setImmediate(resolve));
		expect(mocks.exec).not.toHaveBeenCalled();
		expect(mocks.mkdtemp).not.toHaveBeenCalled();
	});
	it("skips all preparation once shutdown is committed", async () => {
		const controller = new AbortController();
		controller.abort();
		await expect(
			generateAutoCaptionsFromVideo(options, controller.signal),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(mocks.exec).not.toHaveBeenCalled();
		expect(mocks.mkdtemp).not.toHaveBeenCalled();
	});

	it("stops Whisper without retrying and releases the extracted file", async () => {
		const controller = new AbortController();
		mocks.exec.mockImplementation(async (file, args, config) => {
			expect(config.signal).toBe(controller.signal);
			if (file === whisperPath) {
				controller.abort();
				throw new Error("unknown argument -ojf");
			}
			return { stderr: "" };
		});
		await expect(
			generateAutoCaptionsFromVideo(options, controller.signal),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(whisperCalls()).toHaveLength(1);
		expect(mocks.rm).toHaveBeenCalledTimes(1);
	});

	it("does not run silence detection or the second track after the native window returns", async () => {
		const controller = new AbortController();
		mocks.companions.mockResolvedValue([
			{
				platform: "mac",
				micPath: "/video.mic.wav",
				systemPath: "/video.system.wav",
				usablePaths: ["/video.mic.wav", "/video.system.wav"],
			},
		]);
		mocks.parakeet.mockImplementationOnce(async (_wav, _model, signal) => {
			expect(signal).toBe(controller.signal);
			controller.abort();
			return [];
		});
		await expect(
			generateAutoCaptionsFromVideo({ videoPath: "/video.mp4" }, controller.signal),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(mocks.parakeet).toHaveBeenCalledTimes(1);
		expect(mocks.exec).toHaveBeenCalledTimes(1);
		expect(mocks.rm).toHaveBeenCalledTimes(1);
	});
});

describe("Parakeet caption generation", () => {
	it("defaults to installed Parakeet and preserves acoustic word timing", async () => {
		mocks.parakeet.mockResolvedValue([
			{
				id: "c",
				text: "Hello world.",
				startMs: 100,
				endMs: 1100,
				words: [
					{ text: "Hello", startMs: 100, endMs: 400 },
					{ text: "world.", startMs: 800, endMs: 1100, leadingSpace: true },
				],
			},
		]);
		const result = await generateAutoCaptionsFromVideo({ videoPath: "/video.mp4" });
		expect(mocks.parakeet).toHaveBeenCalledWith(
			expect.stringMatching(/\.wav$/),
			"/parakeet-model",
			undefined,
		);
		expect(whisperCalls()).toHaveLength(0);
		expect(result.cues[0].words?.map((word) => [word.startMs, word.endMs])).toEqual([
			[100, 400],
			[800, 1100],
		]);
	});
	it("removes only its isolated scratch directory on recognizer failure", async () => {
		mocks.parakeet.mockRejectedValueOnce(new Error("decode failed"));
		await expect(generateAutoCaptionsFromVideo({ videoPath: "/video.mp4" })).rejects.toThrow(
			"decode failed",
		);
		expect(mocks.rm.mock.calls).toEqual([
			["/temp/private-caption-job", { recursive: true, force: true, maxRetries: 3 }],
		]);
	});
	it("explicit Parakeet overrides a stale saved Whisper model", async () => {
		mocks.parakeet.mockResolvedValue([]);
		const result = await generateAutoCaptionsFromVideo({
			...options,
			engine: "parakeet",
			parakeetModelPath: "/new-model",
		});
		expect(mocks.parakeet).toHaveBeenCalledWith(expect.any(String), "/new-model", undefined);
		expect(whisperCalls()).toHaveLength(0);
		expect(result.cues).toEqual([]);
	});
});
