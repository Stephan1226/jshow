import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../constants", () => ({ RECORDING_SESSION_MANIFEST_SUFFIX: ".jshow-session.json" }));
vi.mock("../utils", () => ({
	normalizeVideoSourcePath: (value: string | null | undefined) => value || null,
	parseJsonWithByteOrderMark: (value: string) => JSON.parse(value.replace(/^\uFEFF/, "")),
}));

import {
	getRecordingSessionManifestPath,
	persistRecordingSessionManifest,
	resolveRecordingSession,
} from "./session";

let directory: string;
let videoPath: string;
beforeEach(async () => {
	directory = await fs.mkdtemp(path.join(os.tmpdir(), "jshow-session-"));
	videoPath = path.join(directory, "recording-1.mp4");
	await fs.writeFile(videoPath, "");
});
afterEach(() => fs.rm(directory, { recursive: true, force: true }));

it("restores the capture kind of a reopened recording without a webcam", async () => {
	await persistRecordingSessionManifest({ videoPath, captureSourceKind: "window" });

	await expect(resolveRecordingSession(videoPath)).resolves.toMatchObject({
		videoPath,
		webcamPath: null,
		captureSourceKind: "window",
	});
});

it("keeps older manifests without a capture kind readable", async () => {
	const webcamPath = path.join(directory, "recording-1-webcam.mp4");
	await fs.writeFile(webcamPath, "");
	await fs.writeFile(
		getRecordingSessionManifestPath(videoPath),
		JSON.stringify({
			version: 2,
			videoFileName: "recording-1.mp4",
			webcamFileName: "recording-1-webcam.mp4",
		}),
	);

	const session = await resolveRecordingSession(videoPath);
	expect(session).toMatchObject({ videoPath, webcamPath });
	expect(session).not.toHaveProperty("captureSourceKind");
});

it("removes the manifest when there is neither a webcam nor a capture kind", async () => {
	await persistRecordingSessionManifest({ videoPath, captureSourceKind: "screen" });
	await persistRecordingSessionManifest({ videoPath });

	await expect(fs.access(getRecordingSessionManifestPath(videoPath))).rejects.toThrow();
});

it("restores a legacy webcam with its exact time offset and source kind", async () => {
	const webcamPath = path.join(directory, "camera.mp4");
	await fs.writeFile(webcamPath, "");
	await fs.writeFile(
		path.join(directory, "recording-1.recordly-session.json"),
		JSON.stringify({
			version: 2,
			videoFileName: path.basename(videoPath),
			webcamFileName: "camera.mp4",
			timeOffsetMs: -254,
			captureSourceKind: "window",
		}),
	);
	await expect(resolveRecordingSession(videoPath)).resolves.toMatchObject({
		videoPath,
		webcamPath,
		timeOffsetMs: -254,
		captureSourceKind: "window",
	});
	await persistRecordingSessionManifest({
		videoPath,
		webcamPath,
		timeOffsetMs: 23,
		captureSourceKind: "screen",
	});
	await expect(resolveRecordingSession(videoPath)).resolves.toMatchObject({
		timeOffsetMs: 23,
		captureSourceKind: "screen",
	});
});

it("limits optional checks while preserving custom metadata on normal opens", async () => {
	const manifest = getRecordingSessionManifestPath(videoPath);
	const webcamPath = path.join(directory, "second camera.mp4");
	await fs.writeFile(webcamPath, "");
	await fs.writeFile(
		manifest,
		JSON.stringify({
			version: 2,
			webcamFileName: path.basename(webcamPath),
			timeOffsetMs: 80,
			padding: "x".repeat(65536),
		}),
	);
	await expect(resolveRecordingSession(videoPath)).resolves.toMatchObject({
		webcamPath,
		timeOffsetMs: 80,
	});
	await expect(resolveRecordingSession(videoPath, new AbortController().signal)).rejects.toThrow(
		"Invalid session metadata",
	);
});
it.skipIf(process.platform === "win32")(
	"only follows legacy metadata links on explicit project reads",
	async () => {
		const target = path.join(directory, "external.json");
		const webcamPath = path.join(directory, "custom camera.mp4");
		await fs.writeFile(webcamPath, "");
		await fs.writeFile(
			target,
			JSON.stringify({
				version: 2,
				captureSourceKind: "screen",
				webcamFileName: path.basename(webcamPath),
				timeOffsetMs: -105,
			}),
		);
		await fs.symlink(target, getRecordingSessionManifestPath(videoPath));
		await expect(resolveRecordingSession(videoPath)).resolves.toMatchObject({
			captureSourceKind: "screen",
			webcamPath,
			timeOffsetMs: -105,
		});
		await expect(
			resolveRecordingSession(videoPath, new AbortController().signal),
		).rejects.toThrow("Invalid session metadata");
	},
);
