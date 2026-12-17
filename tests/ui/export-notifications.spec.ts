import { expect, test } from "@playwright/test";

for (const width of [800, 1440]) {
	test(`a caption warning leaves the export result and its controls available at ${width}px`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: width === 800 ? 600 : 900 });
		await page.goto("/tests/ui/export-progress.html?modern&saving&finish-save&warning");
		const activity = page.getByRole("region", { name: "Export", exact: true });
		await expect(activity.getByRole("progressbar")).toBeVisible({ timeout: 30000 });
		await page.getByRole("button", { name: "Finish saving", exact: true }).click();
		await expect(activity.getByText("Export complete", { exact: true })).toBeVisible();
		const warning = page
			.getByRole("alertdialog")
			.filter({ hasText: "Video saved, but some caption files could not be saved." });
		await expect(warning).toBeInViewport({ ratio: 1 });
		const resultBox = await activity.boundingBox();
		const warningBox = await warning.boundingBox();
		if (!resultBox || !warningBox) throw new Error("Missing export result or warning");
		const overlapX =
			Math.min(resultBox.x + resultBox.width, warningBox.x + warningBox.width) -
			Math.max(resultBox.x, warningBox.x);
		const overlapY =
			Math.min(resultBox.y + resultBox.height, warningBox.y + warningBox.height) -
			Math.max(resultBox.y, warningBox.y);
		expect(Math.max(0, overlapX) * Math.max(0, overlapY), "overlap in pixels").toBe(0);
		await activity.hover();
		await activity.getByRole("button", { name: "Close", exact: true }).click();
		await expect(activity).toHaveCount(0);
		await expect(warning).toBeInViewport({ ratio: 1 });
	});
}
