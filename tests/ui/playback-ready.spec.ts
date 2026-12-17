import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

for (const scenario of ["initial", "different source", "same source"] as const) {
	test(`a decoded recording is playable only once the preview can present it (${scenario})`, async ({
		page,
	}) => {
		test.setTimeout(90000);
		await installDesktopBridge(page, "filmstrip.mp4");
		await installDesktopBridgeOverrides(
			page,
			(scenario) => {
				// Source audio is created lazily on the first Play gesture. Observe
				// that gesture even if an absent transport would silently drop it.
				window.AudioContext = class extends AudioContext {
					constructor(options?: AudioContextOptions) {
						super(options);
						if (options?.latencyHint === "interactive") {
							document.documentElement.dataset.previewAudio = "created";
						}
					}
				};
				let holding = scenario === "initial";
				if (!holding) {
					const project = (path: string, video: string) => ({
						success: true,
						path,
						project: {
							version: 2,
							videoPath: `${location.origin}/tests/ui/fixtures/${video}`,
							editor: {
								clipRegions: [
									{
										id: "saved",
										startMs: 0,
										endMs: 6000,
										sourceStartMs: 0,
										speed: 1,
									},
								],
							},
						},
					});
					window.electronAPI.getCurrentRecordingSession = async () => ({
						success: true,
					});
					window.electronAPI.loadCurrentProjectFile = async () =>
						project(
							"/projects/First.jshow",
							scenario === "same source" ? "filmstrip.mp4" : "preview.mp4",
						);
					window.electronAPI.openProjectFileAtPath = async (path) =>
						project(path, "filmstrip.mp4");
					let next: string | null = null;
					window.electronAPI.takeProjectDocument = async () => {
						const file = next;
						next = null;
						return file;
					};
					window.electronAPI.onProjectDocumentReady = (callback) => {
						const open = () => {
							holding = true;
							next = "/projects/Second.jshow";
							callback();
						};
						window.addEventListener("open-second", open);
						return () => window.removeEventListener("open-second", open);
					};
				}
				// Leave the decoder, metadata and timeline alone. Hold its readiness
				// events so the playback transport is not attached yet.
				const hold = (event: Event) => {
					if (
						holding &&
						event.target instanceof HTMLVideoElement &&
						event.target.matches('.editor-preview-frame video[aria-hidden="true"]')
					)
						event.stopImmediatePropagation();
				};
				const events = ["loadeddata", "canplay", "seeked"];
				for (const name of events) window.addEventListener(name, hold, true);
				window.addEventListener(
					"release-preview",
					() => {
						for (const name of events) window.removeEventListener(name, hold, true);
					},
					{ once: true },
				);
			},
			scenario,
		);
		await page.goto("/?windowType=editor");
		const video = page.locator('.editor-preview-frame video[aria-hidden="true"]');
		const loading = page.getByLabel("Loading preview", { exact: true });
		const play = page.getByRole("button", { name: "Play", exact: true });
		const pause = page.getByRole("button", { name: "Pause", exact: true });
		const back = page.getByRole("button", { name: "Skip Back" });
		const forward = page.getByRole("button", { name: "Skip Forward" });

		await expect(play).toBeVisible({ timeout: 30000 });
		if (scenario !== "initial") {
			await expect(play).toBeEnabled({ timeout: 20000 });
			await expect(page.locator(".editor-header-title")).toContainText("First");
			const first = await video.elementHandle();
			if (!first) throw new Error("Missing previous recording");
			await page.evaluate(() => window.dispatchEvent(new Event("open-second")));
			await expect(page.locator(".editor-header-title")).toContainText("Second", {
				timeout: 15000,
			});
			await expect.poll(() => first.evaluate((node) => node.isConnected)).toBe(false);
			await first.dispose();
		}
		await expect(page.locator('[data-variant="clip"]')).toBeVisible({ timeout: 20000 });
		await expect
			.poll(() => video.evaluate((node: HTMLVideoElement) => node.readyState))
			.toBeGreaterThanOrEqual(2);
		await expect(loading).toBeVisible();
		await expect(play).toBeDisabled();
		await expect(back).toBeDisabled();
		await expect(forward).toBeDisabled();
		await page.getByTestId("timeline-scroll").focus();
		await page.keyboard.press("Space");
		expect(await page.locator("html").getAttribute("data-preview-audio")).toBeNull();
		await expect(video).toHaveJSProperty("paused", true);

		await video.evaluate((node) => {
			window.dispatchEvent(new Event("release-preview"));
			node.dispatchEvent(new Event("loadeddata"));
			node.dispatchEvent(new Event("canplay"));
		});
		await expect(loading).toHaveCount(0, { timeout: 20000 });
		await expect(play).toBeEnabled();
		await expect(back).toBeEnabled();
		await expect(forward).toBeEnabled();
		await expect(video).toHaveJSProperty("paused", true);
		await play.click();
		await expect(pause).toBeEnabled();
		await expect(page.locator("html")).toHaveAttribute("data-preview-audio", "created");
		await expect
			.poll(() => video.evaluate((node: HTMLVideoElement) => node.currentTime))
			.toBeGreaterThan(0.1);
		await pause.click();
		await expect(video).toHaveJSProperty("paused", true);
		await expect(play).toBeEnabled();
	});
}

test("replacing a decoded preview before Pixi finishes loading leaves the replacement usable", async ({
	page,
}) => {
	const failures: string[] = [];
	page.on("pageerror", (error) => failures.push(error.stack ?? error.message));
	await page.route("**/preview-detach.html", (route) =>
		route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
	);
	await page.goto("/preview-detach.html");
	const result = await page.evaluate(async () => {
		const root = "/src/components/video-editor/videoPlayback/";
		const {
			PreviewVideoSource,
		}: typeof import("../../src/components/video-editor/videoPlayback/previewVideoSource") =
			await import(root + "previewVideoSource.ts");
		const decode = (name: string) =>
			new Promise<HTMLVideoElement>((resolve, reject) => {
				const video = document.createElement("video");
				video.muted = true;
				video.preload = "auto";
				video.onloadeddata = () => resolve(video);
				video.onerror = () => reject(new Error("Failed to decode " + name));
				video.src = "/tests/ui/fixtures/" + name;
			});
		const [first, second] = await Promise.all([decode("filmstrip.mp4"), decode("preview.mp4")]);
		const owner = new PreviewVideoSource();
		owner.setVideo(first);
		const old = owner.getSource();
		// Both media elements are already decoded. Swap in this same task, before
		// Pixi can finish its asynchronous alpha-mode detection for the first one.
		owner.setVideo(second);
		const current = owner.getSource();
		// Wait for Pixi's shared alpha probe, then allow pending rejection events.
		await current.load();
		await new Promise((resolve) => setTimeout(resolve, 0));
		current.update();
		await second.play();
		const result = {
			detached: old.destroyed,
			current: current.resource === second && !current.destroyed,
			dimensions:
				current.pixelWidth === second.videoWidth &&
				current.pixelHeight === second.videoHeight,
			playing: !second.paused,
		};
		owner.setVideo(null);
		return result;
	});
	expect(failures).toEqual([]);
	expect(result).toEqual({ detached: true, current: true, dimensions: true, playing: true });
});
