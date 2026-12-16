import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// Keep the review baseline outside the app's asset directory. A generator
// invocation must not overwrite this implicit part of the project format.
export function verifyWallpaperSet(dir) {
	const manifest = JSON.parse(
		readFileSync(new URL("../branding/wallpapers.json", import.meta.url), "utf8"),
	);
	const expected = Object.keys(manifest).sort();
	assert.equal(expected.length, 32);
	assert(expected.includes("wispysky.mp4"));
	const entries = readdirSync(dir, { withFileTypes: true });
	assert.deepEqual(
		entries.map((entry) => entry.name).sort(),
		expected,
		"Bundled wallpaper keys differ from the reviewed set",
	);
	for (const file of entries) {
		assert(file.isFile(), "Expected a regular file: " + file.name);
		const hash = createHash("sha256")
			.update(readFileSync(path.join(dir, file.name)))
			.digest("hex");
		assert.equal(hash, manifest[file.name], "Unexpected wallpaper content: " + file.name);
	}
	return expected;
}
