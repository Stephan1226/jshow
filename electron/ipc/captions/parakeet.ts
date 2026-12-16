import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { cancellableLookup } from "../mediaToolProcess";
import type { CaptionCuePayload, CaptionWordPayload } from "../types";
import { assertParakeetModelDirectory } from "./parakeetModel";
import { buildCaptionTextFromWords } from "./parser";

export interface ParakeetResult {
	text: string;
	tokens: string[];
	timestamps: number[];
	durations: number[];
}

/** SentencePiece pieces carry real TDT start times and durations, in seconds. */
export function parseParakeetWords(result: ParakeetResult, offsetMs = 0): CaptionWordPayload[] {
	if (!result.tokens.length) {
		if (result.text.trim()) throw new Error("Parakeet returned text without word timings.");
		return [];
	}
	const words: CaptionWordPayload[] = [];
	let pendingSpace = false;
	for (let i = 0; i < result.tokens.length; i++) {
		const token = result.tokens[i];
		if (/^<[^>]+>$/.test(token)) continue;
		const start = result.timestamps[i];
		const duration = result.durations[i];
		if (!Number.isFinite(start) || !Number.isFinite(duration) || start < 0 || duration < 0) {
			throw new Error("Parakeet returned invalid token timings.");
		}
		const text = token.replace(/▁/g, " ");
		if (!text.trim()) {
			pendingSpace = pendingSpace || /\s/.test(text);
			continue;
		}
		const startMs = offsetMs + Math.round(start * 1000);
		const endMs = Math.max(startMs + 1, offsetMs + Math.round((start + duration) * 1000));
		// Closing punctuation belongs to the preceding word even if the tokenizer
		// emitted a separate space. It must not become its own highlighted word.
		const attachesPunctuation = /^[,.;:!?%)\]}’'…]+$/u.test(text.trim());
		if (words.length && (attachesPunctuation || (!pendingSpace && !/^\s/.test(text)))) {
			words[words.length - 1].text += attachesPunctuation ? text.trim() : text;
			words[words.length - 1].endMs = Math.max(words[words.length - 1].endMs, endMs);
		} else {
			words.push({
				text: text.trim(),
				startMs,
				endMs,
				...(words.length ? { leadingSpace: true } : {}),
			});
		}
		pendingSpace = /\s$/.test(text);
	}
	// A decoder can stretch its final token across trailing silence. Bound that
	// estimate after joining subwords so the whole word cannot linger indefinitely.
	return words.map((word) => ({ ...word, endMs: Math.min(word.endMs, word.startMs + 2500) }));
}

/**
 * TDT can date the start of a word well inside preceding digital silence,
 * or attach punctuation seconds after speech ends. Only narrow its estimate
 * if the exact PCM within that word proves there is a long run of zeroes.
 * Keep half an 80 ms decoder step around the nonzero signal. No noise gate.
 */
export function alignParakeetWord(
	word: CaptionWordPayload,
	samples: Float32Array,
	offsetMs: number,
): CaptionWordPayload {
	const perMs = 16;
	const minimumRun = 200 * perMs;
	const marginMs = 40;
	const start = (word.startMs - offsetMs) * perMs;
	const end = (word.endMs - offsetMs) * perMs;
	// Leave partial/empty intervals at window boundaries to the decoder.
	if (start < 0 || end > samples.length || end - start <= minimumRun) return word;
	let first = start;
	while (first < end && samples[first] === 0) first++;
	if (first === end) return word;
	let last = end - 1;
	while (last > first && samples[last] === 0) last--;
	const startMs =
		first - start >= minimumRun
			? offsetMs + Math.floor(first / perMs) - marginMs
			: word.startMs;
	const endMs =
		end - (last + 1) >= minimumRun
			? offsetMs + Math.ceil((last + 1) / perMs) + marginMs
			: word.endMs;
	return startMs === word.startMs && endMs === word.endMs ? word : { ...word, startMs, endMs };
}

/** Only adjust a word separated from every other estimate. A new
 * decode can start before several of the preceding words at a seam,
 * so checking just the immediate neighbors can change their order. */
export function applyParakeetAlignments(
	words: CaptionWordPayload[],
	aligned: WeakMap<CaptionWordPayload, CaptionWordPayload>,
): CaptionWordPayload[] {
	let latestEnd = -Infinity;
	const result = words.map((word) => {
		const followsPrevious = word.startMs >= latestEnd;
		latestEnd = Math.max(latestEnd, word.endMs);
		return followsPrevious ? (aligned.get(word) ?? word) : word;
	});
	let earliestStart = Infinity;
	for (let i = words.length - 1; i >= 0; i--) {
		const word = words[i];
		if (word.endMs > earliestStart) result[i] = word;
		earliestStart = Math.min(earliestStart, word.startMs);
	}
	return result;
}

/** Reconcile overlapping decodes by a shared spoken word, rather than independent
 * timestamp cutoffs: estimates can move across a window boundary between decodes. */
export function mergeParakeetWindows(
	previous: CaptionWordPayload[],
	next: CaptionWordPayload[],
	seamMs: number,
): CaptionWordPayload[] {
	if (!previous.length) return next;
	if (!next.length) return previous;
	const normalize = (text: string) => text.toLocaleLowerCase().replace(/\p{P}/gu, "");
	let anchor: { left: number; right: number; score: number } | null = null;
	for (let left = previous.length - 1; left >= 0; left--) {
		if (previous[left].endMs < seamMs - 2000) break;
		for (let right = 0; right < next.length && next[right].startMs <= seamMs + 2000; right++) {
			const word = normalize(previous[left].text);
			if (
				!word ||
				word !== normalize(next[right].text) ||
				Math.abs(previous[left].startMs - next[right].startMs) > 1000
			)
				continue;
			let matches = 0;
			for (let delta = -2; delta <= 2; delta++) {
				if (
					previous[left + delta] &&
					next[right + delta] &&
					normalize(previous[left + delta].text) === normalize(next[right + delta].text)
				)
					matches++;
			}
			const score =
				// One neighboring-word match outweighs small TDT timing jitter, but
				// not a different repeated occurrence hundreds of milliseconds away.
				matches * 250 -
				Math.abs(previous[left].startMs - next[right].startMs) -
				Math.abs(next[right].startMs - seamMs) * 0.001;
			if (!anchor || score > anchor.score) anchor = { left, right, score };
		}
	}
	if (anchor) return [...previous.slice(0, anchor.left), ...next.slice(anchor.right)];
	// With no shared words (e.g. a pause or disagreeing recognition), prefer the
	// prior decoder before the seam and the new decoder afterwards.
	return [
		...previous.filter((word) => (word.startMs + word.endMs) / 2 < seamMs),
		...next.filter((word) => (word.startMs + word.endMs) / 2 >= seamMs),
	];
}

type Stream = {
	acceptWaveform(wave: { sampleRate: number; samples: Float32Array }): void;
};
type Recognizer = {
	createStream(): Stream;
	decodeAsync(stream: Stream): Promise<ParakeetResult>;
};
type Sherpa = {
	OfflineRecognizer: { createAsync(config: unknown): Promise<Recognizer> };
};
const nodeRequire = createRequire(import.meta.url);

/** Read only the PCM data needed for each window, so long recordings stay bounded. */
async function getPcmData(file: fs.FileHandle) {
	const header = Buffer.alloc(12);
	await file.read(header, 0, 12, 0);
	if (
		!["RIFF", "RF64"].includes(header.toString("ascii", 0, 4)) ||
		header.toString("ascii", 8, 12) !== "WAVE"
	) {
		throw new Error("Caption audio is not a PCM WAV file.");
	}
	const size = (await file.stat()).size;
	let offset = 12;
	let validFormat = false;
	while (offset + 8 <= size) {
		const chunk = Buffer.alloc(8);
		await file.read(chunk, 0, 8, offset);
		const length = chunk.readUInt32LE(4);
		const name = chunk.toString("ascii", 0, 4);
		if (name === "fmt ") {
			if (length < 16) throw new Error("Invalid caption audio format.");
			const fmt = Buffer.alloc(16);
			await file.read(fmt, 0, 16, offset + 8);
			validFormat =
				fmt.readUInt16LE(0) === 1 &&
				fmt.readUInt16LE(2) === 1 &&
				fmt.readUInt32LE(4) === 16000 &&
				fmt.readUInt16LE(14) === 16;
		}
		if (name === "data") {
			if (!validFormat) throw new Error("Caption audio must be 16 kHz mono PCM16.");
			return {
				offset: offset + 8,
				samples: Math.floor(Math.min(length, size - offset - 8) / 2),
			};
		}
		offset += 8 + length + (length % 2);
	}
	throw new Error("Caption audio has no PCM data.");
}

export async function transcribeParakeetAudio(
	wavPath: string,
	modelPath: string,
	signal?: AbortSignal,
): Promise<CaptionCuePayload[]> {
	signal?.throwIfAborted();
	await cancellableLookup(signal, () => assertParakeetModelDirectory(modelPath));
	signal?.throwIfAborted();
	let sherpa: Sherpa;
	try {
		sherpa = nodeRequire("sherpa-onnx-node") as Sherpa;
	} catch (error) {
		throw new Error(
			`The bundled Parakeet runtime could not load (${process.platform}/${process.arch}). Reinstall jshow. ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	// Both initialization and decoding use the native async API; neither blocks Electron's event loop.
	const recognizer = await sherpa.OfflineRecognizer.createAsync({
		featConfig: { sampleRate: 16000, featureDim: 80 },
		modelConfig: {
			transducer: {
				encoder: path.join(modelPath, "encoder.int8.onnx"),
				decoder: path.join(modelPath, "decoder.int8.onnx"),
				joiner: path.join(modelPath, "joiner.int8.onnx"),
			},
			tokens: path.join(modelPath, "tokens.txt"),
			numThreads: 2,
			provider: "cpu",
			modelType: "nemo_transducer",
		},
	});
	signal?.throwIfAborted();
	const file = await fs.open(wavPath, "r");
	try {
		const pcm = await getPcmData(file);
		let words: CaptionWordPayload[] = [];
		// Preserve the original decoder estimates for seam matching. Keep
		// just the adjusted word, never the PCM, after each window.
		const aligned = new WeakMap<CaptionWordPayload, CaptionWordPayload>();
		const windowSamples = 30 * 16000;
		const context = 2 * 16000;
		for (let core = 0; core < pcm.samples; core += windowSamples) {
			const start = Math.max(0, core - context);
			const end = Math.min(pcm.samples, core + windowSamples + context);
			const bytes = Buffer.alloc((end - start) * 2);
			const { bytesRead } = await file.read(bytes, 0, bytes.length, pcm.offset + start * 2);
			if (bytesRead !== bytes.length)
				throw new Error("Caption audio was truncated during transcription.");
			signal?.throwIfAborted();
			const samples = new Float32Array(end - start);
			for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(i * 2) / 32768;
			const stream = recognizer.createStream();
			stream.acceptWaveform({ sampleRate: 16000, samples });
			const decoding = recognizer.decodeAsync(stream);
			// The isolated editor test observes the actual callback boundary,
			// without recording paths, speech, model output or wall-clock time.
			const diagnose = Boolean(process.env.JSHOW_DEV_OPEN_RECORDING_INPUT);
			if (diagnose) console.log("[parakeet] decode-started");
			const result = await decoding;
			if (diagnose)
				console.log(
					signal?.aborted ? "[parakeet] decode-canceled" : "[parakeet] decode-completed",
				);
			signal?.throwIfAborted();
			const chunkWords = parseParakeetWords(result, start / 16);
			for (const word of chunkWords) {
				const adjusted = alignParakeetWord(word, samples, start / 16);
				if (adjusted !== word) aligned.set(word, adjusted);
			}
			words = mergeParakeetWindows(words, chunkWords, core / 16);
		}
		words = applyParakeetAlignments(
			words.filter((word) => word.startMs < pcm.samples / 16),
			aligned,
		).map((word, index) => ({
			...word,
			endMs: Math.min(word.endMs, pcm.samples / 16),
			...(index > 0 ? { leadingSpace: true } : {}),
		}));
		if (!words.length) return [];
		return [
			{
				id: "caption-1",
				startMs: words[0].startMs,
				endMs: words[words.length - 1].endMs,
				text: buildCaptionTextFromWords(words),
				words,
			},
		];
	} finally {
		await file.close();
	}
}
