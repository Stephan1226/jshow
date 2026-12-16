import fs from "node:fs/promises";
import { parseSrtCues, parseWhisperJsonCues } from "./parser";

/** Older Whisper builds may emit SRT without the requested word-timing JSON. */
export async function readWhisperCaptionOutput(outputBase: string, jsonEnabled: boolean) {
	if (jsonEnabled) {
		let json: Buffer | undefined;
		try {
			json = await fs.readFile(`${outputBase}.json`);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		const damaged = new Set<string>();
		const timed = json?.length ? parseWhisperJsonCues(json, damaged) : [];
		if (timed.length && damaged.size) {
			// SRT and JSON can share the same bad segment. Replace only with
			// intact text at exactly the same time, keeping all other word timings.
			let srt = "";
			try {
				srt = await fs.readFile(outputBase + ".srt", "utf8");
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
			const backup = new Map(
				parseSrtCues(srt)
					.filter((cue) => !cue.text.includes("\uFFFD"))
					.map((cue) => [cue.startMs + "/" + cue.endMs, cue.text]),
			);
			for (const cue of timed) {
				if (damaged.has(cue.id))
					cue.text = backup.get(cue.startMs + "/" + cue.endMs) ?? cue.text;
			}
			return timed.filter((cue) => cue.text);
		}
		if (timed.length) return timed;
		console.warn("[auto-captions] No usable JSON timing output; falling back to SRT.");
	}
	return parseSrtCues(await fs.readFile(`${outputBase}.srt`, "utf8"));
}
