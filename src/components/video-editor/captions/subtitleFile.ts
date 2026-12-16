import { MAX_CAPTION_LENGTH, MAX_CUES, MAX_TEXT_LENGTH, MAX_WORDS } from "@/shared/captionLimits";
import { normalizeCaptionWords, updateCaptionCuesForEditedTarget } from "../captionEditing";
import { createCaptionCue } from "../captionOps";
import type { CaptionCue } from "../types";

export const MAX_SUBTITLE_BYTES = 2 * 1024 * 1024;

export { MAX_CAPTION_LENGTH };
export class TranscriptLimitError extends Error {}

// A short query can otherwise expand a small file into millions of timed words.
function measureTranscript() {
	let length = 0;
	let words = 0;
	return (text: string) => {
		length += text.length;
		if (length > MAX_TEXT_LENGTH) throw new TranscriptLimitError();
		words += text.match(/\S+/g)?.length ?? 0;
		if (words > MAX_WORDS) throw new TranscriptLimitError();
	};
}

function timestamp(value: string, vtt: boolean) {
	const parsed = /^(?:(\d{1,4}):)?([0-5]\d):([0-5]\d)([.,])(\d{3})$/.exec(value);
	if (!parsed || (!vtt && !parsed[1]) || (vtt && parsed[4] !== "."))
		throw new Error("Invalid subtitle time");
	return (
		(Number(parsed[1] ?? 0) * 3600 + Number(parsed[2]) * 60 + Number(parsed[3])) * 1000 +
		Number(parsed[5])
	);
}

export function displayTimestamp(ms: number) {
	const n = Math.abs(Math.round(ms));
	const pad = (value: number) => String(Math.floor(value)).padStart(2, "0");
	return (
		(ms < 0 ? "−" : "") +
		pad(n / 3600000) +
		":" +
		pad((n / 60000) % 60) +
		":" +
		pad((n / 1000) % 60) +
		"." +
		String(n % 1000).padStart(3, "0")
	);
}

function plainText(lines: string[], vtt: boolean) {
	// Decode once, without handing untrusted markup to a DOM parser.
	const named: Record<string, string> = {
		amp: "&",
		lt: "<",
		gt: ">",
		quot: '"',
		apos: "'",
		nbsp: " ",
		lrm: "\u200e",
		rlm: "\u200f",
	};
	const raw = lines.join("\n");
	if (
		raw.length > MAX_CAPTION_LENGTH ||
		(vtt
			? raw.includes("-->")
			: lines.some((line) => /^\s*\d{1,4}:\d{2}:\d{2}[.,]\d{3}\s+-->\s+\d/.test(line)))
	)
		throw new Error("Invalid subtitle block");
	return raw
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/?(?:b|i|u|ruby|rt|c|v|lang|font)(?:[.\s][^<>\n]*)?>|<[\d:.]+>/gi, "")
		.replace(
			/&(amp|lt|gt|quot|apos|nbsp|lrm|rlm|#\d{1,7}|#x[\da-fA-F]{1,6});/g,
			(match, code: string) => {
				if (!code.startsWith("#")) return named[code];
				const n =
					code[1] === "x" ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1));
				return n >= 32 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
					? String.fromCodePoint(n)
					: match;
			},
		)
		.replace(/([<&]|--)\u2060/g, "$1")
		.trim();
}

/** Caption times, like the editor's ASR data, are in original media milliseconds.
 * Never insert a partial file, infer missing timings or execute subtitle markup. */
export function parseSubtitleFile(data: string): CaptionCue[] {
	if (data.length > MAX_SUBTITLE_BYTES || data.includes("\0"))
		throw new Error("Invalid subtitle file");
	const blocks = data
		.replace(/^\uFEFF/, "")
		.replace(/\r\n?/g, "\n")
		.trim()
		.split(/\n(?:[ \t]*\n)+/);
	const vtt = /^WEBVTT(?:[ \t\n]|$)/.test(blocks[0]);
	if (vtt && blocks.shift()!.includes("-->")) throw new Error("Missing WebVTT header separator");
	const cues: CaptionCue[] = [];
	const measure = measureTranscript();
	for (const block of blocks) {
		const lines = block.split("\n");
		const first = lines[0].trim();
		if (vtt && /^(?:NOTE(?:[ \t]|$)|STYLE$|REGION$)/.test(first) && !lines[1]?.includes("-->"))
			continue;
		if (!first.includes("-->") && (vtt || /^\d+$/.test(first))) lines.shift();
		const time = lines
			.shift()
			?.trim()
			.split(/[ \t]+/);
		if (!time || time[1] !== "-->" || !time[2] || !lines.length || cues.length >= MAX_CUES)
			throw new Error("Invalid subtitle block");
		const startMs = timestamp(time[0], vtt);
		const endMs = timestamp(time[2], vtt);
		const text = plainText(lines, vtt);
		measure(text);
		if (!text || endMs <= startMs || startMs < (cues[cues.length - 1]?.endMs ?? 0))
			throw new Error("Empty, overlapping or unordered subtitles");
		cues.push({ ...createCaptionCue({ startMs, endMs, text }), exactTiming: true });
	}
	if (!cues.length) throw new Error("No subtitles");
	return cues;
}

/** Reuse inline word retiming, preserving the original word boundaries when possible. */
export function editCueText(cue: CaptionCue, text: string): CaptionCue {
	if (cue.text === text) return cue;
	const words = normalizeCaptionWords(cue);
	if (!words.length) return { ...cue, text: text.trim() };
	const edited =
		updateCaptionCuesForEditedTarget(
			[cue],
			{
				id: cue.id,
				startMs: cue.startMs,
				endMs: cue.endMs,
				text: cue.text,
				words: words.map((word, index) => ({
					cueId: cue.id,
					cueWordIndex: index,
					startMs: word.startMs,
					endMs: word.endMs,
					text: word.text,
					leadingSpace: Boolean(word.leadingSpace),
				})),
			},
			text,
		)[0] ?? cue;
	// Word alignment works on tokens, but the editor and subtitle sidecars
	// preserve explicit line breaks and intentional spaces in the transcript.
	return text.trim() ? { ...edited, text: text.trim() } : cue;
}

export function shiftCaptionTimes(cue: CaptionCue, ms: number): CaptionCue {
	if (!ms) return cue;
	const shift = <T extends { startMs: number; endMs: number }>(span: T) => ({
		...span,
		startMs: span.startMs + ms,
		endMs: span.endMs + ms,
	});
	return { ...shift(cue), ...(cue.words ? { words: cue.words.map(shift) } : {}) };
}

export interface CaptionDraft {
	cue: CaptionCue;
	text: string;
}

export function captionDrafts(cues: CaptionCue[]): CaptionDraft[] {
	return cues.map((cue) => ({ cue, text: cue.text }));
}

export function captionDraftIssue(
	rows: CaptionDraft[],
	offset: number,
	duration: number,
	imported = false,
) {
	if (!Number.isSafeInteger(offset)) return "range";
	if (
		(imported || offset !== 0) &&
		(!Number.isFinite(duration) ||
			duration <= 0 ||
			rows.some(({ cue }) => cue.startMs + offset < 0 || cue.endMs + offset > duration))
	)
		return "range";
	if (
		rows.some(
			({ cue, text }) =>
				(imported || text !== cue.text) &&
				(!text.trim() || text.length > MAX_CAPTION_LENGTH),
		)
	)
		return "invalidText";
	if (imported || rows.some(({ cue, text }) => cue.text !== text)) {
		try {
			const measure = measureTranscript();
			for (const row of rows) measure(row.text);
		} catch {
			return "limit";
		}
	}
	return null;
}

export function replaceInDrafts(rows: CaptionDraft[], query: string, replacement: string) {
	if (!query) return rows;
	const measure = measureTranscript();
	return rows.map((row) => {
		// Cap expansion before allocating a potentially very large replacement.
		const parts = row.text.split(query);
		if (parts.length === 1) {
			measure(row.text);
			return row;
		}
		const length = row.text.length + (parts.length - 1) * (replacement.length - query.length);
		if (length > MAX_CAPTION_LENGTH) throw new Error("Caption too long");
		const text = parts.join(replacement);
		measure(text);
		return { ...row, text };
	});
}
