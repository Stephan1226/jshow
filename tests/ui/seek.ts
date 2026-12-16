import type { Locator, Page } from "@playwright/test";

export async function seek(page: Page, clip: Locator, timeMs: number) {
	const end = Number(await clip.getAttribute("data-end-ms"));
	const box = (await clip.locator(".timeline-block").boundingBox())!;
	const cap = (await page.getByTestId("playhead-cap").boundingBox())!;
	await page.mouse.move(cap.x + cap.width / 2, cap.y + cap.height / 2);
	await page.mouse.down();
	await page.mouse.move(box.x + (box.width * timeMs) / end, cap.y + cap.height / 2);
	await page.mouse.up();
}
