// Exercise real packaged background decoding, including the motion loop boundary.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";
import ffmpeg from "ffmpeg-static";

const dir = path.resolve(process.argv[2] || "public/wallpapers");
const width = 160;
const height = 90;
const frameSize = width * height * 3;
const images = new Set();
const names = readdirSync(dir).filter((name) => !name.startsWith("."));
assert.equal(
	names.length,
	32,
	"Expected every bundled wallpaper, including the legacy project keys",
);
assert(names.includes("wispysky.mp4"));
const delta = (a, b) => {
	let total = 0;
	for (let i = 0; i < frameSize; i++) total += Math.abs(a[i] - b[i]);
	return total / frameSize;
};
for (const name of names) {
	const video = name === "wispysky.mp4";
	const bytes = execFileSync(
		ffmpeg,
		[
			"-v",
			"error",
			"-xerror",
			"-i",
			path.join(dir, name),
			"-an",
			"-vf",
			"scale=160:90:flags=area",
			"-pix_fmt",
			"rgb24",
			"-f",
			"rawvideo",
			"pipe:1",
		],
		{ maxBuffer: 12 * 1024 * 1024, timeout: 30000 },
	);
	assert.equal(bytes.length, frameSize * (video ? 192 : 1), name);
	const first = bytes.subarray(0, frameSize);
	assert(new Set(first).size >= 64, "Unexpected blank background: " + name);
	images.add(createHash("sha256").update(first).digest("hex"));
	if (!video) continue;
	const frames = Array.from({ length: 192 }, (_, index) =>
		bytes.subarray(index * frameSize, (index + 1) * frameSize),
	);
	const changes = frames.slice(1).map((frame, index) => delta(frame, frames[index]));
	const boundary = delta(frames.at(-1), first);
	const mid = delta(first, frames[96]);
	assert(mid > 1, "Background is static");
	assert(boundary < Math.max(...changes) * 1.5, "Visible change at loop boundary");
	console.log({ boundary, largestStep: Math.max(...changes), halfCycle: mid });
}
assert.equal(images.size, 32, "Duplicate artwork");
console.log("PASS · 31 distinct still backgrounds and a 192-frame seamless loop");
