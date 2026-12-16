import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NativeStaticLayoutExportOptions as Options } from "./types";

const { exec, remove } = vi.hoisted(() => ({ exec: vi.fn(), remove: vi.fn() }));
vi.mock("../exportStream", () => ({
	isOwnedExportPath: (s: string) => s === "/scratch/owned.png",
	releaseOwnedExportPath: vi.fn(),
}));
vi.mock("electron", () => ({ app: { getPath: () => "/scratch" } }));
vi.mock("../../paths/binaries", () => ({ getPrebundledNativeHelperPath: () => "/unused" }));
vi.mock("../../ffmpeg/binary", () => ({ getFfprobeBinaryPath: async () => "/ffprobe" }));
vi.mock("./audio", () => ({ muxNativeVideoExportAudio: vi.fn() }));
vi.mock("./stream", () => ({ removeTemporaryExportFile: remove }));
vi.mock("./constants", () => ({ getNowMs: () => 0, execFileAsync: exec }));

import { encodeRenderPlan, exportRustMetal, verifyMetalOutput } from "./rustMetal";
import { nativeStaticLayoutExportSessions } from "./sessions";

const options: Options = {
	sessionId: "test",
	inputPath: "/private/movie.mp4",
	backgroundImagePath: "/private/bg.png",
	width: 640,
	height: 360,
	contentWidth: 640,
	contentHeight: 360,
	offsetX: 0,
	offsetY: 0,
	durationSec: 31 / 30,
	frameRate: 30,
	bitrate: 3_000_000,
	backgroundColor: "#000000",
	encodingMode: "balanced",
	audioOptions: { audioMode: "copy-source", audioSourcePath: "/private/audio.m4a" },
};
afterEach(() => {
	nativeStaticLayoutExportSessions.clear();
	vi.clearAllMocks();
});
describe("Rust helper lifecycle", () => {
	it("only sends a declarative render plan", () => {
		const json = encodeRenderPlan({
			...options,
			cursorAtlasPngDataUrl: "data:image/png;base64,xyz",
		});
		expect(json).not.toContain("/private");
		expect(json).not.toContain("base64");
		expect(JSON.parse(json)).toMatchObject({ width: 640, height: 360, frameRate: 30 });
		expect(() => encodeRenderPlan({ ...options, webcamInputPath: "/camera.mp4" })).toThrow(
			/layer/,
		);
	});
	it("registers cancellation before validation and rejects duplicate IDs", async () => {
		const verify = vi.fn(async () => {
			const session = nativeStaticLayoutExportSessions.get("test");
			expect(session).toBeTruthy();
			await expect(exportRustMetal(options, async () => options, vi.fn())).rejects.toThrow(
				/duplicate/,
			);
			if (session) session.terminating = true;
			return options;
		});
		await expect(exportRustMetal(options, verify, vi.fn())).rejects.toThrow(/cancelled/);
		expect(nativeStaticLayoutExportSessions.size).toBe(0);
		expect(remove.mock.calls.every(([p]) => p.startsWith("/scratch/jshow-metal-"))).toBe(true);
	});
	it("never spins up the renderer on unapproved input", async () => {
		await expect(
			exportRustMetal(
				options,
				async () => {
					throw new Error("disallowed");
				},
				vi.fn(),
			),
		).rejects.toThrow("disallowed");
		expect(nativeStaticLayoutExportSessions.size).toBe(0);
	});
	const video = {
		codec_type: "video",
		codec_name: "h264",
		width: 640,
		height: 360,
		nb_frames: "31",
		duration: "1.033333",
	};
	const sound = { codec_type: "audio", duration: "1.03" };
	it.each([
		[],
		[video],
		[sound],
		[{ ...video, width: 1 }, sound],
		[{ ...video, nb_frames: "30" }, sound],
		[{ ...video, duration: "0.53" }, sound],
	])("rejects a broken file after muxing %j", async (...streams) => {
		exec.mockResolvedValue({ stdout: JSON.stringify({ streams }) });
		await expect(verifyMetalOutput("/muxed.mp4", options)).rejects.toThrow("validation");
	});
	it("checks sample table and expected audio without decoding the video again", async () => {
		exec.mockResolvedValue({ stdout: JSON.stringify({ streams: [video, sound] }) });
		await expect(verifyMetalOutput("/muxed.mp4", options)).resolves.toBeUndefined();
		expect(exec.mock.calls[0][1]).not.toContain("-count_frames");
	});
});

it.each([
	"render-process-gone",
	"destroyed",
	"did-start-navigation",
])("aborts work and detaches listeners when the editor emits %s", async (event) => {
	const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false });
	const kill = vi.fn();
	const prepare = vi.fn(async () => {
		const session = nativeStaticLayoutExportSessions.get("test")!;
		session.currentProcess = { kill } as never;
		owner.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
		owner.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
		expect(kill).not.toHaveBeenCalled();
		owner.emit(event, { isMainFrame: true, isSameDocument: false });
		return options;
	});
	await expect(
		exportRustMetal(
			{ ...options, backgroundImagePath: "/scratch/owned.png" },
			prepare,
			vi.fn(),
			owner as unknown as WebContents,
		),
	).rejects.toThrow(/cancelled/);
	expect(kill).toHaveBeenCalledWith("SIGKILL");
	expect(owner.eventNames()).toEqual([]);
	expect(remove).toHaveBeenCalledWith("/scratch/owned.png");
	expect(nativeStaticLayoutExportSessions.size).toBe(0);
});

describe("Metal caption IPC", () => {
	const captionLayer: NonNullable<Options["captionLayer"]> = {
		packed: new Uint8Array([42, 73, 27]).buffer,
		track: {
			width: 8,
			height: 4,
			spans: [
				{
					rect: [0, 0, 8, 4],
					firstFrame: 1,
					endFrame: 3,
					centerX: 16,
					centerY: 18,
					opacity: 0.75,
					scale: 1,
				},
			],
		},
	};
	it("never puts compressed pixels or the input file in the helper JSON", () => {
		const json = encodeRenderPlan({ ...options, captionLayer });
		expect(JSON.parse(json).captionTrack).toEqual(captionLayer.track);
		expect(json).not.toMatch(/packed|captionLayer|\/private|42,73,27/);
		expect(JSON.parse(encodeRenderPlan(options))).not.toHaveProperty("captionTrack");
	});
	it("copies only numeric geometry, even for extra fields or malformed spans", () => {
		const track = captionLayer.track,
			span = track.spans[0];
		const extras = { privateText: "private transcript", path: "/private/title.srt" };
		const supplied = { ...track, ...extras, spans: [{ ...span, ...extras }] };
		const json = encodeRenderPlan({
			...options,
			captionLayer: { ...captionLayer, track: supplied },
		});
		expect(JSON.parse(json).captionTrack).toEqual(track);
		expect(json).not.toContain("private");
		for (const bad of [
			{ rect: [0, 0, 9, 1] },
			{ rect: [0, 0, 4, 4, 4] },
			{ opacity: NaN },
			{ centerX: extras },
			{ firstFrame: 1.5 },
			{ endFrame: 32 },
			{ scale: 0 },
			{ centerY: 1e6 },
		]) {
			const altered = { ...track, spans: [{ ...span, ...bad }] } as typeof track;
			expect(() =>
				encodeRenderPlan({ ...options, captionLayer: { ...captionLayer, track: altered } }),
			).toThrow(/Invalid caption span/);
		}
	});
	it("rejects empty, malformed and oversized layers before spawning a helper", () => {
		for (const broken of [
			{ packed: new ArrayBuffer(0) },
			{ packed: "forged" },
			{ packed: new ArrayBuffer(32 * 1024 * 1024 + 1) },
			{ track: { ...captionLayer.track, width: 8193 } },
			{ track: { ...captionLayer.track, width: 8192, height: 4097 } },
			{ track: { ...captionLayer.track, width: 2.5 } },
			{ track: { ...captionLayer.track, spans: [] } },
			{ track: { ...captionLayer.track, spans: new Array(240001) } },
		]) {
			expect(() =>
				encodeRenderPlan({
					...options,
					captionLayer: { ...captionLayer, ...broken } as typeof captionLayer,
				}),
			).toThrow(/Invalid caption layer/);
		}
	});
});
