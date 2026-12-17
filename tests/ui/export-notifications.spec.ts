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

for (const [width, height] of [
	[320, 200],
	[400, 300],
	[800, 240],
	[800, 600],
	[1440, 900],
]) {
	test(`focused export warnings stay clear of controls at ${width}×${height}`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height });
		await page.goto("/tests/ui/export-progress.html?modern&saving&finish-save&warning&stack");
		const activity = page.getByRole("region", { name: "Export", exact: true });
		await expect(activity.getByRole("progressbar")).toBeVisible({ timeout: 30000 });
		await page.getByRole("button", { name: "Finish saving", exact: true }).click();
		await expect(activity.getByText("Export complete", { exact: true })).toBeVisible();
		const alerts = page.getByRole("alertdialog");
		const area = page.locator('[data-slot="toast-region"]');
		await expect(alerts).toHaveCount(3);
		await expect(area.getByRole("alert")).toHaveCount(3);
		await expect
			.poll(() =>
				alerts.evaluateAll((nodes) =>
					nodes.every((node) => node.getBoundingClientRect().top >= 56),
				),
			)
			.toBe(true);
		await page.keyboard.press("Alt+t");
		await expect(area).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(alerts.first()).toBeFocused();
		await expect(alerts.first()).toHaveCSS("outline-offset", "-3px");
		await expect(alerts.first()).toHaveCSS("outline-style", "solid");
		await expect(area).toHaveAttribute("data-expanded", "true");
		await expect(alerts).toHaveCount(3);
		for (let index = 0; index < 3; index++) {
			const alert = alerts.nth(index);
			await alert.focus();
			await expect(alert).toBeFocused();
			await expect(alert).toBeInViewport();
			await expect
				.poll(() =>
					alert.evaluate((node) => {
						const rect = node.getBoundingClientRect();
						const parent = node.closest('[data-slot="toast-region"]')!;
						const area = parent.getBoundingClientRect();
						const clipped = getComputedStyle(parent).overflowY === "auto";
						const top = clipped ? Math.max(rect.top, area.top) : rect.top;
						const bottom = clipped ? Math.min(rect.bottom, area.bottom) : rect.bottom;
						const card = document
							.querySelector(".editor-export-card")!
							.getBoundingClientRect();
						const underPointer = document.elementFromPoint(
							rect.x + rect.width / 2,
							(top + bottom) / 2,
						);
						return (
							rect.left >= 64 &&
							top >= 56 &&
							bottom > top &&
							(rect.right <= card.left || bottom <= card.top) &&
							node.contains(underPointer)
						);
					}),
				)
				.toBe(true);
		}
		await activity.hover();
		await expect(area).toHaveAttribute("data-expanded", "true");
		await activity.getByRole("button", { name: "Close", exact: true }).click();
		await expect(activity).toHaveCount(0);
		await expect(alerts.first()).toBeVisible();
	});
}

for (const input of ["mouse", "keyboard"]) {
	test(`a compact warning stays clear and can be dismissed by ${input}`, async ({ page }) => {
		await page.setViewportSize({ width: 400, height: 300 });
		await page.goto("/tests/ui/export-progress.html?modern&saving&finish-save&warning");
		const activity = page.getByRole("region", { name: "Export", exact: true });
		await expect(activity.getByRole("progressbar")).toBeVisible({ timeout: 30000 });
		await page.evaluate(() => {
			const observer = new MutationObserver(() => {
				const alert = document.querySelector('[data-slot="toast"]');
				const result = document.querySelector(".editor-export-card");
				if (!alert || !result) return;
				observer.disconnect();
				const bounds = alert.getBoundingClientRect();
				document.documentElement.dataset.clearOnEntry = String(
					bounds.top >= 56 && bounds.bottom <= result.getBoundingClientRect().top,
				);
			});
			observer.observe(document.body, { childList: true, subtree: true });
		});
		await page.getByRole("button", { name: "Finish saving", exact: true }).click();
		await expect(page.locator("html")).toHaveAttribute("data-clear-on-entry", "true");
		const warning = page.getByRole("alertdialog");
		const close = warning.locator('[data-slot="toast-close"]');
		if (input === "mouse") {
			await warning.hover();
			await expect(close).toBeInViewport({ ratio: 1 });
			await close.click();
		} else {
			await page.keyboard.press("Alt+t");
			await page.keyboard.press("Tab");
			await expect(warning).toBeFocused();
			await page.keyboard.press("Tab");
			await expect(close).toBeFocused();
			await expect(close).toBeInViewport({ ratio: 1 });
			await expect(close).toHaveCSS("opacity", "1");
			await expect(close).toHaveCSS("outline-style", "solid");
			await page.keyboard.press("Enter");
		}
		await expect(warning).toHaveCount(0);
		await expect(activity).toBeVisible();
		await activity.hover();
		await activity.getByRole("button", { name: "Close", exact: true }).click();
		await expect(activity).toHaveCount(0);
	});
}
