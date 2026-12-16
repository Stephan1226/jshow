import { describe, expect, it } from "vitest";
import {
	serializeSrt,
	serializeVtt,
} from "../../../../electron/ipc/register/exportCaptionSidecars";
import {
	captionDraftIssue,
	captionDrafts,
	displayTimestamp,
	editCueText,
	MAX_CAPTION_LENGTH,
	MAX_SUBTITLE_BYTES,
	parseSubtitleFile,
	replaceInDrafts,
	shiftCaptionTimes,
} from "./subtitleFile";

const cue = {
	id: "one",
	startMs: 200,
	endMs: 1747,
	text: "친구야 hello",
	words: [
		{ text: "친구야", startMs: 210, endMs: 700 },
		{ text: "hello", startMs: 940, endMs: 1702, leadingSpace: true },
	],
};
describe("UTF-8 subtitle documents", () => {
	it.each([
		serializeSrt,
		serializeVtt,
	])("reads sidecar output including BOM, CRLF and a long duration", (serialize) => {
		const originals = [
			cue,
			{ startMs: 4_112_501, endMs: 4_115_316, text: "한국어\nnext line 👋" },
		];
		const result = parseSubtitleFile("\uFEFF" + serialize(originals).replaceAll("\n", "\r\n"));
		expect(result.map(({ text, startMs, endMs }) => ({ text, startMs, endMs }))).toEqual(
			originals.map(({ text, startMs, endMs }) => ({ text, startMs, endMs })),
		);
		expect(result[0].id).not.toBe(result[1].id);
	});
	it("supports cue identifiers, comments, regions, voice and styling without rendering HTML", () => {
		const result = parseSubtitleFile(
			"WEBVTT demo\nLanguage: ko\n\nNOTE metadata\nhi\n\nSTYLE\n::cue { color: red }\n\nREGION\nid:test\n\nintro\n00:02.000 --> 00:03.400 align:start\n<v Alex><c.a>Hello</c> &amp; <b>안녕</b> &#x1F600; &lt;3\n\n00:03.400 --> 01:04.123\nGood<br>bye",
		);
		expect(result).toMatchObject([
			{ startMs: 2000, endMs: 3400, text: "Hello & 안녕 😀 <3" },
			{ startMs: 3400, endMs: 64123, text: "Good\nbye" },
		]);
	});
	it.each([
		"",
		"WEBVTT\n\nNOTE no cues",
		"00:00:00,100 --> 00:00:00,100\nzero",
		"01:60:00,000 --> 02:10:00,000\nminutes",
		"00:00:04,000 --> 00:00:02,000\nnegative",
		"1\n00:00:00,000 --> 00:00:01,000\nhello\n\n2\nbad\nwrong",
		"00:00:00,000 --> 00:00:03,000\nhello\n\n00:00:02,000 --> 00:00:04,000\ncrossing",
		"WEBVTT\n00:00.123 --> 00:00.999\nno separator",
		"1\n00:00:00,000 --> 00:00:01,000\n<i></i>",
		"1\n00:00:00,000 --> 00:00:01,000\nzero\0byte",
	])("rejects the whole file when any block is invalid (%#)", (data) =>
		expect(() => parseSubtitleFile(data)).toThrow());
	it("bounds file size, cue size and replacement expansion", () => {
		expect(() => parseSubtitleFile("1".repeat(MAX_SUBTITLE_BYTES + 1))).toThrow();
		expect(() =>
			parseSubtitleFile(
				"00:00:00,000 --> 00:00:01,000\n" + "b".repeat(MAX_CAPTION_LENGTH + 1),
			),
		).toThrow();
		expect(() =>
			replaceInDrafts(captionDrafts([cue]), "l", "ab".repeat(MAX_CAPTION_LENGTH)),
		).toThrow();
	});
});
describe("transcript edits", () => {
	it("moves all word boundaries without modifying the original", () => {
		const revised = shiftCaptionTimes(editCueText(cue, "반가워요 jshow"), -128);
		expect(revised).toMatchObject({
			id: "one",
			startMs: 72,
			endMs: 1619,
			text: "반가워요 jshow",
			words: [
				{ text: "반가워요", startMs: 82, endMs: 572 },
				{ text: "jshow", startMs: 812, endMs: 1574, leadingSpace: true },
			],
		});
		expect(cue.words[1].text).toBe("hello");
		expect(cue.startMs).toBe(200);
	});
	it("uses literal replacement for punctuation and dollar signs", () => {
		const rows = captionDrafts([{ ...cue, text: "a.b. 한글" }]);
		expect(replaceInDrafts(rows, ".", "$&")[0].text).toBe("a$&b$& 한글");
		expect(rows[0].text).toBe("a.b. 한글");
		expect(replaceInDrafts(rows, "", "ignored")).toBe(rows);
	});
	it("refuses invalid time shifts or blank subtitles", () => {
		const rows = captionDrafts([cue]);
		expect(captionDraftIssue(rows, 253, 2000)).toBeNull();
		expect(captionDraftIssue(rows, -200, 2000)).toBeNull();
		for (const shift of [254, -201, NaN, 2.5, Infinity])
			expect(captionDraftIssue(rows, shift, 2000)).toBe("range");
		expect(captionDraftIssue([{ cue, text: "  " }], 0, 2000)).toBe("invalidText");
		expect(displayTimestamp(3661090)).toBe("01:01:01.090");
		expect(displayTimestamp(-2)).toBe("−00:00:00.002");
	});
});

it("keeps manual and imported line breaks while preserving word timings", () => {
	const text = "친구야\nhello";
	const wrapped = editCueText(cue, text);
	expect(wrapped.text).toBe(text);
	expect(wrapped.words).toEqual(cue.words);
	const next = editCueText(wrapped, "친구야\n  안녕");
	expect(next.text).toBe("친구야\n  안녕");
	expect(next.words?.[1]).toMatchObject({ startMs: 940, endMs: 1702, text: "안녕" });
});

it("allows a text-only correction with an untouched placeholder or old out-of-range cue", () => {
	const rows = [
		{ cue: { ...cue, text: "", endMs: 4000 }, text: "" },
		{ cue, text: "new" },
	];
	expect(captionDraftIssue(rows, 0, 2000)).toBeNull();
	expect(captionDraftIssue(rows, 10, 2000)).toBe("range");
	expect(captionDraftIssue(rows, 0, 5000, true)).toBe("invalidText");
});

it("keeps literal SubRip arrows and WebVTT identifiers that also name metadata blocks", () => {
	const arrow = { ...cue, text: "home --> settings" };
	expect(parseSubtitleFile(serializeSrt([arrow]))[0].text).toBe(arrow.text);
	const withIds = parseSubtitleFile(
		"WEBVTT\n\nREGION\n00:00.100 --> 00:00.300\nFirst\n\nSTYLE\n00:00.400 --> 00:00.500\nSecond",
	);
	expect(withIds.map((c) => c.text)).toEqual(["First", "Second"]);
	expect(editCueText(withIds[0], "Changed").exactTiming).toBe(true);
	expect(() =>
		parseSubtitleFile(
			"00:00:00,000 --> 00:00:01,000\nFirst\n00:00:01,000 --> 00:00:02,000\nSecond",
		),
	).toThrow();
});

it("bounds total work even when each individual replacement fits", () => {
	const rows = captionDrafts(
		Array.from({ length: 12000 }, () => ({ ...cue, text: "a".repeat(40) })),
	);
	expect(() => replaceInDrafts(rows, "a", "x ".repeat(50))).toThrow();
	expect(() => replaceInDrafts(rows, "a", "x".repeat(100))).toThrow();
	const full = Array.from({ length: 300 }, () => ({ cue, text: "word ".repeat(400) }));
	expect(captionDraftIssue(full, 0, 3000)).toBe("limit");
	expect(
		captionDraftIssue(
			full.map((r) => ({ ...r, text: "a ".repeat(350) })),
			0,
			3000,
		),
	).toBe("limit");
});
