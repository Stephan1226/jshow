import { isUtf8 } from "node:buffer";
import type {
	CaptionCuePayload,
	CaptionWordPayload,
	WhisperJsonSegment,
	WhisperJsonToken,
} from "../types";

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

export function buildCaptionTextFromWords(words: CaptionWordPayload[]): string {
	return words
		.map((word, index) => `${index > 0 && word.leadingSpace ? " " : ""}${word.text}`)
		.join("")
		.trim();
}

export function parseWhisperJsonWords(tokens: unknown): CaptionWordPayload[] {
	if (!Array.isArray(tokens)) {
		return [];
	}

	const words: CaptionWordPayload[] = [];
	let nextLeadingSpace = false;
	let textOffset = 0;
	const tokenText = (token: unknown): string => {
		if (!token || typeof token !== "object") return "";
		const text = (token as WhisperJsonToken).text;
		return typeof text === "string" && !/^\[_[^\]]+\]$/.test(text) ? text : "";
	};
	const transcript = tokens.map(tokenText).join("");
	// Spaces do not delimit words in these scripts. Split only where a linguistic
	// boundary also coincides with an actual timestamped token boundary; never
	// invent timing for several words emitted inside the same model token.
	const unspaced =
		/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u.test(
			transcript,
		);
	const wordBoundaries = unspaced
		? new Set(
				Array.from(
					new Intl.Segmenter(undefined, { granularity: "word" }).segment(transcript),
				)
					.filter((segment) => segment.isWordLike)
					.map((segment) => segment.index),
			)
		: new Set<number>();

	for (const token of tokens) {
		if (!token || typeof token !== "object") {
			continue;
		}

		const tokenData = token as WhisperJsonToken;
		const tokenText = typeof tokenData.text === "string" ? tokenData.text : "";
		if (!tokenText || /^\[_[^\]]+\]$/.test(tokenText)) {
			continue;
		}

		const tokenStartMs = isFiniteNumber(tokenData.offsets?.from)
			? Math.round(tokenData.offsets.from)
			: null;
		const tokenEndMs = isFiniteNumber(tokenData.offsets?.to)
			? Math.round(tokenData.offsets.to)
			: null;
		const parts = tokenText.match(/\s+|[^\s]+/g) ?? [];

		for (const part of parts) {
			const partOffset = textOffset;
			textOffset += part.length;
			if (/^\s+$/.test(part)) {
				nextLeadingSpace = words.length > 0;
				continue;
			}

			const previousWord = words.length > 0 ? words[words.length - 1] : null;
			if (previousWord && !nextLeadingSpace && /^\p{P}+$/u.test(part)) {
				previousWord.text += part;
				continue;
			}
			if (tokenStartMs == null || tokenEndMs == null || tokenEndMs <= tokenStartMs) return [];

			if (!previousWord || nextLeadingSpace || wordBoundaries.has(partOffset)) {
				words.push({
					text: part,
					startMs: tokenStartMs,
					endMs: tokenEndMs,
					...(words.length > 0 ? { leadingSpace: nextLeadingSpace } : {}),
				});
			} else {
				previousWord.text += part;
				previousWord.endMs = Math.max(previousWord.endMs, tokenEndMs);
			}

			nextLeadingSpace = false;
		}
	}

	return words.filter((word) => word.text.trim().length > 0);
}

/**
 * whisper.cpp can divide the UTF-8 bytes of one character between JSON
 * strings. In a byte-preserving (latin1) parse, collect adjacent fragments
 * before decoding. A joined token spans only its actual first/last timestamps.
 * Use the complete segment instead if the original text cannot be recovered.
 */
function restoreSplitTokens(tokens: unknown, segmentText: string): WhisperJsonToken[] {
	if (!Array.isArray(tokens) || !segmentText) return [];
	const groups: WhisperJsonToken[] = [];
	const pieces: string[] = [];
	let first: WhisperJsonToken | undefined;
	const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
	try {
		for (let i = 0; i < tokens.length; i++) {
			const token = tokens[i] as WhisperJsonToken;
			if (typeof token?.text !== "string" || /[\u0100-\uffff]/.test(token.text)) return [];
			first ??= token;
			pieces.push(token.text);
			const next = tokens[i + 1]?.text;
			if (typeof next === "string" && (next.charCodeAt(0) & 0xc0) === 0x80) continue;
			const text = decoder.decode(Buffer.from(pieces.join(""), "latin1"));
			groups.push({ text, offsets: { from: first.offsets?.from, to: token.offsets?.to } });
			pieces.length = 0;
			first = undefined;
		}
	} catch {
		return [];
	}
	const restored = groups
		.map(({ text }) => (typeof text === "string" && !/^\[_[^\]]+\]$/.test(text) ? text : ""))
		.join("")
		.trim();
	return restored === segmentText ? groups : [];
}

export function parseWhisperJsonCues(
	content: string | Buffer,
	damagedIds = new Set<string>(),
): CaptionCuePayload[] {
	try {
		const decoded = content.toString();
		const parsed = JSON.parse(decoded) as {
			transcription?: unknown;
		};

		if (!Array.isArray(parsed.transcription)) {
			return [];
		}

		// The normal, valid UTF-8 case parses just once. Keep the ordinary
		// decoded segment text as an independent check on recovered token bytes.
		const raw =
			Buffer.isBuffer(content) && !isUtf8(content)
				? JSON.parse(content.toString("latin1")).transcription
				: undefined;
		const cues = parsed.transcription
			.map((segment, index) => {
				if (!segment || typeof segment !== "object") {
					return null;
				}

				const segmentData = segment as WhisperJsonSegment;
				const startMs = isFiniteNumber(segmentData.offsets?.from)
					? Math.round(segmentData.offsets.from)
					: null;
				const endMs = isFiniteNumber(segmentData.offsets?.to)
					? Math.round(segmentData.offsets.to)
					: null;
				const segmentText =
					typeof segmentData.text === "string" ? segmentData.text.trim() : "";

				if (startMs == null || endMs == null || endMs <= startMs) {
					return null;
				}

				const damaged =
					raw &&
					Array.isArray(segmentData.tokens) &&
					segmentData.tokens.some(
						(token) => typeof token?.text === "string" && token.text.includes("\uFFFD"),
					);
				const rawText = raw?.[index]?.text;
				const invalidSegment =
					segmentText.includes("\uFFFD") &&
					typeof rawText === "string" &&
					!isUtf8(Buffer.from(rawText, "latin1"));
				const words = parseWhisperJsonWords(
					damaged
						? restoreSplitTokens(raw?.[index]?.tokens, segmentText)
						: segmentData.tokens,
				);
				const text = words.length > 0 ? buildCaptionTextFromWords(words) : segmentText;
				const id = `caption-${index + 1}`;
				// A legitimate U+FFFD from a valid UTF-8 string is still transcript text.
				if (!words.length && (invalidSegment || (!segmentText && damaged)))
					damagedIds.add(id);

				if (!text && !damagedIds.has(id)) return null;
				return { id, startMs, endMs, text, ...(words.length > 0 ? { words } : {}) };
			})
			.filter((cue): cue is CaptionCuePayload => cue != null);
		return cues;
	} catch (error) {
		console.warn("[auto-captions] Failed to parse Whisper JSON output:", error);
		return [];
	}
}

export function parseSrtTimestamp(value: string): number | null {
	const match = value.trim().match(/^(\d{2}):(\d{2}):(\d{2}),(\d{3})$/);
	if (!match) {
		return null;
	}

	const [, hours, minutes, seconds, milliseconds] = match;
	return (
		Number(hours) * 60 * 60 * 1000 +
		Number(minutes) * 60 * 1000 +
		Number(seconds) * 1000 +
		Number(milliseconds)
	);
}

export function parseSrtCues(content: string): CaptionCuePayload[] {
	return content
		.split(/\r?\n\r?\n/)
		.map((block, index) => {
			const lines = block.split(/\r?\n/).map((line) => line.trim());
			const timingLine = lines.find((line) => line.includes("-->"));
			if (!timingLine) {
				return null;
			}

			const [rawStart, rawEnd] = timingLine.split("-->").map((part) => part.trim());
			const startMs = parseSrtTimestamp(rawStart);
			const endMs = parseSrtTimestamp(rawEnd);
			if (startMs == null || endMs == null || endMs <= startMs) {
				return null;
			}

			const text = lines
				.slice(lines.indexOf(timingLine) + 1)
				.filter((line) => line.length > 0)
				.join("\n")
				.trim();

			if (!text) {
				return null;
			}

			return {
				id: `caption-${index + 1}`,
				startMs,
				endMs,
				text,
			};
		})
		.filter((cue): cue is CaptionCuePayload => cue != null);
}

export function shouldRetryWhisperWithoutJson(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	return /(?:unknown|unrecognized|unsupported) (?:argument|option)[:\s=]+['"]?--?(?:ojf|output-json-full)\b/i.test(
		message,
	);
}
