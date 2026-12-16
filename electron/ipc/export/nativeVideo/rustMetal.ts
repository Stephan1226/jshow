import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { app } from "electron";
import { renderFrameCount } from "../../../../src/shared/renderFrameCount";
import { getFfprobeBinaryPath } from "../../ffmpeg/binary";
import { getPrebundledNativeHelperPath } from "../../paths/binaries";
import { muxNativeVideoExportAudio } from "./audio";
import { execFileAsync, getNowMs } from "./constants";
import { nativeStaticLayoutExportSessions } from "./sessions";
import { removeTemporaryExportFile } from "./stream";
import type {
	NativeStaticLayoutExportMetrics,
	NativeStaticLayoutExportOptions as Options,
	NativeStaticLayoutExportProgress as Progress,
	NativeStaticLayoutExportSession as Session,
} from "./types";

const backend = "rust-metal" as const;
const stallTimeoutMs = 120_000;

// Keep paths, in-memory audio and the PNG out of the child protocol.
// Rust rejects unknown scene fields. Only the main process names files.
export function encodeRenderPlan(o: Options) {
	if (
		o.webcamInputPath ||
		o.cursorTelemetryPath ||
		o.zoomTelemetryPath ||
		o.timelineMapPath ||
		o.cursorAtlasMetadataPath ||
		o.cursorAtlasPath
	) {
		throw new Error("Unsupported external render layer");
	}
	const json = JSON.stringify({
		width: o.width,
		height: o.height,
		frameRate: o.frameRate,
		bitrate: o.bitrate,
		durationSec: o.durationSec,
		contentWidth: o.contentWidth,
		contentHeight: o.contentHeight,
		offsetX: o.offsetX,
		offsetY: o.offsetY,
		sourceCropX: o.sourceCropX,
		sourceCropY: o.sourceCropY,
		sourceCropWidth: o.sourceCropWidth,
		sourceCropHeight: o.sourceCropHeight,
		backgroundColor: o.backgroundColor,
		backgroundBlurPx: o.backgroundBlurPx,
		borderRadius: o.borderRadius,
		shadowIntensity: o.shadowIntensity,
		timelineSegments: o.timelineSegments,
		zoomTelemetry: o.zoomTelemetry,
		cursorSize: o.cursorSize,
		cursorTelemetry: o.cursorTelemetry,
		cursorAtlasEntries: o.cursorAtlasEntries,
	});
	if (Buffer.byteLength(json) > 128 * 1024 * 1024) throw new Error("Render plan too large");
	return json;
}

function requireActive(session: Session) {
	if (session.terminating) throw new Error("Native export cancelled");
}

async function runRenderer(
	o: Options,
	session: Session,
	output: string,
	atlas: string,
	onProgress: (value: Progress) => void,
) {
	const totalFrames = renderFrameCount(o.durationSec, o.frameRate);
	const input = encodeRenderPlan(o);
	const binary = getPrebundledNativeHelperPath("jshow-render");
	const started = getNowMs();
	requireActive(session);
	const child = spawn(binary, [o.inputPath, output, o.backgroundImagePath ?? "", atlas], {
		stdio: "pipe",
	});
	session.currentProcess = child;
	let diagnostic = "";
	let completed = 0;
	let stalled = false;
	const timer = setTimeout(() => {
		stalled = true;
		child.kill("SIGKILL");
	}, stallTimeoutMs);
	const lines = createInterface({ input: child.stdout });
	try {
		await new Promise<void>((resolve, reject) => {
			let failure: Error | undefined;
			child.once("error", (err) => {
				failure = err;
			});
			child.stdin.on("error", (err) => {
				failure = err;
			});
			child.stderr.setEncoding("utf8");
			child.stderr.on("data", (part: string) => {
				diagnostic = (diagnostic + part).slice(-600);
			});
			lines.on("line", (line) => {
				const n = Number(line);
				if (!Number.isSafeInteger(n) || n <= completed || n > totalFrames) return;
				timer.refresh();
				completed = n;
				const elapsedMs = getNowMs() - started;
				onProgress({
					sessionId: o.sessionId,
					backend,
					currentFrame: n,
					totalFrames,
					elapsedMs,
					averageFps: (n * 1000) / Math.max(1, elapsedMs),
					percentage: (n / totalFrames) * 97,
				});
			});
			child.once("close", (code) => {
				if (session.terminating) return reject(new Error("Native export cancelled"));
				if (stalled) return reject(new Error("Native render stopped making progress"));
				if (failure || code !== 0 || completed !== totalFrames) {
					return reject(
						new Error(
							diagnostic.trim() || failure?.message || "Native render incomplete",
						),
					);
				}
				resolve();
			});
			child.stdin.end(input);
		});
	} finally {
		clearTimeout(timer);
		lines.close();
		session.currentProcess = null;
	}
	return getNowMs() - started;
}

// The encoder reports a count only after AVAssetWriter finishes. Cross-check
// the final MP4 sample table after audio muxing, without decoding it again.
export async function verifyMetalOutput(file: string, options: Options) {
	const probe = await getFfprobeBinaryPath();
	const { stdout } = await execFileAsync(
		probe,
		[
			"-v",
			"error",
			"-show_entries",
			"stream=codec_type,codec_name,width,height,duration,nb_frames",
			"-of",
			"json",
			file,
		],
		{ timeout: 15000, maxBuffer: 1024 * 1024 },
	);
	const { streams } = JSON.parse(stdout) as { streams: Array<Record<string, unknown>> };
	const video = streams.find((s) => s.codec_type === "video");
	const frames = renderFrameCount(options.durationSec, options.frameRate);
	const duration = Number(video?.duration);
	const hasAudio = streams.some((s) => s.codec_type === "audio" && Number(s.duration) > 0);
	if (
		video?.codec_name !== "h264" ||
		video.width !== options.width ||
		video.height !== options.height ||
		Number(video.nb_frames) !== frames ||
		!Number.isFinite(duration) ||
		Math.abs(duration - frames / options.frameRate) > 0.002 ||
		hasAudio !== ((options.audioOptions?.audioMode ?? "none") !== "none")
	) {
		throw new Error("Native MP4 validation failed");
	}
}

export async function exportRustMetal(
	request: Options,
	sanitize: (input: Options) => Promise<Options>,
	onProgress: (value: Progress) => void,
) {
	const id = request.sessionId;
	if (
		!id ||
		typeof id !== "string" ||
		!/^[A-Za-z0-9_-]{1,128}$/.test(id) ||
		nativeStaticLayoutExportSessions.has(id)
	) {
		throw new Error("Invalid or duplicate native export session");
	}
	const output = path.join(app.getPath("temp"), "jshow-metal-" + randomUUID() + ".mp4");
	const atlas = output + ".png";
	let finish!: () => void;
	const cleanupComplete = new Promise<void>((resolve) => {
		finish = resolve;
	});
	const session: Session = { terminating: false, currentProcess: null, cleanupComplete };
	// Register before the first await so cancellation during validation is honored.
	nativeStaticLayoutExportSessions.set(id, session);
	let muxed: string | undefined;
	try {
		const options = await sanitize(request);
		requireActive(session);
		const pointer = Boolean(options.cursorTelemetry?.length);
		if (pointer) {
			const data = options.cursorAtlasPngDataUrl;
			const prefix = "data:image/png;base64,";
			if (
				!data?.startsWith(prefix) ||
				data.length > 24 * 1024 * 1024 ||
				!options.cursorAtlasEntries?.length
			) {
				throw new Error("Missing or oversized cursor atlas");
			}
			await fs.writeFile(atlas, Buffer.from(data.slice(prefix.length), "base64"), {
				mode: 0o600,
				flag: "wx",
			});
		}
		const elapsedMs = await runRenderer(
			options,
			session,
			output,
			pointer ? atlas : "",
			onProgress,
		);
		requireActive(session);
		const { size } = await fs.stat(output);
		const totalFrames = renderFrameCount(options.durationSec, options.frameRate);
		requireActive(session);
		const audio = await muxNativeVideoExportAudio(
			output,
			options.audioOptions ?? {},
			(progress) => {
				onProgress({
					sessionId: id,
					backend,
					stage: "finalizing",
					currentFrame: totalFrames,
					totalFrames,
					percentage: 97.25 + 1.75 * Math.min(1, Math.max(0, progress.ratio)),
				});
			},
			session,
		);
		muxed = audio.outputPath;
		requireActive(session);
		await verifyMetalOutput(muxed, options);
		requireActive(session);
		const metrics: NativeStaticLayoutExportMetrics = {
			...audio.metrics,
			chunkCount: 1,
			chunkDurationSec: options.durationSec,
			chunkExecMs: elapsedMs,
			fallbackChunkCount: 0,
			videoOnlyBytes: size,
			chunks: [
				{
					index: 0,
					startSec: 0,
					durationSec: options.durationSec,
					backend,
					elapsedMs,
					outputBytes: size,
				},
			],
		};
		if (pointer) await removeTemporaryExportFile(atlas);
		if (output !== muxed) await removeTemporaryExportFile(output);
		requireActive(session);
		return { outputPath: muxed, metrics };
	} catch (error) {
		await removeTemporaryExportFile(atlas);
		await removeTemporaryExportFile(output);
		if (muxed && muxed !== output) await removeTemporaryExportFile(muxed);
		throw error;
	} finally {
		nativeStaticLayoutExportSessions.delete(id);
		finish();
	}
}
