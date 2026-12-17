import { expect, test } from "@playwright/test";
import { installDesktopBridge } from "./bridge";
import type {} from "./preview-performance";

type FrameProbe = { frames: number; hidden: unknown[]; blank: unknown[]; retained: boolean };
declare global {
	interface Window {
		flickerProbe: FrameProbe;
	}
}

async function openPreview(page: import("@playwright/test").Page) {
	await installDesktopBridge(page, "filmstrip.mp4");
	const started = Date.now();
	await page.goto("/tests/ui/preview-performance.html");
	await expect
		.poll(() => page.evaluate(() => !!window.performancePreview?.api?.videoSprite?.visible), {
			timeout: 25_000,
		})
		.toBe(true);
	console.info("First composed preview, including navigation (ms)", Date.now() - started);
}

test("resizing a paused zoom keeps the recording visible", async ({ page }) => {
	await openPreview(page);
	await page.evaluate(() => window.performancePreview.api!.seekTimeline(2));
	await expect
		.poll(() =>
			page.evaluate(
				() => window.performancePreview.api!.videoContainer!.parent!.parent!.scale.x,
			),
		)
		.toBeGreaterThan(1);

	const pixelAlpha = () =>
		page.evaluate(() => {
			const app = window.performancePreview.api!.app!;
			const canvas = app.canvas as HTMLCanvasElement;
			const gl = canvas.getContext("webgl2")!;
			const pixel = new Uint8Array(4);
			app.render();
			gl.readPixels(
				canvas.width / 2,
				canvas.height / 2,
				1,
				1,
				gl.RGBA,
				gl.UNSIGNED_BYTE,
				pixel,
			);
			return pixel[3];
		});
	expect(await pixelAlpha()).toBe(255);
	await page.evaluate(() => {
		document.querySelector("main")!.style.width = "220px";
	});
	await expect
		.poll(() => page.evaluate(() => window.performancePreview.api!.app!.screen.width))
		.toBe(220);
	expect(await pixelAlpha()).toBe(255);
});

for (const dpr of [1, 2])
	test.describe(`DPR ${dpr}`, () => {
		test.use({ deviceScaleFactor: dpr });
		test("playback, edits, seeks, resizes and export retain drawn source frames", async ({
			page,
		}, testInfo) => {
			// The 2× case draws four times as many canvas pixels and also
			// composites a privacy mask. Keep all six cycles in the virtual GPU run.
			test.setTimeout(dpr === 2 ? 240_000 : 90_000);
			page.setDefaultTimeout(20_000);
			await openPreview(page);
			// The masked case recreates an equivalent mask object on each parent render.
			if (dpr === 2) {
				await page.getByRole("button", { name: "Toggle redaction", exact: true }).click();
				await expect
					.poll(() =>
						page.evaluate(
							() =>
								!window.performancePreview.api!.video!.seeking &&
								window.performancePreview.api!.videoSprite!.visible,
						),
					)
					.toBe(true);
			}
			await page.evaluate(() => {
				const api = window.performancePreview.api!;
				const app = api.app!;
				const sprite = api.videoSprite!;
				const canvas = app.canvas as HTMLCanvasElement;
				const gl = canvas.getContext("webgl2")!;
				const state: FrameProbe = { frames: 0, hidden: [], blank: [], retained: true };
				window.flickerProbe = state;
				// Inspect the pixels actually submitted by every render, before WebGL clears
				// its transient drawing buffer. Extracting the stage would render a new frame
				// and conceal intermittent blank frames from the preview itself.
				app.renderer.runners.postrender.add({
					postrender: () => {
						state.frames++;
						const p = new Uint8Array(4);
						gl.readPixels(
							Math.floor(canvas.width / 2),
							Math.floor(canvas.height / 2),
							1,
							1,
							gl.RGBA,
							gl.UNSIGNED_BYTE,
							p,
						);
						const sample = {
							frame: state.frames,
							time: api.video!.currentTime,
							seeking: api.video!.seeking,
							pixels: [...p],
						};
						state.retained &&=
							api.app === app && api.videoSprite === sprite && app.canvas === canvas;
						if (!sprite.visible) state.hidden.push(sample);
						if (p[3] === 0) state.blank.push(sample);
					},
				});
			});
			let submittedFrames = 0;
			for (let cycle = 0; cycle < 6; cycle++) {
				const started = Date.now();
				await page.getByRole("button", { name: "Play", exact: true }).click();
				for (const action of [
					"Toggle mute",
					"Parent rerender",
					"Toggle clip mute",
					"Change padding",
					"Toggle annotation",
				])
					await page.getByRole("button", { name: action, exact: true }).click();
				await page.evaluate(async (cycle) => {
					const api = window.performancePreview.api!;
					document.querySelector("main")!.style.width = cycle % 2 ? "800px" : "760px";
					for (let i = 0; i < 8; i++) {
						api.seekTimeline(((cycle + i) % 5) + 0.1);
						for (let f = 0; f < 2; f++) await new Promise(requestAnimationFrame);
					}
				}, cycle);
				await page.getByRole("button", { name: "Pause", exact: true }).click();
				await page.getByRole("button", { name: "Run export cycle", exact: true }).click();
				// A stale "done" from the last cycle must not satisfy this one.
				const output = page.locator("[data-export-status]");
				await expect(output).toHaveAttribute("data-completed-exports", String(cycle + 1), {
					timeout: 15_000,
				});
				await expect(output).toHaveText("done");
				const frames = await page.evaluate(() => window.flickerProbe.frames);
				expect(frames).toBeGreaterThan(submittedFrames);
				console.info("Preview cycle", {
					dpr,
					cycle: cycle + 1,
					elapsedMs: Date.now() - started,
					submittedFrames: frames - submittedFrames,
				});
				submittedFrames = frames;
			}
			const result = await page.evaluate(() => window.flickerProbe);
			await testInfo.attach("submitted-preview-frames", {
				body: JSON.stringify(result, null, 2),
				contentType: "application/json",
			});
			console.log(
				`DPR ${dpr}: ${result.frames} submitted frames; ${result.blank.length} blank, ${result.hidden.length} hidden`,
			);
			expect(result.frames).toBeGreaterThan(50);
			expect(result.retained).toBe(true);
			expect(result.hidden).toEqual([]);
			expect(result.blank).toEqual([]);
			expect(await page.pageErrors()).toEqual([]);
		});
	});

test("a privacy edit suppresses the prior source until a replacement frame is decoded", async ({
	page,
}) => {
	// Hold only Pixi's tiny transparency probe. The recording still decodes
	// normally, so the original preview can be displayed and detached first.
	await page.addInitScript(() => {
		const load = HTMLVideoElement.prototype.load;
		HTMLVideoElement.prototype.load = function () {
			if (!this.src.startsWith("data:video/webm;base64,") || !this.onloadeddata) {
				return load.call(this);
			}
			const ready = this.onloadeddata;
			const failed = this.onerror;
			this.onloadeddata = null;
			this.onerror = null;
			document.documentElement.dataset.alphaProbe = "pending";
			window.addEventListener(
				"release-alpha-probe",
				() => {
					HTMLVideoElement.prototype.load = load;
					this.onloadeddata = (event) => {
						ready.call(this, event);
						document.documentElement.dataset.alphaProbe = "ready";
					};
					this.onerror = (event) => {
						failed?.call(this, event);
						document.documentElement.dataset.alphaProbe = "unsupported";
					};
					load.call(this);
				},
				{ once: true },
			);
		};
	});
	await openPreview(page);
	await expect(page.locator("html")).toHaveAttribute("data-alpha-probe", "pending");
	await page.evaluate(() =>
		Object.defineProperty(window.performancePreview.api!.video!, "seeking", {
			configurable: true,
			get: () => true,
		}),
	);
	await page.getByRole("button", { name: "Toggle redaction", exact: true }).click();
	expect(await page.evaluate(() => window.performancePreview.api!.videoSprite!.visible)).toBe(
		false,
	);
	await page.evaluate(() => {
		const video = window.performancePreview.api!.video!;
		Reflect.deleteProperty(video, "seeking");
		video.dispatchEvent(new Event("seeked"));
	});
	await expect
		.poll(() => page.evaluate(() => window.performancePreview.api!.videoSprite!.visible))
		.toBe(true);
	const pixels = await page.evaluate(() => {
		const api = window.performancePreview.api!;
		const canvas = api.app!.canvas as HTMLCanvasElement;
		const gl = canvas.getContext("webgl2")!;
		const result = new Uint8Array(4);
		api.app!.render();
		gl.readPixels(canvas.width / 2, canvas.height / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, result);
		return [...result];
	});
	expect(pixels).toEqual([0, 0, 0, 255]);
	// Reopening keeps the same semantic mask key, but must create and compose
	// a new source/renderer rather than displaying an old or unmasked texture.
	for (let cycle = 0; cycle < 3; cycle++) {
		await page.evaluate(() =>
			Object.assign(window, { previousPreview: window.performancePreview.api!.app }),
		);
		await page.getByRole("button", { name: "Remount preview", exact: true }).click();
		await expect
			.poll(() =>
				page.evaluate(() => {
					const api = window.performancePreview.api;
					return Boolean(
						api?.app &&
							api.app !==
								(window as unknown as { previousPreview: unknown })
									.previousPreview &&
							api.videoSprite?.visible &&
							!api.video?.seeking &&
							api.composedFrame,
					);
				}),
			)
			.toBe(true);
		if (cycle === 0) {
			await page.evaluate(() => window.dispatchEvent(new Event("release-alpha-probe")));
			await expect(page.locator("html")).toHaveAttribute(
				"data-alpha-probe",
				/^(ready|unsupported)$/,
			);
		}
		const reopened = await page.evaluate(() => {
			const api = window.performancePreview.api!;
			const canvas = api.app!.canvas as HTMLCanvasElement;
			const gl = canvas.getContext("webgl2")!;
			const result = new Uint8Array(4);
			api.app!.render();
			gl.readPixels(
				canvas.width / 2,
				canvas.height / 2,
				1,
				1,
				gl.RGBA,
				gl.UNSIGNED_BYTE,
				result,
			);
			return [...result];
		});
		expect(reopened).toEqual([0, 0, 0, 255]);
		expect(await page.pageErrors()).toEqual([]);
	}
});
