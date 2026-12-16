import { expect } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";
import { productionTest as test } from "./production";

test("returning to the permission window does not require an account", async ({ page }) => {
	await installDesktopBridge(page);
	await page.goto("/?windowType=onboarding");
	const permissions = page.getByRole("dialog", { name: "Permissions", exact: true });
	await expect(permissions).toBeVisible({ timeout: 15000 });
	await expect(page.getByPlaceholder("you@example.com")).toHaveCount(0);
	await permissions.getByRole("button", { name: "Start recording", exact: true }).click();
	await expect(page.locator("html")).toHaveAttribute("data-onboarding-closed", "true");
});

test("startup clears a pending permission request when both macOS grants already exist", async ({
	page,
}) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		const key = "jshow.onboarding.permissionsRequested";
		const { getAppSetting, setAppSetting } = window.electronAPI;
		window.electronAPI.getAppSetting = (name) =>
			name === key ? localStorage.getItem(key) !== "false" : getAppSetting(name);
		window.electronAPI.setAppSetting = (name, value) => {
			if (name === key) localStorage.setItem(key, String(value));
			return setAppSetting(name, value);
		};
		window.electronAPI.resolveStartupOnboarding = async (action) => {
			document.documentElement.dataset.startupAction = action;
			return true;
		};
	});
	await page.goto("/?windowType=onboarding&startup=1");
	await expect
		.poll(() =>
			page.evaluate(() => localStorage.getItem("jshow.onboarding.permissionsRequested")),
		)
		.toBe("false");
	await expect(page.locator("html")).toHaveAttribute("data-startup-action", "continue");
	await expect(page.getByRole("dialog", { name: "Permissions", exact: true })).toHaveCount(0);
});

test("a recording permission request opens recovery and can be closed and reopened", async ({
	page,
}) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.closeOnboardingWindow = async () => {
			window.location.assign("/?windowType=hud-overlay");
			return true;
		};
	});
	const permissions = page.getByRole("dialog", { name: "Permissions", exact: true });
	for (const width of [760, 390]) {
		await page.setViewportSize({ width, height: 650 });
		await page.goto("/?windowType=onboarding&permissionsOnly=1");
		await expect(permissions).toBeVisible({ timeout: 15000 });
		await expect(permissions.getByRole("navigation")).toHaveCount(0);
		await expect(permissions.getByRole("button", { name: "Back to account" })).toHaveCount(0);
		await expect(permissions.locator(".onboarding-carousel-footer")).toHaveCSS(
			"padding-bottom",
			"40px",
		);
		await expect(
			permissions.getByRole("button", { name: "Start recording", exact: true }),
		).toBeInViewport({ ratio: 1 });
		await permissions.getByRole("button", { name: "Close", exact: true }).click();
		await expect(page).toHaveURL(/windowType=hud-overlay$/);
		await expect(permissions).not.toBeVisible();
		await expect(page.getByRole("dialog", { name: "Welcome to jshow" })).not.toBeVisible();
	}
});

test("permission recovery enables recording only after both grants", async ({ page }) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		let screenAllowed = false;
		let accessibilityAllowed = false;
		window.electronAPI.getScreenRecordingPermissionStatus = async () => ({
			success: true,
			status: screenAllowed ? "granted" : "denied",
		});
		window.electronAPI.openScreenRecordingPreferences = async () => {
			screenAllowed = true;
			return { success: true };
		};
		window.electronAPI.getAccessibilityPermissionStatus = async () => ({
			success: true,
			trusted: accessibilityAllowed,
		});
		window.electronAPI.openAccessibilityPreferences = async () => {
			accessibilityAllowed = true;
			return { success: true };
		};
	});
	await page.setViewportSize({ width: 760, height: 760 });
	await page.goto("/?windowType=onboarding");
	const permissions = page.getByRole("dialog", { name: "Permissions", exact: true });
	await expect(permissions).toBeVisible({ timeout: 15000 });
	await expect(permissions.getByRole("heading", { name: "Allow jshow to record" })).toBeVisible();
	await expect(permissions.getByRole("navigation")).toHaveCount(0);
	await expect(permissions.getByRole("button", { name: "Back to account" })).toHaveCount(0);
	await expect(permissions.getByPlaceholder("you@example.com")).toHaveCount(0);
	await expect(permissions.getByRole("button", { name: "Mute welcome music" })).toHaveCount(0);
	const start = permissions.getByRole("button", { name: "Start recording", exact: true });
	await expect(start).toBeDisabled();
	expect((await start.boundingBox())!.height).toBe(44);
	expect(
		(await permissions
			.getByRole("button", { name: "Allow Screen Recording", exact: true })
			.boundingBox())!.height,
	).toBe(44);
	await permissions.getByRole("button", { name: "Allow Screen Recording", exact: true }).click();
	await expect(
		permissions.getByRole("status", { name: "Screen Recording: Allowed" }),
	).toBeVisible();
	await expect(start).toBeDisabled();
	await permissions.getByRole("button", { name: "Allow Accessibility", exact: true }).click();
	await expect(start).toBeEnabled();
	await permissions.screenshot({ path: test.info().outputPath("permission-recovery.png") });
	await start.click();
	await expect(page.locator("html")).toHaveAttribute("data-onboarding-closed", "true");
});
