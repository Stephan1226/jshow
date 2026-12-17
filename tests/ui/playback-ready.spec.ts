import { expect, test } from "@playwright/test";
import { installDesktopBridge } from "./bridge";

test("a decoded recording is playable only once the preview can present it", async ({ page }) => {
	test.setTimeout(90000);
	await installDesktopBridge(page, "filmstrip.mp4");
	await page.addInitScript(() => {
		// Leave the decoder, metadata and timeline alone. Hold its readiness
		// events so the playback transport is not attached yet.
		const hold = (event: Event) => {
			if (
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
	});
	await page.goto("/?windowType=editor");
	const video = page.locator('.editor-preview-frame video[aria-hidden="true"]');
	const loading = page.getByLabel("Loading preview", { exact: true });
	const play = page.getByRole("button", { name: "Play", exact: true });
	const pause = page.getByRole("button", { name: "Pause", exact: true });
	const back = page.getByRole("button", { name: "Skip Back" });
	const forward = page.getByRole("button", { name: "Skip Forward" });

	await expect(play).toBeVisible({ timeout: 30000 });
	await expect(page.locator('[data-variant="clip"]')).toBeVisible({ timeout: 20000 });
	await expect
		.poll(() => video.evaluate((node: HTMLVideoElement) => node.readyState))
		.toBeGreaterThanOrEqual(2);
	await expect(loading).toBeVisible();
	await expect(play).toBeDisabled();
	await expect(back).toBeDisabled();
	await expect(forward).toBeDisabled();
	await page.keyboard.press("Space");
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
	await expect
		.poll(() => video.evaluate((node: HTMLVideoElement) => node.currentTime))
		.toBeGreaterThan(0.1);
	await pause.click();
	await expect(video).toHaveJSProperty("paused", true);
	await expect(play).toBeEnabled();
});
