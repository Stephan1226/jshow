import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { RECORDING_SESSION_MANIFEST_SUFFIX } from "../constants";
import type { RecordingSessionData, RecordingSessionManifest } from "../types";
import { normalizeVideoSourcePath, parseJsonWithByteOrderMark } from "../utils";

function normalizeRecordingTimeOffsetMs(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 0;
}

function normalizeCaptureSourceKind(value: unknown): RecordingSessionData["captureSourceKind"] {
	return value === "screen" || value === "window" ? value : undefined;
}

export function getRecordingSessionManifestPath(videoPath: string) {
	const extension = path.extname(videoPath);
	const baseName = path.basename(videoPath, extension);
	return path.join(path.dirname(videoPath), `${baseName}${RECORDING_SESSION_MANIFEST_SUFFIX}`);
}

export async function persistRecordingSessionManifest(
	session: RecordingSessionData,
): Promise<void> {
	const normalizedVideoPath = normalizeVideoSourcePath(session.videoPath);
	if (!normalizedVideoPath) {
		return;
	}

	const normalizedWebcamPath = normalizeVideoSourcePath(session.webcamPath ?? null);
	const captureSourceKind = normalizeCaptureSourceKind(session.captureSourceKind);
	const manifestPath = getRecordingSessionManifestPath(normalizedVideoPath);

	if (!normalizedWebcamPath && !captureSourceKind) {
		await fs.rm(manifestPath, { force: true });
		return;
	}

	const manifest: RecordingSessionManifest = {
		version: 2,
		videoFileName: path.basename(normalizedVideoPath),
		webcamFileName: normalizedWebcamPath ? path.basename(normalizedWebcamPath) : null,
		timeOffsetMs: normalizeRecordingTimeOffsetMs(session.timeOffsetMs),
		...(captureSourceKind ? { captureSourceKind } : {}),
	};

	await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");
}

// Ordinary opening retains existing projects' linked or extended
// manifests. Optional inspection only accepts small adjacent regular files.
async function readManifest(file: string, signal?: AbortSignal) {
	if (!signal) {
		if (!(await fs.stat(file)).isFile()) throw new Error("Invalid session metadata");
		return fs.readFile(file, "utf-8");
	}
	signal.throwIfAborted();
	const max = 64 * 1024;
	const expected = await fs.lstat(file);
	if (!expected.isFile() || expected.size > max) throw new Error("Invalid session metadata");
	signal?.throwIfAborted();
	const handle = await fs.open(
		file,
		fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0) | (fsConstants.O_NOFOLLOW ?? 0),
	);
	try {
		const stat = await handle.stat();
		if (
			!stat.isFile() ||
			stat.dev !== expected.dev ||
			stat.ino !== expected.ino ||
			stat.size > max
		)
			throw new Error("Recording metadata changed");
		const buf = Buffer.alloc(stat.size + 1);
		let at = 0;
		while (at < buf.length) {
			signal?.throwIfAborted();
			const { bytesRead } = await handle.read(buf, at, buf.length - at, at);
			if (!bytesRead) break;
			at += bytesRead;
		}
		if (at !== stat.size) throw new Error("Recording metadata changed");
		return buf.toString("utf8", 0, at);
	} finally {
		await handle.close();
	}
}

export async function resolveRecordingSessionManifest(
	videoPath?: string | null,
	signal?: AbortSignal,
): Promise<RecordingSessionData | null> {
	const normalizedVideoPath = normalizeVideoSourcePath(videoPath);
	if (!normalizedVideoPath) {
		return null;
	}

	const manifestPath = getRecordingSessionManifestPath(normalizedVideoPath);

	try {
		const content = await readManifest(manifestPath, signal).catch((error) => {
			if (error.code !== "ENOENT") throw error;
			const legacy =
				manifestPath.slice(0, -RECORDING_SESSION_MANIFEST_SUFFIX.length) +
				".recordly-session.json";
			return readManifest(legacy, signal);
		});
		signal?.throwIfAborted();
		const parsed = parseJsonWithByteOrderMark<Partial<RecordingSessionManifest>>(content);
		if (parsed.version !== 1 && parsed.version !== 2) {
			return null;
		}

		const webcamFileName =
			typeof parsed.webcamFileName === "string" && parsed.webcamFileName.trim()
				? parsed.webcamFileName.trim()
				: null;
		const captureSourceKind = normalizeCaptureSourceKind(parsed.captureSourceKind);
		const kind = captureSourceKind ? { captureSourceKind } : {};
		if (!webcamFileName) {
			return {
				videoPath: normalizedVideoPath,
				webcamPath: null,
				timeOffsetMs: normalizeRecordingTimeOffsetMs(parsed.timeOffsetMs),
				...kind,
			};
		}

		if (path.basename(webcamFileName) !== webcamFileName || webcamFileName === "..")
			return null;
		const webcamPath = path.join(path.dirname(normalizedVideoPath), webcamFileName);
		const webcamExists = signal
			? await checkWebcam(webcamPath, signal)
			: await fs
					.access(webcamPath, fsConstants.F_OK)
					.then(() => true)
					.catch(() => false);

		return {
			videoPath: normalizedVideoPath,
			webcamPath: webcamExists ? webcamPath : null,
			timeOffsetMs: normalizeRecordingTimeOffsetMs(parsed.timeOffsetMs),
			...kind,
		};
	} catch (error) {
		if (signal && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return null;
	}
}

async function checkWebcam(file: string, signal: AbortSignal) {
	signal.throwIfAborted();
	try {
		const entry = await fs.lstat(file);
		if (!entry.isFile()) throw new Error("Uncertain linked recording");
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

export async function resolveLinkedWebcamPath(
	videoPath?: string | null,
	signal?: AbortSignal,
): Promise<string | null> {
	const normalizedVideoPath = normalizeVideoSourcePath(videoPath);
	if (!normalizedVideoPath) {
		return null;
	}

	const extension = path.extname(normalizedVideoPath);
	const baseName = path.basename(normalizedVideoPath, extension);
	if (!baseName || baseName.endsWith("-webcam")) {
		return null;
	}

	const candidateExtensions = Array.from(
		new Set([extension, ".webm", ".mp4", ".mov", ".mkv", ".avi"].filter(Boolean)),
	);

	for (const candidateExtension of candidateExtensions) {
		const candidatePath = path.join(
			path.dirname(normalizedVideoPath),
			`${baseName}-webcam${candidateExtension}`,
		);

		if (signal) {
			if (await checkWebcam(candidatePath, signal)) return candidatePath;
			continue;
		}
		try {
			await fs.access(candidatePath, fsConstants.F_OK);
			return candidatePath;
		} catch {
			continue;
		}
	}

	return null;
}

export async function resolveRecordingSession(
	videoPath?: string | null,
	signal?: AbortSignal,
): Promise<RecordingSessionData | null> {
	const manifestSession = await resolveRecordingSessionManifest(videoPath, signal);
	if (manifestSession) {
		return manifestSession;
	}

	const normalizedVideoPath = normalizeVideoSourcePath(videoPath);
	if (!normalizedVideoPath) {
		return null;
	}

	const linkedWebcamPath = await resolveLinkedWebcamPath(normalizedVideoPath, signal);
	return {
		videoPath: normalizedVideoPath,
		webcamPath: linkedWebcamPath,
	};
}
