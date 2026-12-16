import { copyFile, cp, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { renderWallpapers } from "../scripts/build-wallpapers.mjs";
import { verifyWallpaperSet } from "../scripts/wallpaper-assets.mjs";
import { BUILT_IN_WALLPAPERS } from "../src/lib/wallpapers";

it("ships every menu choice together with the eight unlisted project keys", () => {
	const names = verifyWallpaperSet(
		fileURLToPath(new URL("../public/wallpapers/", import.meta.url)),
	);
	const menu = BUILT_IN_WALLPAPERS.map((item) => path.basename(item.relativePath));
	expect(new Set(menu).size).toBe(24);
	expect(names.filter((name) => !menu.includes(name))).toHaveLength(8);
});
it("rejects both renamed legacy keys and a valid but substituted image", async () => {
	const temp = await mkdtemp(path.join(os.tmpdir(), "jshow wallpaper "));
	try {
		await cp(new URL("../public/wallpapers/", import.meta.url), temp, { recursive: true });
		const original = path.join(temp, "wallpaper2.jpg");
		const replacement = path.join(temp, "renamed.jpg");
		await rename(original, replacement);
		expect(() => verifyWallpaperSet(temp)).toThrow(/wallpaper keys/);
		await rename(replacement, original);
		await copyFile(path.join(temp, "tahoe-light.jpg"), original);
		expect(() => verifyWallpaperSet(temp)).toThrow(/wallpaper content: wallpaper2.jpg/);
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
});

it.each(["canvas", "encoder"])("keeps the previous set on %s failure", async (failure) => {
	const temp = await mkdtemp(path.join(os.tmpdir(), "jshow failed wallpaper "));
	try {
		const first = path.join(temp, "golden-gate-day-no-vignette.png");
		const video = path.join(temp, "wispysky.mp4");
		await writeFile(first, "previous still");
		await writeFile(video, "previous movie");
		const page = {
			async evaluate(_draw, params) {
				if (failure === "canvas" && params.video) throw new Error("canvas closed");
				return "YWFh";
			},
		};
		await expect(
			renderWallpapers(page, temp, path.join(temp, "missing-encoder")),
		).rejects.toThrow(failure === "canvas" ? /canvas closed/ : /ENOENT/);
		expect((await readdir(temp)).sort()).toEqual([path.basename(first), path.basename(video)]);
		expect(await readFile(first, "utf8")).toBe("previous still");
		expect(await readFile(video, "utf8")).toBe("previous movie");
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
});
