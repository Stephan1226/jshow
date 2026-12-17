import { expect, test } from "@playwright/test";

for (const failure of ["once", "always"] as const) {
	test(`native atlas handles a Tahoe cursor that fails to load ${failure}`, async ({ page }) => {
		test.setTimeout(90000);
		await page.route("**/cursor-recovery.html", (route) =>
			route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
		);
		await page.goto("/cursor-recovery.html");
		const result = await page.evaluate(async (failure) => {
			const root = "/src/components/video-editor/videoPlayback/";
			const registry: typeof import("../../src/components/video-editor/videoPlayback/cursorAssetRegistry") =
				await import(root + "cursorAssetRegistry.ts");
			const renderer: typeof import("../../src/components/video-editor/videoPlayback/nativeCursorAtlas") =
				await import(root + "nativeCursorAtlas.ts");
			const {
				cursorSetAssets,
			}: typeof import("../../src/components/video-editor/videoPlayback/uploadedCursorAssets") =
				await import(root + "uploadedCursorAssets.ts");
			// Reject only the exact first request (or both requests) for this
			// bundled arrow. The retry must rasterize the actual SVG.
			const sent = new URL(cursorSetAssets.tahoe.arrow.url, location.href).href;
			const original = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src")!;
			let attempts = 0;
			Object.defineProperty(HTMLImageElement.prototype, "src", {
				...original,
				set(this: HTMLImageElement, value: string) {
					if (new URL(value, location.href).href === sent) {
						attempts++;
						if (failure === "always" || attempts === 1) {
							queueMicrotask(() => this.dispatchEvent(new Event("error")));
							return;
						}
					}
					original.set!.call(this, value);
				},
			});
			try {
				await registry.preloadCursorAssets();
				const missing = registry.hasCursorStyleLoadFailure("tahoe");
				const initial = registry.getCursorAsset("arrow");
				const hand = registry.loadedCursorSetAssets.tahoe?.pointer;
				const atlases = await Promise.all([
					renderer.buildNativeCursorAtlas("tahoe"),
					renderer.buildNativeCursorAtlas("tahoe"),
				]);
				const after = registry.getCursorAsset("arrow");
				return {
					missing,
					attempts,
					recovered: !registry.hasCursorStyleLoadFailure("tahoe"),
					changed: initial !== after,
					preserved: !!hand && hand === registry.loadedCursorSetAssets.tahoe?.pointer,
					valid: atlases.every(
						(atlas) =>
							atlas?.dataUrl.startsWith("data:image/png") &&
							atlas.entries.some(
								(entry) => entry.cursorType === "arrow" && entry.width > 0,
							),
					),
				};
			} finally {
				Object.defineProperty(HTMLImageElement.prototype, "src", original);
			}
		}, failure);
		expect(result).toEqual({
			missing: true,
			attempts: 2,
			recovered: failure === "once",
			changed: failure === "once",
			preserved: true,
			valid: true,
		});
	});
}
