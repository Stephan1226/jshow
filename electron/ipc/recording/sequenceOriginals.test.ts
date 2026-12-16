import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	indexOriginals,
	originalsIndexPath,
	readOriginals,
	resolveOriginal,
} from "./sequenceOriginals";

const profile = vi.hoisted(() => ({ root: "" }));
vi.mock("../../appPaths", () => ({
	get USER_DATA_PATH() {
		return profile.root;
	},
}));
async function video(file?: string) {
	const name = file
		? path.join(profile.root, file)
		: path.join(profile.root, ".jshow-media", randomUUID() + ".mp4");
	await fs.mkdir(path.dirname(name), { recursive: true });
	await fs.writeFile(name, "video");
	return name;
}
beforeEach(async () => {
	profile.root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "jshow-originals-"));
});
afterEach(async () => {
	await fs.rm(profile.root, { recursive: true, force: true });
});
it("keeps originals after a multi-append import discards its intermediate videos", async () => {
	const [a, b, c, first, last] = await Promise.all([
		video("녹화 1.mp4"),
		video("2.M4V"),
		video("다른 폴더/녹화 1.mp4"),
		video(),
		video(),
	]);
	await indexOriginals(first, a, b);
	await indexOriginals(last, first, c);
	await fs.rm(first);
	await fs.rm(originalsIndexPath(first));
	const originals = await readOriginals(last);
	expect(originals.map((file) => file.path)).toEqual([a, b, c]);
	expect(await resolveOriginal(originals, 1)).toBe(b);
	expect(await resolveOriginal(originals, 2)).toBe(c);
	for (const invalid of [-1, 3, 0.5, "1", null])
		expect(await resolveOriginal(originals, invalid)).toBeNull();
});
it("rejects a different sequence with a copied filename or altered contents", async () => {
	const [a, b, sequence] = await Promise.all([video("one.mp4"), video("two.webm"), video()]);
	await indexOriginals(sequence, a, b);
	const copy = await video(path.join("elsewhere", ".jshow-media", path.basename(sequence)));
	expect(await readOriginals(copy)).toEqual([]);
	await fs.appendFile(sequence, "unrelated");
	expect(await readOriginals(sequence)).toEqual([]);
});
it("refuses deleted and substituted recordings without losing other originals", async () => {
	const [a, b, sequence] = await Promise.all([video("one.mp4"), video("two.mov"), video()]);
	await indexOriginals(sequence, a, b);
	const list = await readOriginals(sequence);
	await fs.rm(a);
	expect(await resolveOriginal(list, 0)).toBeNull();
	await fs.writeFile(a, "different");
	expect(await resolveOriginal(list, 0)).toBeNull();
	expect(await resolveOriginal(list, 1)).toBe(b);
	await fs.writeFile(originalsIndexPath(sequence), "{incomplete");
	expect(await readOriginals(sequence)).toEqual([]);
});
it("does not take paths from a sidecar supplied with a project", async () => {
	const sequence = await video();
	const foreign = await video("private.mp4");
	await fs.writeFile(sequence + ".originals.json", JSON.stringify([foreign]));
	expect(await readOriginals(sequence)).toEqual([]);
});
