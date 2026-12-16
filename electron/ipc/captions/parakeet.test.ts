import { describe, expect, it, vi } from "vitest";

vi.mock("./parakeetModel", () => ({ assertParakeetModelDirectory: vi.fn() }));

import {
	alignParakeetWord,
	applyParakeetAlignments,
	mergeParakeetWindows,
	parseParakeetWords,
} from "./parakeet";

describe("Parakeet word timestamps", () => {
	it("joins SentencePiece tokens and punctuation, preserving acoustic pauses and durations", () => {
		expect(
			parseParakeetWords(
				{
					text: "Hello, world!",
					tokens: ["▁Hel", "lo", ",", "▁world", "!"],
					timestamps: [0.1, 0.2, 0.3, 1.2, 1.5],
					durations: [0.1, 0.1, 0, 0.3, 0],
				},
				30000,
			),
		).toEqual([
			{ text: "Hello,", startMs: 30100, endMs: 30301 },
			{ text: "world!", startMs: 31200, endMs: 31501, leadingSpace: true },
		]);
	});
	it("preserves standalone SentencePiece word separators", () => {
		expect(
			parseParakeetWords({
				text: "Hello world",
				tokens: ["▁Hello", "▁", "world"],
				timestamps: [0, 0.2, 0.5],
				durations: [0.2, 0, 0.3],
			}),
		).toEqual([
			{ text: "Hello", startMs: 0, endMs: 200 },
			{ text: "world", startMs: 500, endMs: 800, leadingSpace: true },
		]);
	});
	it("keeps separated closing punctuation attached to the spoken word", () => {
		expect(
			parseParakeetWords({
				text: "Hello, world!",
				tokens: ["▁Hello", "▁", ",", "▁world", " !"],
				timestamps: [0, 0.2, 0.2, 0.5, 0.8],
				durations: [0.2, 0, 0, 0.3, 0],
			}).map((word) => word.text),
		).toEqual(["Hello,", "world!"]);
	});
	it("bounds stretched trailing word timings without changing ordinary speech", () => {
		expect(
			parseParakeetWords({
				text: "Wait here.",
				tokens: ["▁Wait", "▁here", "."],
				timestamps: [0.1, 1, 1.2],
				durations: [0.4, 16, 0],
			}),
		).toEqual([
			{ text: "Wait", startMs: 100, endMs: 500 },
			{ text: "here.", startMs: 1000, endMs: 3500, leadingSpace: true },
		]);
	});
	it("does not manufacture timings when the backend omits them", () => {
		expect(() =>
			parseParakeetWords({
				text: "Hi",
				tokens: ["▁Hi"],
				timestamps: [],
				durations: [],
			}),
		).toThrow("timings");
		expect(() =>
			parseParakeetWords({
				text: "Hi",
				tokens: [],
				timestamps: [],
				durations: [],
			}),
		).toThrow("without word timings");
	});
	it("accepts silence and ignores special tokens", () => {
		expect(
			parseParakeetWords({
				text: "",
				tokens: [],
				timestamps: [],
				durations: [],
			}),
		).toEqual([]);
		expect(
			parseParakeetWords({
				text: "",
				tokens: ["<blk>"],
				timestamps: [],
				durations: [],
			}),
		).toEqual([]);
	});
});

describe("Parakeet padding inside a word", () => {
	const word = { text: "quiet.", startMs: 28_160, endMs: 29_920, leadingSpace: true };
	it("only narrows sustained digital padding and keeps even the quietest PCM16 sample", () => {
		const pcm = new Float32Array(32_000);
		pcm[600 * 16 + 15] = -1 / 32768;
		pcm[1000 * 16] = 1 / 32768;
		expect(alignParakeetWord(word, pcm, 28_000)).toEqual({
			...word,
			startMs: 28_560,
			endMs: 29_041,
		});
	});
	it("ignores silence outside the word, short gaps and low background levels", () => {
		const pcm = new Float32Array(32_000);
		pcm.fill(1 / 32768, 360 * 16 - 1, 1720 * 16 + 1);
		expect(alignParakeetWord(word, pcm, 28_000)).toBe(word);
		pcm.fill(-1 / 32768);
		expect(alignParakeetWord(word, pcm, 28_000)).toBe(word);
	});
	it("does not infer speech from neighboring words, empty intervals or partial windows", () => {
		const pcm = new Float32Array(32_000);
		pcm[160 * 16 - 1] = 1;
		pcm[1920 * 16] = 1;
		expect(alignParakeetWord(word, pcm, 28_000)).toBe(word);
		pcm[900 * 16] = 1;
		expect(alignParakeetWord(word, pcm.subarray(0, 16_000), 28_000)).toBe(word);
		expect(alignParakeetWord(word, pcm, 28_200)).toBe(word);
	});
	it("retains a positive duration when speech reaches either boundary", () => {
		const pcm = new Float32Array(32_000);
		pcm[160 * 16] = 1;
		expect(alignParakeetWord(word, pcm, 28_000)).toEqual({ ...word, endMs: 28_201 });
		pcm.fill(0);
		pcm[1920 * 16 - 1] = 1;
		expect(alignParakeetWord(word, pcm, 28_000)).toEqual({ ...word, startMs: 29_879 });
	});
});

describe("Parakeet overlapping audio windows", () => {
	const word = (text: string, startMs: number, endMs: number) => ({ text, startMs, endMs });
	it("leaves all conflicting raw intervals unchanged even if the seam jumps back several words", () => {
		const left = [
			word("before", 28000, 28700),
			word("a", 29200, 29400),
			word("b", 29400, 29760),
			word("shared", 29760, 30000),
		];
		const right = [
			word("shared", 29200, 29280),
			word("d", 29280, 29680),
			word("e", 29680, 30000),
			word("after", 30000, 30400),
		];
		const merged = mergeParakeetWindows(left, right, 30000);
		expect(merged).toEqual([...left.slice(0, 3), ...right]);
		const aligned = new WeakMap(
			merged.map((w) => [w, { ...w, startMs: w.startMs + 20, endMs: w.endMs - 20 }]),
		);
		expect(applyParakeetAlignments(merged, aligned)).toEqual([
			aligned.get(merged[0]),
			...merged.slice(1, -1),
			aligned.get(merged[merged.length - 1]),
		]);
	});

	it("uses neighboring words to align a repeated word despite shifted estimates", () => {
		const previous = [
			word("go", 29000, 29080),
			word("left", 29100, 29180),
			word("go", 29200, 29280),
			word("right", 29300, 29380),
		];
		const next = [
			word("go", 29010, 29090),
			word("right", 29110, 29190),
			word("now", 29400, 29480),
		];
		const result = mergeParakeetWindows(previous, next, 30000);
		expect(result.map(({ text }) => text)).toEqual(["go", "left", "go", "right", "now"]);
		// Alignment chooses existing word estimates; it must not manufacture timing.
		expect(result.every((item) => [...previous, ...next].includes(item))).toBe(true);
	});
	it("keeps a seam word once when independent estimates shift to opposite sides", () => {
		const left = [word("Hello", 29000, 29300), word("world.", 29900, 30000)];
		const right = [
			word("hello", 29040, 29320),
			word("world,", 30000, 30100),
			word("again", 30500, 30700),
		];
		expect(mergeParakeetWindows(left, right, 30000).map((w) => w.text.toLowerCase())).toEqual([
			"hello",
			"world,",
			"again",
		]);
	});
	it("keeps a seam word when independent midpoints would discard both estimates", () => {
		expect(
			mergeParakeetWindows(
				[word("world", 30000, 30100)],
				[word("world", 29900, 30000)],
				30000,
			),
		).toEqual([word("world", 29900, 30000)]);
	});
	it("keeps repeated words at distinct times and preserves speech before silent windows", () => {
		const left = [word("go", 29000, 29200), word("go", 29700, 29900)];
		const right = [word("go", 29720, 29920), word("go", 30500, 30700)];
		expect(mergeParakeetWindows(left, right, 30000)).toHaveLength(3);
		expect(mergeParakeetWindows(left, [], 30000)).toEqual(left);
	});
});
