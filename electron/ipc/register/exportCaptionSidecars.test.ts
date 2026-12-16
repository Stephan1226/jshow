import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ffmpeg from "ffmpeg-static";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseSubtitleFile } from "../../../src/components/video-editor/captions/subtitleFile";
import {
	parseCaptionSidecarPayload,
	saveVideoWithRequiredCaptions,
	serializeSrt,
	serializeVtt,
	subtitleFileName,
	withCaptionSidecarMessage,
	writeCaptionSidecarsBestEffort,
} from "./exportCaptionSidecars";

describe("exportCaptionSidecars", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("serializes SRT cues with stable numbering and timestamps", () => {
		expect(
			serializeSrt([
				{
					startMs: 1234,
					endMs: 5678,
					text: "Hello\nworld",
				},
			]),
		).toBe("1\n00:00:01,234 --> 00:00:05,678\nHello\nworld");
	});

	it("serializes VTT cues with header and dot timestamps", () => {
		expect(
			serializeVtt([
				{
					startMs: 0,
					endMs: 2000,
					text: "Caption",
				},
			]),
		).toBe("WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nCaption");
	});

	it("drops malformed cues when parsing sidecar payloads", () => {
		expect(
			parseCaptionSidecarPayload({
				format: "both",
				cues: [
					{ startMs: 0, endMs: 1000, text: "ok" },
					{ startMs: 2000, endMs: 1000, text: "bad range" },
					{ startMs: 1000, endMs: 2000, text: "   " },
				],
			}),
		).toEqual({
			format: "both",
			cues: [{ startMs: 0, endMs: 1000, text: "ok" }],
		});
	});

	it("returns a warning result instead of throwing when sidecar writes fail", async () => {
		const writeFileSpy = vi
			.spyOn(fs, "writeFile")
			.mockRejectedValueOnce(new Error("disk full"));

		await expect(
			writeCaptionSidecarsBestEffort("/tmp/export.mp4", {
				format: "srt",
				cues: [{ startMs: 0, endMs: 1000, text: "Caption" }],
			}),
		).resolves.toEqual({
			wroteAny: false,
			error: "disk full",
		});

		expect(writeFileSpy).toHaveBeenCalledTimes(1);
	});

	it("writes requested caption sidecars when the filesystem succeeds", async () => {
		const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "jshow-sidecar-test-"));
		const videoPath = path.join(tempDir, "clip.mp4");

		try {
			await expect(
				writeCaptionSidecarsBestEffort(videoPath, {
					format: "both",
					cues: [{ startMs: 0, endMs: 1000, text: "Caption" }],
				}),
			).resolves.toEqual({ wroteAny: true, error: null });

			await expect(fs.readFile(path.join(tempDir, "clip.srt"), "utf8")).resolves.toContain(
				"00:00:00,000 --> 00:00:01,000",
			);
			await expect(fs.readFile(path.join(tempDir, "clip.vtt"), "utf8")).resolves.toContain(
				"WEBVTT",
			);
		} finally {
			await fs.rm(tempDir, { recursive: true, force: true });
		}
	});

	it.each([
		"srt",
		"vtt",
	] as const)("preserves an existing %s sidecar and reports a warning", async (format) => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jshow-sidecar-collision-"));
		try {
			const sidecar = path.join(dir, `clip.${format}`);
			await fs.writeFile(sidecar, "original captions");
			const result = await writeCaptionSidecarsBestEffort(path.join(dir, "clip.mp4"), {
				format,
				cues: [{ startMs: 0, endMs: 1000, text: "New captions" }],
			});
			expect(result).toMatchObject({ wroteAny: false, error: expect.any(String) });
			await expect(fs.readFile(sidecar, "utf8")).resolves.toBe("original captions");
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	it.each([
		"srt",
		"vtt",
	] as const)("still writes the other format when an existing %s sidecar blocks one write", async (existingFormat) => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jshow-sidecar-partial-"));
		try {
			const existing = path.join(dir, `clip.${existingFormat}`);
			const available = path.join(dir, `clip.${existingFormat === "srt" ? "vtt" : "srt"}`);
			await fs.writeFile(existing, "original captions");
			const result = await writeCaptionSidecarsBestEffort(path.join(dir, "clip.mp4"), {
				format: "both",
				cues: [{ startMs: 0, endMs: 1000, text: "New captions" }],
			});
			expect(result.error).toEqual(expect.any(String));
			await expect(fs.readFile(existing, "utf8")).resolves.toBe("original captions");
			await expect(fs.readFile(available, "utf8")).resolves.toContain("New captions");
			expect(withCaptionSidecarMessage("Video exported successfully", result)).toBe(
				"Video exported successfully Captions could not be saved alongside the video.",
			);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	it("attempts both failing formats and reports the first requested failure", async () => {
		const write = vi.spyOn(fs, "writeFile").mockImplementation(async (file) => {
			throw new Error(
				String(file).endsWith(".srt") ? "SRT write failed" : "VTT write failed",
			);
		});
		await expect(
			writeCaptionSidecarsBestEffort("/tmp/export.mp4", {
				format: "both",
				cues: [{ startMs: 0, endMs: 1000, text: "Caption" }],
			}),
		).resolves.toEqual({ wroteAny: false, error: "SRT write failed" });
		expect(write).toHaveBeenCalledTimes(2);
		for (const call of write.mock.calls)
			expect(call[2]).toEqual({ encoding: "utf8", flag: "wx" });
	});

	it("allows only one concurrent caption writer to create a new sidecar", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jshow-sidecar-race-"));
		try {
			const results = await Promise.all(
				["first", "second"].map((text) =>
					writeCaptionSidecarsBestEffort(path.join(dir, "clip.mp4"), {
						format: "srt",
						cues: [{ startMs: 0, endMs: 1000, text }],
					}),
				),
			);
			expect(results.filter((result) => result.error === null)).toHaveLength(1);
			expect(results.filter((result) => result.error !== null)).toHaveLength(1);
			const winner = results.findIndex((result) => result.error === null);
			await expect(fs.readFile(path.join(dir, "clip.srt"), "utf8")).resolves.toContain(
				winner === 0 ? "first" : "second",
			);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	it.skipIf(process.platform === "win32")(
		"does not follow or replace an existing caption symlink",
		async () => {
			const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jshow-sidecar-symlink-"));
			try {
				const target = path.join(dir, "unrelated.txt");
				const sidecar = path.join(dir, "clip.srt");
				await fs.writeFile(target, "unrelated text");
				await fs.symlink(target, sidecar);
				await expect(
					writeCaptionSidecarsBestEffort(path.join(dir, "clip.mp4"), {
						format: "srt",
						cues: [{ startMs: 0, endMs: 1000, text: "New captions" }],
					}),
				).resolves.toMatchObject({ wroteAny: false, error: expect.any(String) });
				expect((await fs.lstat(sidecar)).isSymbolicLink()).toBe(true);
				await expect(fs.readFile(target, "utf8")).resolves.toBe("unrelated text");
			} finally {
				await fs.rm(dir, { recursive: true, force: true });
			}
		},
	);

	it("appends a non-fatal caption warning only when sidecar writes fail", () => {
		expect(
			withCaptionSidecarMessage("Video exported successfully", {
				wroteAny: false,
				error: "disk full",
			}),
		).toBe("Video exported successfully Captions could not be saved alongside the video.");

		expect(
			withCaptionSidecarMessage("Video exported successfully", {
				wroteAny: true,
				error: null,
			}),
		).toBe("Video exported successfully");
	});
});

it("retains literal syntax and non-zero times on boundaries rounded to milliseconds", () => {
	const cues = [{ startMs: 100.6, endMs: 101.1, text: "요약 <b> & 다음 -->" }];
	expect(serializeVtt(cues)).toContain(
		"00:00:00.101 --> 00:00:00.102\n요약 &lt;b&gt; &amp; 다음 --&gt;",
	);
	expect(serializeSrt(cues)).toContain(
		"00:00:00,101 --> 00:00:00,102\n요약 <\u2060b> & 다음 -->",
	);
});

it("keeps reserved Windows stems out of the standalone save dialog", () => {
	expect(subtitleFileName("CON", "srt")).toBe("_CON.srt");
	expect(subtitleFileName("AUX.notes", "vtt")).toBe("_AUX.notes.vtt");
	expect(subtitleFileName("한글", "vtt")).toBe("한글.vtt");
});

it.each([
	serializeSrt,
	serializeVtt,
])("reimports touching fractional cues and literal timing lines", (serialize) => {
	const text = "R&D <b> &amp;\n00:00:03,000 --> 00:00:04,000\n다음";
	const cues = parseSubtitleFile(
		serialize([
			{ startMs: 100, endMs: 100.25, text },
			{ startMs: 100.25, endMs: 110, text: "끝" },
		]),
	);
	expect(cues).toHaveLength(2);
	expect(cues[0]).toMatchObject({ startMs: 100, endMs: 101, text });
	expect(cues[1]).toMatchObject({ startMs: 101, endMs: 110, text: "끝" });
});

it.skipIf(!ffmpeg)(
	"decodes a literal ampersand and a timestamp example as a single cue in FFmpeg",
	() => {
		const srt = serializeSrt([
			{ startMs: 1000, endMs: 2000, text: "R&D <b>\n00:00:03,000 --> 00:00:04,000\n다음" },
		]);
		const result = execFileSync(
			ffmpeg!,
			["-v", "error", "-f", "srt", "-i", "pipe:0", "-f", "ass", "pipe:1"],
			{ input: srt, encoding: "utf8" },
		);
		expect(result.match(/^Dialogue:/gm)).toHaveLength(1);
		expect(result.replaceAll("\u2060", "")).toContain(
			"R&D <b>\\N00:00:03,000 --> 00:00:04,000\\N다음",
		);
	},
);

it("never consumes the clean temp until both files can be written and rolls back only its own files", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jshow-caption-bundle-"));
	try {
		const video = path.join(dir, "clip.mp4");
		const vtt = path.join(dir, "clip.vtt");
		const srt = path.join(dir, "clip.srt");
		const payload = parseCaptionSidecarPayload({
			required: true,
			format: "both",
			cues: [{ startMs: 0, endMs: 1000, text: "test" }],
		});
		const save = vi.fn(async () => {});
		await fs.writeFile(vtt, "existing");
		await expect(saveVideoWithRequiredCaptions(video, payload, save)).rejects.toMatchObject({
			code: "EEXIST",
		});
		expect(save).not.toHaveBeenCalled();
		expect(await fs.readdir(dir)).toEqual(["clip.vtt"]);
		expect(await fs.readFile(vtt, "utf8")).toBe("existing");
		await fs.unlink(vtt);
		await expect(
			saveVideoWithRequiredCaptions(video, payload, async () => {
				throw new Error("disk full");
			}),
		).rejects.toThrow("disk full");
		expect(await fs.readdir(dir)).toEqual([]);
		await saveVideoWithRequiredCaptions(video, payload, save);
		expect(save).toHaveBeenCalledOnce();
		expect(await fs.readFile(srt, "utf8")).toContain("test");
		expect(await fs.readFile(vtt, "utf8")).toContain("test");
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
});
