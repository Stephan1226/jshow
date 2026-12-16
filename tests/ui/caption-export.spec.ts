import { expect, type Page, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

async function setup(page: Page) {
	await installDesktopBridge(page, "filmstrip.mp4");
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.saveCaptionFile = async (title, payload) => {
			document.documentElement.dataset.savedCaption = JSON.stringify({ title, payload });
			return { success: true, path: "/exports/captions." + payload.format };
		};
	});
	await page.goto("/?windowType=editor");
	await expect(page.locator('[data-variant="clip"]')).toHaveAttribute("data-end-ms", "6000", {
		timeout: 20000,
	});
	await page.getByRole("radio", { name: "Captions", exact: true }).click();
}
async function importCue(page: Page) {
	await page.getByRole("button", { name: "Edit & import captions" }).click();
	const dialog = page.getByRole("dialog", { name: "Edit & import captions" });
	await dialog.locator("input[type=file]").setInputFiles({
		name: "한글.srt",
		mimeType: "application/x-subrip",
		buffer: Buffer.from("1\n00:00:00,250 --> 00:00:02,000\n질문 & 답변"),
	});
	await dialog.getByRole("button", { name: "Apply", exact: true }).click();
	await expect(page.locator('[data-variant="caption"]')).toHaveCount(1);
}
const openExport = (page: Page) =>
	page.getByRole("button", { name: "Export", exact: true }).click();
test("MP4 burn warning stays visible, clean MP4 forces sidecars and GIF warns again", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1000, height: 656 });
	await setup(page);
	await importCue(page);
	await openExport(page);
	const warning = page.locator("[data-caption-burn-warning]");
	await expect(warning).toContainText("Other apps won’t be able to edit or turn them off.");
	await expect(
		page.getByRole("button", { name: "Export Video", exact: true }),
	).toHaveAccessibleDescription(/Other apps won’t be able to edit or turn them off/);
	await expect(warning).toBeInViewport({ ratio: 1 });
	const burn = page.getByRole("switch", { name: "Burn captions into video", exact: true });
	const files = page.getByRole("switch", { name: "Export captions file", exact: true });
	await expect(burn).toBeChecked();
	await burn.press("Space");
	await expect(warning).toHaveCount(0);
	await expect(files).toBeDisabled();
	await expect(files).toBeChecked();
	await expect(page.getByText(/The MP4 will have no embedded captions/)).toBeInViewport({
		ratio: 1,
	});
	await page.getByRole("row", { name: "GIF", exact: true }).click();
	await expect(burn).toHaveCount(0);
	await expect(
		page.getByRole("button", { name: "Export GIF", exact: true }),
	).toHaveAccessibleDescription(/Other apps won’t be able to edit or turn them off/);
	await expect(warning).toBeInViewport({ ratio: 1 });
	await page.getByRole("row", { name: "MP4", exact: true }).click();
	await expect(warning).toHaveCount(0);
	await burn.press("Space");
	await expect(files).toBeEnabled();
	await expect(warning).toBeVisible();
});
test("standalone text saves keep the projected caption times", async ({ page }) => {
	await setup(page);
	await importCue(page);
	await openExport(page);
	for (const format of ["srt", "vtt"]) {
		await page.getByRole("button", { name: format.toUpperCase(), exact: true }).click();
		await expect
			.poll(
				async () =>
					JSON.parse(
						(await page.locator("html").getAttribute("data-saved-caption")) ?? "null",
					)?.payload,
			)
			.toEqual({
				format,
				cues: [{ text: "질문 & 답변", startMs: 250, endMs: 2000 }],
			});
	}
	await expect(page.getByText("Export complete")).toHaveCount(0);
});
test("an empty or hidden track never claims captions will be burned", async ({ page }) => {
	await setup(page);
	for (const hidden of [false, true]) {
		if (hidden) {
			await importCue(page);
			const show = page.getByRole("switch", { name: "Show", exact: true });
			await show.press("Space");
			await expect(show).not.toBeChecked();
		}
		await openExport(page);
		await expect(page.getByRole("button", { name: "Export Video" })).toBeVisible();
		await expect(page.locator("[data-caption-burn-warning]")).toHaveCount(0);
		await expect(page.getByRole("switch", { name: "Burn captions into video" })).toHaveCount(0);
		await page.keyboard.press("Escape");
	}
});
