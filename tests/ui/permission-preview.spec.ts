import { expect } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";
import { productionTest } from "./production";

productionTest("confetti falls over the full window from above", async ({ page }) => {
	await page.setViewportSize({ width: 760, height: 760 });
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.getAppSetting = (key) =>
			key === "jshow.onboarding.permissionsRequested" ? true : null;
	});
	await page.goto("/?windowType=onboarding");
	const rain = page.locator("[data-permissions-confetti]");
	await expect(rain).toBeVisible({ timeout: 30000 });
	await expect(rain.locator("canvas")).toHaveJSProperty("width", 760);
	const bounds = (await rain.boundingBox())!;
	expect(bounds).toEqual({ x: 0, y: 0, width: 760, height: 760 });
	expect(
		await rain.evaluate((element) => {
			const backdrop = document.querySelector(".modal__backdrop")!;
			return (
				Number(getComputedStyle(element).zIndex) > Number(getComputedStyle(backdrop).zIndex)
			);
		}),
	).toBe(true);
	// Let the first pieces enter the frame for visual review of their direction.
	await page.waitForTimeout(500);
	await page.screenshot({ path: productionTest.info().outputPath("confetti-rain.png") });
	await expect(rain).toHaveCount(0, { timeout: 6000 });
});
