import { expect } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";
import { productionTest as test } from "./production";

test("returning to the permission window does not require an account", async ({ page }) => {
	await installDesktopBridge(page);
	await page.goto("/?windowType=onboarding");
	const permissions = page.getByRole("dialog", { name: "Permissions", exact: true });
	await expect(permissions).toBeVisible({ timeout: 15000 });
	await expect(page.getByPlaceholder("you@example.com")).toHaveCount(0);
	await permissions.getByRole("button", { name: "Continue", exact: true }).click();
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
		const footer = permissions.getByRole("button", { name: "Continue", exact: true });
		const action = (await footer.boundingBox())!;
		expect(650 - action.y - action.height).toBeLessThanOrEqual(16);
		await expect(
			permissions.getByRole("button", { name: "Continue", exact: true }),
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
	const start = permissions.getByRole("button", { name: "Continue", exact: true });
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

test("Korean permission text distinguishes screen previews from starting a recording", async ({
	page,
}) => {
	await installDesktopBridge(page);
	await page.addInitScript(() => localStorage.setItem("jshow.locale", "ko"));
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.getPlatform = async () => "linux";
	});
	await page.goto("/?windowType=onboarding");
	const permissions = page.getByRole("dialog", { name: "권한", exact: true });
	await expect(permissions).toContainText(
		"화면이나 창을 고를 때 미리보기가 표시될 수 있습니다.",
		{
			timeout: 15000,
		},
	);
	await expect(permissions).not.toContainText(/로그인|계정|signedIn/);
	const finish = permissions.getByRole("button", { name: "계속", exact: true });
	await expect(finish).toBeEnabled();
	await finish.click();
	await expect(page.locator("html")).toHaveAttribute("data-onboarding-closed", "true");
});

test("the compact macOS permission window keeps the Korean button visible and waits for both grants", async ({
	page,
}) => {
	await installDesktopBridge(page);
	await page.setViewportSize({ width: 390, height: 568 });
	await page.addInitScript(() => localStorage.setItem("jshow.locale", "ko"));
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.resolveStartupOnboarding = async (action) => {
			document.documentElement.dataset.permissionAction = action;
			return true;
		};
		window.electronAPI.getScreenRecordingPermissionStatus = async () => ({
			success: true,
			status: "granted",
		});
		window.electronAPI.getAccessibilityPermissionStatus = async () => ({
			success: true,
			trusted: false,
		});
	});
	await page.goto("/?windowType=onboarding&startup=1");
	const permissions = page.getByRole("dialog", { name: "권한", exact: true });
	await expect(permissions.getByText("화면 기록", { exact: true })).toBeVisible({
		timeout: 15000,
	});
	await expect(permissions.getByText("손쉬운 사용", { exact: true })).toBeVisible();
	const start = permissions.getByRole("button", { name: "계속", exact: true });
	await expect(page.locator("html")).toHaveAttribute("data-permission-action", "show");
	await expect(start).toBeDisabled();
	await expect(start).toBeInViewport({ ratio: 1 });
	await expect(permissions).not.toContainText(/로그인|계정|signedIn/);
	await page.evaluate(() => {
		window.electronAPI.getAccessibilityPermissionStatus = async () => ({
			success: true,
			trusted: true,
		});
		window.dispatchEvent(new Event("focus"));
	});
	await expect(start).toBeEnabled();
	await expect(start).toBeInViewport({ ratio: 1 });
	await start.click();
	await expect(page.locator("html")).toHaveAttribute("data-permission-action", "continue");
});
