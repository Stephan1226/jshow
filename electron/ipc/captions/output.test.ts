import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readWhisperCaptionOutput } from "./output";
import { segmentCuesIntoPhrases } from "./segment";

let directory: string;
let output: string;
beforeEach(async () => {
	directory = await fs.mkdtemp(path.join(os.tmpdir(), "jshow-caption-output-"));
	output = path.join(directory, "speech");
	await fs.writeFile(`${output}.srt`, "1\n00:00:01,200 --> 00:00:02,400\nFallback speech\n");
});
afterEach(async () => {
	await fs.rm(directory, { recursive: true, force: true });
});
it.each([
	undefined,
	"invalid json",
	'{"transcription":[]}',
])("uses SRT when JSON is unusable: %s", async (json) => {
	if (json !== undefined) await fs.writeFile(`${output}.json`, json);
	const cues = await readWhisperCaptionOutput(output, true);
	expect(cues).toEqual([
		{ id: "caption-1", startMs: 1200, endMs: 2400, text: "Fallback speech" },
	]);
});
it("prefers valid JSON word timing", async () => {
	await fs.writeFile(
		`${output}.json`,
		JSON.stringify({
			transcription: [
				{
					offsets: { from: 1200, to: 2400 },
					text: "Timed speech",
					tokens: [
						{ text: "Timed", offsets: { from: 1200, to: 1800 } },
						{ text: " speech", offsets: { from: 1800, to: 2400 } },
					],
				},
			],
		}),
	);
	const cues = await readWhisperCaptionOutput(output, true);
	expect(cues[0].text).toBe("Timed speech");
	expect(cues[0].words).toHaveLength(2);
	expect(cues[0].words?.[1].startMs).toBe(1800);
});
it("still surfaces missing subtitle output", async () => {
	await fs.rm(`${output}.srt`);
	await expect(readWhisperCaptionOutput(output, false)).rejects.toMatchObject({ code: "ENOENT" });
});

// Preserve the raw bytes across token boundaries. Encoding the entire
// fixture as a UTF-8 JS string would hide the actual whisper.cpp output.
function byteSplitJson(text: string, pieces: Buffer[]) {
	return Buffer.from(
		JSON.stringify({
			transcription: [
				{
					text: Buffer.from(text).toString("latin1"),
					offsets: { from: 0, to: 1000 },
					tokens: pieces.map((piece, i) => ({
						text: piece.toString("latin1"),
						offsets: { from: 100 * i, to: 100 * i + 90 },
					})),
				},
			],
		}),
		"latin1",
	);
}
it("repairs chained Korean splits and preserves the first and last token times", async () => {
	const first = Buffer.from(" 지금부터");
	const second = Buffer.from(" 화면");
	const bytes = byteSplitJson(" 지금부터 화면 녹화", [
		Buffer.from("[_BEG_]"),
		first.subarray(0, 6),
		first.subarray(6, 8),
		first.subarray(8),
		second.subarray(0, 5),
		second.subarray(5),
		Buffer.from(" 녹화"),
		Buffer.from("[_TT_50]"),
	]);
	expect(bytes.toString()).toContain("\uFFFD");
	await fs.writeFile(output + ".json", bytes);
	const [cue] = await readWhisperCaptionOutput(output, true);
	expect(cue.text).toBe("지금부터 화면 녹화");
	expect(cue.words).toEqual([
		{ text: "지금부터", startMs: 100, endMs: 390 },
		{ text: "화면", startMs: 400, endMs: 590, leadingSpace: true },
		{ text: "녹화", startMs: 600, endMs: 690, leadingSpace: true },
	]);
});
it.each(["가", "好", "あ", "é", "🙂"])("restores %s split at every byte", async (text) => {
	const parts = Array.from(Buffer.from(text), (byte) => Buffer.from([byte]));
	await fs.writeFile(output + ".json", byteSplitJson(text, parts));
	const [cue] = await readWhisperCaptionOutput(output, true);
	expect(cue.text).toBe(text);
	expect(cue.words).toEqual([{ text, startMs: 0, endMs: 100 * parts.length - 10 }]);
});
it.each([
	[0xeb],
	[0xed, 0x99, 0x94],
])("uses intact segment text if a token is truncated or decodes to the wrong word", async (...bytes) => {
	const piece = Buffer.from(bytes);
	await fs.writeFile(
		output + ".json",
		byteSplitJson("자막", [piece.subarray(0, 1), piece.subarray(1)]),
	);
	const [cue] = await readWhisperCaptionOutput(output, true);
	expect(cue.text).toBe("자막");
	expect(cue.words).toBeUndefined();
});
it.each([
	"valid",
	"invalid",
	"missing",
	"different time",
])("keeps good timestamps alongside a corrupt segment with %s SRT", async (mode) => {
	const json = JSON.stringify({
		transcription: [
			{
				text: "Hello",
				offsets: { from: 0, to: 1000 },
				tokens: [{ text: "Hello", offsets: { from: 100, to: 800 } }],
			},
			{
				text: "bad#",
				offsets: { from: 1200, to: 2400 },
				tokens: [{ text: "bad#", offsets: { from: 1200, to: 2400 } }],
			},
		],
	});
	await fs.writeFile(output + ".json", Buffer.from(json.replace(/#/g, "\xec"), "latin1"));
	if (mode === "missing") await fs.rm(output + ".srt");
	if (mode === "invalid")
		await fs.writeFile(
			output + ".srt",
			Buffer.from("1\n00:00:01,200 --> 00:00:02,400\nbad\xec\n", "latin1"),
		);
	if (mode === "different time")
		await fs.writeFile(output + ".srt", "1\n00:00:00,000 --> 00:00:01,000\nOther\n");
	const cues = await readWhisperCaptionOutput(output, true);
	expect(cues[0].words).toEqual([{ text: "Hello", startMs: 100, endMs: 800 }]);
	expect(cues[1].text).toBe(mode === "valid" ? "Fallback speech" : "bad�");
	expect(cues[1].words).toBeUndefined();
});
it("keeps a valid replacement character and its timing", async () => {
	await fs.writeFile(output + ".json", byteSplitJson("�", [Buffer.from("�")]));
	const [cue] = await readWhisperCaptionOutput(output, true);
	expect(cue.words).toEqual([{ text: "�", startMs: 0, endMs: 90 }]);
});
it("preserves Chinese token boundaries without adding spaces during re-segmentation", async () => {
	const first = Buffer.from("我们");
	await fs.writeFile(
		output + ".json",
		byteSplitJson("我们开始录制屏幕。", [
			first.subarray(0, 4),
			first.subarray(4),
			Buffer.from("开始"),
			Buffer.from("录制"),
			Buffer.from("屏幕。"),
		]),
	);
	const cues = segmentCuesIntoPhrases(await readWhisperCaptionOutput(output, true), []);
	expect(cues[0].text).toBe("我们开始录制屏幕。");
	expect(cues[0].words?.slice(1).every((w) => w.leadingSpace === false)).toBe(true);
});
