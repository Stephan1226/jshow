import path from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { captionRecordingPath } from "../captions/audioStatus";

const state = vi.hoisted(() => ({
	trusted: vi.fn(),
	resolve: vi.fn(),
	probe: vi.fn(),
	candidates: vi.fn(),
	handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
	generate: vi.fn(),
	remove: vi.fn(),
	pickFile: vi.fn(),
	approveLiteral: vi.fn(),
	approveSelected: vi.fn(),
	setProjectPath: vi.fn(),
}));
vi.mock("electron", () => ({
	ipcMain: {
		handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) =>
			state.handlers.set(name, handler),
	},
	BrowserWindow: { getAllWindows: () => [] },
	dialog: { showOpenDialog: state.pickFile },
}));
vi.mock("../../trustedRenderer", () => ({ isTrustedRenderer: state.trusted }));
vi.mock("../../mediaPreviewProbe", () => ({ probePreviewFile: state.probe }));
vi.mock("../captions/generate", () => ({
	generateAutoCaptionsFromVideo: state.generate,
	resolveCaptionAudioCandidates: state.candidates,
}));
vi.mock("../captions/captionModels", () => ({
	deleteCaptionModel: state.remove,
	downloadCaptionModel: vi.fn(),
	getCaptionModelStatus: vi.fn(),
	sendCaptionModelDownloadProgress: vi.fn(),
}));
vi.mock("../captions/parakeetModel", () => ({
	deleteParakeetModel: state.remove,
	downloadParakeetModel: vi.fn(),
	getParakeetModelStatus: vi.fn(),
	sendParakeetModelDownloadProgress: vi.fn(),
}));
vi.mock("../captions/whisper", () => ({
	deleteWhisperSmallModel: state.remove,
	downloadWhisperSmallModel: vi.fn(),
	getWhisperSmallModelStatus: vi.fn(),
	sendWhisperModelDownloadProgress: vi.fn(),
}));
vi.mock("../constants", () => ({
	LEGACY_PROJECT_FILE_EXTENSIONS: [],
	PROJECT_FILE_EXTENSION: "jshow",
}));
vi.mock("../project/manager", () => ({
	hasProjectFileExtension: vi.fn(),
	loadProjectFromPath: vi.fn(),
	rememberApprovedLocalReadPath: state.approveSelected,
	resolveInspectableMediaPath: state.resolve,
}));
vi.mock("../state", () => ({ setCurrentProjectPath: state.setProjectPath }));
vi.mock("../utils", () => ({
	approveUserPath: state.approveLiteral,
	getRecordingsDirPath: vi.fn().mockResolvedValue("/unavailable-recordings"),
	getDirectoryForDialog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./wallpaperVideo", () => ({ registerWallpaperVideoHandler: vi.fn() }));

import { registerCaptionHandlers } from "./captions";

beforeEach(() => {
	state.handlers.clear();
	state.trusted.mockReset().mockReturnValue(true);
	state.resolve.mockReset().mockImplementation(async (file: string) => file);
	state.probe.mockReset().mockResolvedValue({ status: "parsed" });
	state.candidates
		.mockReset()
		.mockResolvedValue([{ path: "/recordings/movie.mp4", label: "recording" }]);
	state.generate.mockReset();
	state.remove.mockReset();
	state.pickFile.mockReset();
	state.approveLiteral.mockClear();
	state.approveSelected.mockClear();
	state.setProjectPath.mockClear();
	registerCaptionHandlers();
});

it("approves a timeline import without clearing the open project path", async () => {
	state.pickFile.mockResolvedValue({ canceled: false, filePaths: ["/selected.mp4"] });
	const pick = state.handlers.get("open-video-file-picker")!;
	await expect(pick({}, { preserveProjectPath: true })).resolves.toMatchObject({
		success: true,
		kind: "media",
		path: "/selected.mp4",
	});
	expect(state.approveSelected).toHaveBeenCalledExactlyOnceWith("/selected.mp4");
	expect(state.pickFile).toHaveBeenCalledWith(
		expect.objectContaining({ defaultPath: undefined }),
	);
	expect(state.setProjectPath).not.toHaveBeenCalled();

	await expect(pick({})).resolves.toMatchObject({ success: true, kind: "media" });
	expect(state.approveLiteral).toHaveBeenCalledExactlyOnceWith("/selected.mp4");
	expect(state.setProjectPath).toHaveBeenCalledExactlyOnceWith(null);
});

it("blocks generation while another window removes a model, then releases the lock", async () => {
	let finish!: () => void;
	state.remove.mockImplementationOnce(
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	const removing = state.handlers.get("delete-caption-model")!({}, "whisper-base");
	expect(
		await state.handlers.get("generate-auto-captions")!({}, { captionModelId: "whisper-base" }),
	).toMatchObject({ success: false });
	expect(state.generate).not.toHaveBeenCalled();
	finish();
	expect(await removing).toEqual({ success: true });
	state.generate.mockResolvedValue({ cues: [], audioSourceLabel: "recording" });
	expect(
		await state.handlers.get("generate-auto-captions")!({}, { captionModelId: "whisper-base" }),
	).toMatchObject({ success: true });
});

it("blocks model removal during generation and releases the lock after generation failure", async () => {
	let fail!: (reason: Error) => void;
	state.generate.mockImplementationOnce(
		() =>
			new Promise((_resolve, reject) => {
				fail = reject;
			}),
	);
	const generation = state.handlers.get("generate-auto-captions")!(
		{},
		{ captionModelId: "whisper-base" },
	);
	expect(await state.handlers.get("delete-caption-model")!({}, "whisper-base")).toMatchObject({
		success: false,
	});
	expect(state.remove).not.toHaveBeenCalled();
	const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
	try {
		fail(new Error("Transcription stopped"));
		expect(await generation).toMatchObject({ success: false });
	} finally {
		consoleError.mockRestore();
	}
	state.remove.mockResolvedValue(undefined);
	expect(await state.handlers.get("delete-caption-model")!({}, "whisper-base")).toEqual({
		success: true,
	});
});

it("probes only an approved local recording for the app document", async () => {
	const status = state.handlers.get("get-caption-audio-status")!;
	state.trusted.mockReturnValueOnce(false);
	for (const invalid of [
		"/untrusted.mp4",
		null,
		"",
		{},
		"https://invalid.example/a.mp4",
		"relative.mp4",
		"//unavailable.invalid/share/movie.mp4",
		String.raw`\\unavailable.invalid\share\movie.mp4`,
		"/recordings/../movie.mp4",
	]) {
		expect(await status({}, invalid)).toBe("unknown");
	}
	expect(state.resolve).not.toHaveBeenCalled();
	state.resolve.mockResolvedValueOnce(null);
	expect(await status({}, "/unapproved.mp4")).toBe("unknown");
	expect(state.probe).not.toHaveBeenCalled();
	state.resolve.mockResolvedValueOnce("/recordings/movie.mp4");
	expect(await status({}, "/approved-alias.mp4")).toBe("unknown");
	expect(state.probe).not.toHaveBeenCalled();
	expect(state.candidates).not.toHaveBeenCalled();
	expect(await status({}, "/recordings/movie.mp4")).toBe("missing");
	expect(state.probe).toHaveBeenCalledExactlyOnceWith(
		"/recordings/movie.mp4",
		expect.any(AbortSignal),
	);
});
it.each([
	"failed",
	"skipped",
	"timed-out",
	"unavailable",
])("leaves uncertain %s audio for the normal extraction path", async (status) => {
	state.probe.mockResolvedValue({ status });
	expect(await state.handlers.get("get-caption-audio-status")!({}, "/movie.mp4")).toBe("unknown");
	expect(state.candidates).not.toHaveBeenCalled();
});
it.each([
	"microphone audio sidecar",
	"system audio sidecar",
])("does not discard a %s", async (label) => {
	state.candidates.mockResolvedValue([
		{ path: "/movie.mp4", label: "recording" },
		{ path: "/alternative", label },
	]);
	expect(await state.handlers.get("get-caption-audio-status")!({}, "/movie.mp4")).toBe("unknown");
});
it("accepts uncommon audio codecs and never treats a probe failure as a missing track", async () => {
	const check = state.handlers.get("get-caption-audio-status")!;
	state.probe.mockResolvedValueOnce({ status: "parsed", audioCodec: "other" });
	expect(await check({}, "/movie.mp4")).toBe("track");
	state.probe.mockRejectedValueOnce(new Error("not available"));
	expect(await check({}, "/movie.mp4")).toBe("unknown");
	state.candidates.mockRejectedValueOnce(new Error("changed"));
	expect(await check({}, "/movie.mp4")).toBe("unknown");
});

it.each([
	"resolve",
	"probe",
	"candidates",
] as const)("limits %s and performs no subsequent inspection after expiry", async (stage) => {
	vi.useFakeTimers();
	try {
		let finish!: (result: unknown) => void;
		state[stage].mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const checking = state.handlers.get("get-caption-audio-status")!({}, "/movie.mp4");
		await vi.advanceTimersByTimeAsync(4000);
		expect(await checking).toBe("unknown");
		finish(
			stage === "resolve"
				? "/movie.mp4"
				: stage === "probe"
					? { status: "parsed" }
					: [
							{ path: "/movie.mp4", label: "recording" },
							{ path: "/webcam.mp4", label: "linked webcam recording" },
						],
		);
		await vi.advanceTimersByTimeAsync(0);
		expect(state.resolve).toHaveBeenCalledOnce();
		expect(state.probe).toHaveBeenCalledTimes(stage === "resolve" ? 0 : 1);
		expect(state.candidates).toHaveBeenCalledTimes(stage === "candidates" ? 1 : 0);
		expect(await state.handlers.get("get-caption-audio-status")!({}, "/movie.mp4")).toBe(
			"missing",
		);
	} finally {
		vi.useRealTimers();
	}
});
it("only rules out silent webcams that can be inspected with permission", async () => {
	const check = state.handlers.get("get-caption-audio-status")!;
	state.candidates.mockResolvedValue([
		{ path: "/movie.mp4", label: "recording" },
		{ path: "/camera.mp4", label: "linked webcam recording" },
	]);
	expect(await check({}, "/movie.mp4")).toBe("missing");
	expect(state.resolve).toHaveBeenLastCalledWith("/camera.mp4", expect.any(AbortSignal));
	state.probe
		.mockResolvedValueOnce({ status: "parsed" })
		.mockResolvedValueOnce({ status: "parsed", audioCodec: "aac" });
	expect(await check({}, "/movie.mp4")).toBe("track");
	state.resolve.mockResolvedValueOnce("/movie.mp4").mockResolvedValueOnce(null);
	expect(await check({}, "/movie.mp4")).toBe("unknown");
	expect(state.probe).toHaveBeenCalledTimes(5);
});

it("accepts decoded Windows file URLs without probing shares or parent segments", () => {
	expect(captionRecordingPath("C:/Videos/한글.mp4", path.win32)).toBe(
		String.raw`C:\Videos\한글.mp4`,
	);
	for (const value of [
		"//host/share/file.mp4",
		String.raw`\\host\share\file.mp4`,
		"C:/app/../file.mp4",
		"D:relative.mp4",
	])
		expect(captionRecordingPath(value, path.win32)).toBeNull();
});
