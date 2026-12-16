import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";

const iconset = ".tmp/jshow.iconset";
for (const dir of [
	iconset,
	"public/app-icons",
	"icons/icons/png",
	"icons/icons/mac",
	"icons/icons/win",
]) {
	mkdirSync(dir, { recursive: true });
}
const icons = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
const output = (size) => `public/app-icons/jshow-${size}.png`;
for (const size of icons) {
	execFileSync("sips", [
		"-z",
		String(size),
		String(size),
		"branding/source-assets/jshow.png",
		"--out",
		output(size),
	]);
	copyFileSync(output(size), `icons/icons/png/${size}x${size}.png`);
}
for (const size of [16, 32, 128, 256, 512]) {
	copyFileSync(output(size), `${iconset}/icon_${size}x${size}.png`);
	copyFileSync(output(size * 2), `${iconset}/icon_${size}x${size}@2x.png`);
}
execFileSync("iconutil", ["-c", "icns", iconset, "-o", "icons/icons/mac/icon.icns"]);
// Windows accepts PNG-compressed data in its ICO directory.
const sizes = icons.filter((size) => size <= 256);
const directory = Buffer.alloc(6 + 16 * sizes.length);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(sizes.length, 4);
let offset = directory.length;
const buffers = sizes.map((size, index) => {
	const data = readFileSync(output(size));
	const start = 6 + index * 16;
	directory[start] = directory[start + 1] = size % 256;
	directory.writeUInt16LE(1, start + 4);
	directory.writeUInt16LE(32, start + 6);
	directory.writeUInt32LE(data.length, start + 8);
	directory.writeUInt32LE(offset, start + 12);
	offset += data.length;
	return data;
});
writeFileSync("icons/icons/win/icon.ico", Buffer.concat([directory, ...buffers]));
