import path from "node:path";
import type { CaptionAudioStatus } from "../../../src/shared/captionModels";
import { probePreviewFile } from "../../mediaPreviewProbe";
import { resolveInspectableMediaPath } from "../project/manager";
import { resolveCaptionAudioCandidates } from "./generate";

async function probe(file: string, signal: AbortSignal): Promise<CaptionAudioStatus> {
	signal.throwIfAborted();
	const approved = await resolveInspectableMediaPath(file, signal);
	// Aliases can have different sidecars at their original and resolved
	// locations. Defer to the established decoder, without inspecting either.
	if (!approved || file !== approved || signal.aborted) return "unknown";
	const metadata = await probePreviewFile(approved, signal);
	if (metadata.status !== "parsed") return "unknown";
	return metadata.audioCodec ? "track" : "missing";
}

async function inspect(videoPath: string, signal: AbortSignal): Promise<CaptionAudioStatus> {
	const primary = await probe(videoPath, signal);
	if (primary !== "missing" || signal.aborted) return primary;
	// Use the same sources as transcription. Never rule out a separate
	// microphone/system track just because the screen video is silent.
	const candidates = await resolveCaptionAudioCandidates(videoPath, signal);
	signal.throwIfAborted();
	if (!candidates.some((source) => source.label === "recording")) return "unknown";
	for (const source of candidates) {
		if (source.label === "recording") continue;
		if (source.label !== "linked webcam recording") return "unknown";
		const webcam = await probe(source.path, signal);
		if (webcam !== "missing") return webcam;
	}
	return "missing";
}

export function captionRecordingPath(input: unknown, paths = path) {
	if (typeof input !== "string" || !paths.isAbsolute(input) || /^[\\/]{2}/.test(input))
		return null;
	// file: URL decoding in the renderer uses forward slashes on Windows.
	const file = paths.sep === "\\" ? input.replace(/\//g, "\\") : input;
	return paths.normalize(file) === file ? file : null;
}

/** This check is optional. Enforce one deadline including path approval,
 * binary discovery, FFprobe and linked recording lookup. */
export async function captionAudioStatus(input: unknown): Promise<CaptionAudioStatus> {
	const video = captionRecordingPath(input);
	if (!video) return "unknown";
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			inspect(video, controller.signal),
			new Promise<"unknown">((resolve) => {
				timer = setTimeout(() => {
					resolve("unknown");
					controller.abort();
				}, 4000);
			}),
		]);
	} catch {
		return "unknown";
	} finally {
		clearTimeout(timer);
	}
}
