import { expect, test } from "@playwright/test";

for (const failure of ["once", "timeout", "always", "missing-move"] as const) {
	test(`native atlas handles a failed cursor image (${failure})`, async ({ page }) => {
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
			const {
				PixiCursorOverlay,
			}: typeof import("../../src/components/video-editor/videoPlayback/pixiCursorOverlay") =
				await import(root + "pixiCursorOverlay.ts");
			const exporter = "/src/lib/exporter/";
			const {
				prepareExportCursorAssets,
			}: typeof import("../../src/lib/exporter/exportCursorAssets") = await import(
				exporter + "exportCursorAssets.ts"
			);
			// Fail just the selected image. In the timeout case let the real
			// image deadline expire. The retry must decode the original SVG.
			// Only Windows 11 supplies "move". Even if its initial load fails,
			// an already mounted preview needs a slot for the recovered sprite.
			const style = failure === "missing-move" ? "windows11" : "tahoe";
			const key = failure === "missing-move" ? "move" : "arrow";
			const sent = new URL(cursorSetAssets[style][key]!.url, location.href).href;
			const original = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src")!;
			let attempts = 0;
			Object.defineProperty(HTMLImageElement.prototype, "src", {
				...original,
				set(this: HTMLImageElement, value: string) {
					if (new URL(value, location.href).href === sent) {
						attempts++;
						if (attempts === 1 && failure === "timeout") return;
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
				const missing = registry.hasCursorStyleLoadFailure(style);
				const initial = registry.getStatefulCursorAsset(style, key);
				const hand = registry.loadedCursorSetAssets[style]?.pointer;
				const overlay = new PixiCursorOverlay({ style });
				const update = () =>
					overlay.update(
						[
							{ timeMs: 0, cx: 0.5, cy: 0.5, cursorType: key },
							{ timeMs: 1000, cx: 0.5, cy: 0.5, cursorType: key },
						],
						500,
						{ x: 0, y: 0, width: 1920, height: 1080 },
						true,
						true,
					);
				update();
				const { visuals } = overlay as unknown as {
					visuals: import("../../src/components/video-editor/videoPlayback/cursorOverlayVisuals").CursorOverlayVisuals;
				};
				const sprite = visuals.cursorSprites[key]!;
				const shadow = visuals.cursorShadowSprites[key]!;
				const startedOnFallback = sprite.visible && sprite.texture === initial.texture;
				const atlases = await Promise.all([
					renderer.buildNativeCursorAtlas(style),
					renderer.buildNativeCursorAtlas(style),
				]);
				const after = registry.getStatefulCursorAsset(style, key);
				update();
				const previewMatches = [sprite, shadow].every(
					(layer) =>
						layer.texture === after.texture &&
						Math.abs(layer.anchor.x - after.anchorX) < 0.00001 &&
						Math.abs(layer.anchor.y - after.anchorY) < 0.00001,
				);
				const diagnostics: string[] = [];
				const drawable = await prepareExportCursorAssets({
					cursorStyle: style,
					cursorTelemetry: [{ timeMs: 0, cx: 0.5, cy: 0.5, cursorType: key }],
					onDiagnostic: (event) => diagnostics.push(event),
				});
				overlay.destroy();
				return {
					diagnostics,
					drawable,
					previewMatches,
					startedOnFallback,
					sameResource: after.texture.source.resource === after.image,
					missing,
					attempts,
					recovered: !registry.hasCursorStyleLoadFailure(style),
					changed: initial !== after,
					preserved: !!hand && hand === registry.loadedCursorSetAssets[style]?.pointer,
					valid: atlases.every(
						(atlas) =>
							atlas?.dataUrl.startsWith("data:image/png") &&
							atlas.entries.some(
								(entry) => entry.cursorType === key && entry.width > 0,
							),
					),
				};
			} finally {
				Object.defineProperty(HTMLImageElement.prototype, "src", original);
			}
		}, failure);
		expect(result).toEqual({
			diagnostics: failure === "always" ? ["renderer-layer-substituted"] : [],
			drawable: true,
			previewMatches: true,
			startedOnFallback: true,
			sameResource: true,
			missing: true,
			attempts: 2,
			recovered: failure !== "always",
			changed: failure !== "always",
			preserved: true,
			valid: true,
		});
	});
}
