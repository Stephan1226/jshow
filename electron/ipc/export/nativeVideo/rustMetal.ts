import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { app, type WebContents } from "electron";
import {
	CAPTION_ATLAS_BYTES,
	CAPTION_ATLAS_EDGE,
	CAPTION_ATLAS_PIXELS,
	CAPTION_FRAME_LIMIT,
	type MetalCaptionLayer,
} from "../../../../src/shared/metalCaptions";
import { renderFrameCount } from "../../../../src/shared/renderFrameCount";
import { getFfprobeBinaryPath } from "../../ffmpeg/binary";
import { getPrebundledNativeHelperPath } from "../../paths/binaries";
import { isOwnedExportPath, releaseOwnedExportPath } from "../exportStream";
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

function captionGeometry(
	{ track, packed }: MetalCaptionLayer,
	frames: number,
): MetalCaptionLayer["track"] {
	if (
		!(packed instanceof ArrayBuffer) ||
		!packed.byteLength ||
		packed.byteLength > CAPTION_ATLAS_BYTES ||
		!track ||
		![track.width, track.height].every(
			(n) => Number.isSafeInteger(n) && n > 0 && n <= CAPTION_ATLAS_EDGE,
		) ||
		track.width * track.height > CAPTION_ATLAS_PIXELS ||
		!Array.isArray(track.spans) ||
		!track.spans.length ||
		track.spans.length > CAPTION_FRAME_LIMIT
	) {
		throw new Error("Invalid caption layer");
	}
	const { width, height } = track;
	const spans: MetalCaptionLayer["track"]["spans"] = [];
	let previousEnd = 0;
	for (const span of track.spans) {
		if (!span || !Array.isArray(span.rect) || span.rect.length !== 4)
			throw new Error("Invalid caption span");
		const { firstFrame, endFrame, centerX, centerY, opacity, scale } = span;
		const [x, y, w, h] = span.rect;
		if (
			![firstFrame, endFrame, x, y, w, h].every(Number.isSafeInteger) ||
			![centerX, centerY, opacity, scale].every(Number.isFinite) ||
			firstFrame < previousEnd ||
			endFrame <= firstFrame ||
			endFrame > frames ||
			x < 0 ||
			y < 0 ||
			w <= 0 ||
			h <= 0 ||
			x + w > width ||
			y + h > height ||
			Math.abs(centerX) > 16384 ||
			Math.abs(centerY) > 16384 ||
			opacity < 0 ||
			opacity > 1 ||
			scale < 0.01 ||
			scale > 8
		)
			throw new Error("Invalid caption span");
		// Whitelist numbers before JSON encoding. Never forward extra IPC
		// properties, even though the child also validates the plan.
		spans.push({ firstFrame, endFrame, rect: [x, y, w, h], centerX, centerY, opacity, scale });
		previousEnd = endFrame;
	}
	return { width, height, spans };
}

// Keep paths, in-memory audio and image data out of the child protocol.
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
		captionTrack:
			o.captionLayer === undefined
				? undefined
				: captionGeometry(o.captionLayer, renderFrameCount(o.durationSec, o.frameRate)),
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
	input: string,
	output: string,
	atlas: string,
	captionTexture: string | undefined,
	onProgress: (value: Progress) => void,
) {
	const totalFrames = renderFrameCount(o.durationSec, o.frameRate);

	const binary = getPrebundledNativeHelperPath("jshow-render");
	const started = getNowMs();
	requireActive(session);
	const args = [o.inputPath, output, o.backgroundImagePath ?? "", atlas];
	if (captionTexture) args.push(captionTexture);
	const child = spawn(binary, args, {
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
export async function verifyMetalOutput(file: string, options: Options, session?: Session) {
	const probe = await getFfprobeBinaryPath();
	if (session) requireActive(session);
	const validation = execFileAsync(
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
	if (session) session.currentProcess = validation.child;
	const { stdout } = await validation.finally(() => {
		if (session) session.currentProcess = null;
	});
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
	owner?: WebContents,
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
	const root = app.getPath("temp");
	const resultPath = path.join(root, "jshow-metal-" + randomUUID() + ".mp4");
	let scratch: string | undefined;
	let promoted = false;
	const cleanup = async () => {
		if (scratch) await fs.rm(scratch, { recursive: true, force: true, maxRetries: 3 });
	};
	let finish!: () => void;
	const cleanupComplete = new Promise<void>((resolve) => {
		finish = resolve;
	});
	const session: Session = { terminating: false, currentProcess: null, cleanupComplete };
	// Register before the first await so cancellation during validation is honored.
	nativeStaticLayoutExportSessions.set(id, session);

	let lostOwner = false;
	const gone = () => {
		lostOwner = true;
		session.terminating = true;
		session.currentProcess?.kill("SIGKILL");
	};
	const navigation = (
		event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
	) => {
		if (event.isMainFrame && !event.isSameDocument) gone();
	};
	owner?.on("destroyed", gone);
	owner?.on("render-process-gone", gone);
	owner?.on("did-start-navigation", navigation);
	try {
		if (owner?.isDestroyed()) gone();
		requireActive(session);
		const options = await sanitize(request);
		requireActive(session);
		const input = encodeRenderPlan(options);
		// AVAssetWriter creates sibling .sb-* files while writing. They can
		// survive SIGKILL; contain the entire job in a private directory.
		scratch = await fs.mkdtemp(path.join(root, "jshow-metal-"));
		const output = path.join(scratch, "video.mp4");
		const atlas = path.join(scratch, "cursor.png");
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
		let captionTexture: string | undefined;
		if (options.captionLayer !== undefined) {
			requireActive(session);

			captionTexture = path.join(scratch, "captions.rgba.z");
			await fs.writeFile(captionTexture, new Uint8Array(options.captionLayer.packed), {
				mode: 0o600,
				flag: "wx",
			});
			requireActive(session);
		}
		const elapsedMs = await runRenderer(
			options,
			session,
			input,
			output,
			pointer ? atlas : "",
			captionTexture,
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
		const muxed = audio.outputPath;
		requireActive(session);
		await verifyMetalOutput(muxed, options, session);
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
		// A hard link publishes only a checked file and cannot overwrite an
		// existing destination. Both names live on the same temp volume.
		await fs.link(muxed, resultPath);
		promoted = true;
		await cleanup();
		requireActive(session);
		return { outputPath: resultPath, metrics };
	} catch (error) {
		if (promoted) await removeTemporaryExportFile(resultPath);
		await cleanup();
		throw error;
	} finally {
		owner?.removeListener("destroyed", gone);
		owner?.removeListener("render-process-gone", gone);
		owner?.removeListener("did-start-navigation", navigation);
		if (lostOwner) {
			// A renderer that has gone away cannot run its own finally handler.
			for (const temp of [
				request.audioOptions?.editedAudioPath,
				request.backgroundImagePath,
			]) {
				if (typeof temp === "string" && isOwnedExportPath(temp)) {
					releaseOwnedExportPath(temp);
					await removeTemporaryExportFile(temp);
				}
			}
		}
		nativeStaticLayoutExportSessions.delete(id);
		finish();
	}
}
