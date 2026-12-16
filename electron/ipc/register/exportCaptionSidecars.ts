import fs from "node:fs/promises";
import path from "node:path";
import { getExportFileName } from "../../../src/components/video-editor/export/exportFileName";

export type CaptionSidecarCue = {
	startMs: number;
	endMs: number;
	text: string;
};

export type CaptionSidecarPayload = {
	required?: boolean;
	format: "srt" | "vtt" | "both";
	cues: CaptionSidecarCue[];
};

export type CaptionSidecarWriteResult = {
	wroteAny: boolean;
	error: string | null;
};

export function getCaptionSidecarExtensions(
	payload: Pick<CaptionSidecarPayload, "format"> | null,
): readonly ("srt" | "vtt")[] {
	if (!payload) return [];
	return payload.format === "both" ? ["srt", "vtt"] : [payload.format];
}

function toSrtTimestamp(totalMs: number): string {
	const ms = Math.max(0, Math.round(totalMs));
	const hours = Math.floor(ms / 3_600_000);
	const minutes = Math.floor((ms % 3_600_000) / 60_000);
	const seconds = Math.floor((ms % 60_000) / 1000);
	const millis = ms % 1000;
	return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(millis).padStart(3, "0")}`;
}

function toVttTimestamp(totalMs: number): string {
	const ms = Math.max(0, Math.round(totalMs));
	const hours = Math.floor(ms / 3_600_000);
	const minutes = Math.floor((ms % 3_600_000) / 60_000);
	const seconds = Math.floor((ms % 60_000) / 1000);
	const millis = ms % 1000;
	return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

function normalizeCaptionSidecarCues(cues: unknown): CaptionSidecarCue[] {
	if (!Array.isArray(cues)) {
		return [];
	}

	return cues
		.filter((cue): cue is CaptionSidecarCue => {
			return (
				typeof cue === "object" &&
				cue !== null &&
				typeof cue.startMs === "number" &&
				typeof cue.endMs === "number" &&
				typeof cue.text === "string" &&
				Number.isFinite(cue.startMs) &&
				Number.isFinite(cue.endMs) &&
				cue.endMs > cue.startMs &&
				cue.text.trim().length > 0
			);
		})
		.map((cue) => ({
			startMs: cue.startMs,
			endMs: cue.endMs,
			text: cue.text.replace(/\r\n/g, "\n").trim(),
		}));
}

export function parseCaptionSidecarPayload(payload: unknown): CaptionSidecarPayload | null {
	if (typeof payload !== "object" || payload === null) {
		return null;
	}

	const candidate = payload as {
		format?: unknown;
		required?: unknown;
		cues?: unknown;
	};

	const format =
		candidate.format === "srt" || candidate.format === "vtt" || candidate.format === "both"
			? candidate.format
			: null;
	if (!format) {
		return null;
	}

	const cues = normalizeCaptionSidecarCues(candidate.cues);
	if (cues.length === 0) {
		return null;
	}

	return { format, cues, ...(candidate.required === true ? { required: true } : {}) };
}

export function subtitleFileName(title: unknown, format: "srt" | "vtt") {
	const stem = typeof title === "string" ? Array.from(title.trim()).slice(0, 60).join("") : "";
	return getExportFileName(stem || "jshow", format);
}

function textForSubtitle(cue: CaptionSidecarCue, webVtt: boolean) {
	const text = cue.text
		.replace(/\r\n?/g, "\n")
		.trim()
		.replace(/\n(?:[ \t]*\n)+/g, "\n");
	if (webVtt) {
		return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
	}
	// SubRip readers such as FFmpeg display HTML entities literally. Protect
	// only markup, entity-like examples and timing lines with a word joiner.
	return text
		.replace(/<(?=\/?[a-z\d][^<>\n]*>)/gi, "<\u2060")
		.replace(/&(?=(?:amp|lt|gt|quot|apos|nbsp|lrm|rlm|#\d+|#x[\da-fA-F]+);)/g, "&\u2060")
		.replace(/^(\s*\d+:\d+:\d+[.,]\d+\s*)-->(?=\s*\d)/gm, "$1--\u2060>");
}

function serializeCues(cues: CaptionSidecarCue[], webVtt: boolean) {
	const stamp = webVtt ? toVttTimestamp : toSrtTimestamp;
	let previousEnd = 0;
	return cues
		.map((cue, index) => {
			// Speed changes can map consecutive cues to the same millisecond.
			const start = Math.max(previousEnd, Math.round(cue.startMs));
			const end = Math.max(start + 1, Math.round(cue.endMs));
			previousEnd = end;
			const number = webVtt ? "" : String(index + 1) + "\n";
			return (
				number + stamp(start) + " --> " + stamp(end) + "\n" + textForSubtitle(cue, webVtt)
			);
		})
		.join("\n\n");
}

export function serializeSrt(cues: CaptionSidecarCue[]): string {
	return serializeCues(cues, false);
}

export function serializeVtt(cues: CaptionSidecarCue[]): string {
	return "WEBVTT\n\n" + serializeCues(cues, true);
}

// A clean video has no captions of its own. Save required files exclusively
// before consuming the encoded temp so Save Again can retry the whole bundle.
export async function saveVideoWithRequiredCaptions(
	videoPath: string,
	payload: CaptionSidecarPayload | null,
	saveVideo: (destination: string) => Promise<void>,
) {
	if (!payload?.required) return saveVideo(videoPath);
	const { dir, name } = path.parse(videoPath);
	const created: { file: string; dev: number; ino: number }[] = [];
	try {
		for (const extension of getCaptionSidecarExtensions(payload)) {
			const file = path.join(dir, name + "." + extension);
			const handle = await fs.open(file, "wx");
			try {
				const { dev, ino } = await handle.stat();
				created.push({ file, dev, ino });
				await handle.writeFile(
					extension === "srt" ? serializeSrt(payload.cues) : serializeVtt(payload.cues),
					"utf8",
				);
			} finally {
				await handle.close();
			}
		}
		await saveVideo(videoPath);
	} catch (error) {
		await Promise.allSettled(
			created.map(async ({ file, dev, ino }) => {
				const current = await fs.lstat(file);
				if (current.dev === dev && current.ino === ino) await fs.unlink(file);
			}),
		);
		throw error;
	}
}

export async function writeCaptionSidecars(
	videoPath: string,
	payload: CaptionSidecarPayload | null,
) {
	if (!payload) {
		return;
	}

	const parsed = path.parse(videoPath);
	const basePath = path.join(parsed.dir, parsed.name);
	const writes: Promise<void>[] = [];

	if (payload.format === "srt" || payload.format === "both") {
		writes.push(
			fs.writeFile(`${basePath}.srt`, serializeSrt(payload.cues), {
				encoding: "utf8",
				flag: "wx",
			}),
		);
	}

	if (payload.format === "vtt" || payload.format === "both") {
		writes.push(
			fs.writeFile(`${basePath}.vtt`, serializeVtt(payload.cues), {
				encoding: "utf8",
				flag: "wx",
			}),
		);
	}
	// One failed format must not prevent saving another requested format.
	const results = await Promise.allSettled(writes);
	const failure = results.find((result) => result.status === "rejected");
	if (failure) throw failure.reason;
}

export async function writeCaptionSidecarsBestEffort(
	videoPath: string,
	payload: CaptionSidecarPayload | null,
): Promise<CaptionSidecarWriteResult> {
	if (!payload) {
		return { wroteAny: false, error: null };
	}

	try {
		await writeCaptionSidecars(videoPath, payload);
		return { wroteAny: true, error: null };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.warn("[export] Failed to write caption sidecars:", {
			videoPath,
			message,
		});
		return { wroteAny: false, error: message };
	}
}

export function withCaptionSidecarMessage(
	baseMessage: string,
	captionSidecarResult: CaptionSidecarWriteResult,
) {
	if (!captionSidecarResult.error) {
		return baseMessage;
	}

	return `${baseMessage} Captions could not be saved alongside the video.`;
}
