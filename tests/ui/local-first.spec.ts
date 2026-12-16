import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

test("opens local footage and export settings without a session or network", async ({ page }) => {
	const outside: string[] = [];
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	await page.route(/^https?:\/\/(?!127\.0\.0\.1:)/, (route) => {
		outside.push(route.request().url());
		return route.abort();
	});
	await installDesktopBridge(page);
	await page.goto("/?windowType=editor");
	await expect(page.getByRole("navigation", { name: "Editor tools" })).toBeVisible({
		timeout: 20000,
	});
	await expect
		.poll(() =>
			page
				.locator("video")
				.evaluateAll((nodes) => nodes.some((v) => (v as HTMLVideoElement).readyState >= 2)),
		)
		.toBe(true);
	await page.getByRole("button", { name: "Export", exact: true }).click();
	await expect(page.getByRole("grid", { name: "Format" })).toBeVisible();
	await expect(page.getByText(/Sign in|Create share link|Upgrade|Cloud storage/i)).toHaveCount(0);
	await page.screenshot({ path: "test-results/jshow-local-editor.png", animations: "disabled" });
	expect(outside).toEqual([]);
	expect(errors).toEqual([]);
});

test("first launch goes directly to recording permissions", async ({ page }) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.getScreenRecordingPermissionStatus = async () => ({
			success: true,
			status: "denied",
		});
		window.electronAPI.resolveStartupOnboarding = async (action) => {
			document.documentElement.dataset.onboardingAction = action;
			return true;
		};
	});
	await page.goto("/?windowType=onboarding&startup=1");
	await expect(page.locator("[data-recording-permissions]")).toBeVisible({ timeout: 15000 });
	await expect(page.locator("html")).toHaveAttribute("data-onboarding-action", "show");
	await expect(page.getByText(/Sign in|Create an account|Continue with Google/i)).toHaveCount(0);
	await page.screenshot({ path: "test-results/jshow-permissions.png", animations: "disabled" });
});

test("existing permission grants continue to the HUD without showing a sign-in window", async ({
	page,
}) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.resolveStartupOnboarding = async (action) => {
			document.documentElement.dataset.onboardingAction = action;
			return true;
		};
	});
	await page.goto("/?windowType=onboarding&startup=1");
	await expect(page.locator("html")).toHaveAttribute("data-onboarding-action", "continue");
	await expect(page.getByRole("dialog")).toHaveCount(0);
});
