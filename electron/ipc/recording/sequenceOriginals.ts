import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { USER_DATA_PATH } from "../../appPaths";
import { getMediaContentType } from "../../mediaTypes";
import { isLibrarySequenceSource } from "./sequenceSource";

interface LocalVideo {
	path: string;
	identity: string;
}

interface OriginalsIndex {
	sequence: LocalVideo;
	originals: LocalVideo[];
}

// Store paths only in this profile. A shared project must not grant access to
// arbitrary files by supplying an "originals" list or a sidecar beside a video.
export function originalsIndexPath(output: string) {
	const key = createHash("sha256").update(path.basename(output)).digest("hex");
	return path.join(USER_DATA_PATH, "recording-originals", key + ".json");
}

async function identify(file: string): Promise<LocalVideo> {
	const canonical = await fs.realpath(file);
	const stat = await fs.stat(canonical);
	if (!stat.isFile() || !getMediaContentType(canonical).startsWith("video/"))
		throw new Error("Not a video");
	return {
		path: canonical,
		identity: [stat.dev, stat.ino, stat.birthtimeMs, stat.size, stat.mtimeMs].join("/"),
	};
}

function sameVideo(left: LocalVideo, right: LocalVideo) {
	return left.path === right.path && left.identity === right.identity;
}

export async function readOriginals(output: string): Promise<LocalVideo[]> {
	if (!isLibrarySequenceSource(output)) return [];
	try {
		const file = originalsIndexPath(output);
		if ((await fs.stat(file)).size > 4 * 1024 * 1024) return [];
		const index: OriginalsIndex = JSON.parse(await fs.readFile(file, "utf8"));
		if (!sameVideo(await identify(output), index.sequence) || !Array.isArray(index.originals))
			return [];
		return index.originals.filter(
			(item) =>
				typeof item?.path === "string" &&
				path.isAbsolute(item.path) &&
				typeof item.identity === "string",
		);
	} catch {
		return [];
	}
}

/** Called only for approved inputs of a completed local import. Flatten the list
 * before earlier temporary sequences are discarded by finish-recording-import. */
export async function indexOriginals(output: string, current: string, added: string) {
	const sequence = await identify(output);
	const originals = new Map<string, LocalVideo>();
	for (const source of [current, added]) {
		const prior = await readOriginals(source);
		for (const video of prior.length ? prior : [await identify(source)]) {
			originals.set(video.path, video);
		}
	}
	const file = originalsIndexPath(output);
	await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
	await fs.writeFile(file, JSON.stringify({ sequence, originals: [...originals.values()] }), {
		flag: "wx",
		mode: 0o600,
	});
}

/** Only reveal the same file that was imported, even for external clips that
 * are no longer readable by the renderer after a restart. Never grant read access. */
export async function resolveOriginal(originals: LocalVideo[], choice: unknown) {
	if (typeof choice !== "number" || !Number.isSafeInteger(choice) || choice < 0) return null;
	const video = originals[choice];
	if (!video) return null;
	const actual = await identify(video.path).catch(() => null);
	return actual && sameVideo(actual, video) ? actual.path : null;
}
