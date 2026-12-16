import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

for (const height of [720, 600, 480, 360]) {
	test(`settings sidebar needs no scrolling at ${height}px tall`, async ({ page }) => {
		await page.setViewportSize({ width: 1000, height: 720 });
		await installDesktopBridge(page);
		await page.goto("/?windowType=editor");
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		const settings = page.getByRole("dialog", { name: "Settings", exact: true });
		await expect(settings).not.toHaveAttribute("data-entering");
		await page.setViewportSize({ width: 1000, height });
		const navigation = settings.locator(".dashboard-settings-navigation");
		const shortcuts = navigation.getByRole("tab", { name: "Shortcuts", exact: true });
		await test.info().attach("sidebar-layout", {
			contentType: "application/json",
			body: JSON.stringify(
				await navigation.evaluate((element) => {
					const nodes = [
						element.closest(".app-settings-dialog")!,
						element,
						...element.querySelectorAll(
							".dashboard-settings-tab-list, .tabs__tab, .dashboard-settings-sidebar-footer",
						),
					];
					return nodes.map((node) => {
						const rect = node.getBoundingClientRect();
						const style = getComputedStyle(node);
						return {
							className: node.className,
							text: node.textContent,
							rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
							clientHeight: node.clientHeight,
							scrollHeight: node.scrollHeight,
							height: style.height,
							padding: style.padding,
							overflow: style.overflow,
							minHeight: style.minHeight,
							gap: style.gap,
						};
					});
				}),
			),
		});
		await expect(shortcuts).toBeInViewport({ ratio: 1 });
		for (const tab of await navigation.getByRole("tab").all()) {
			await expect(tab).toBeInViewport({ ratio: 1 });
		}
		// Wait for the resized dialog to settle before comparing wheel positions.
		await navigation.hover();
		const positions = await navigation
			.getByRole("tab")
			.evaluateAll((tabs) => tabs.map((tab) => tab.getBoundingClientRect().y));
		await page.mouse.wheel(0, 1000);
		await expect
			.poll(() =>
				navigation
					.getByRole("tab")
					.evaluateAll((tabs) => tabs.map((tab) => tab.getBoundingClientRect().y)),
			)
			.toEqual(positions);
		await expect(navigation.locator(".tabs__list-container__scroll-next:visible")).toHaveCount(
			0,
		);
		await expect(navigation.locator(".tabs__list-container__scroll-prev:visible")).toHaveCount(
			0,
		);
		const panel = settings.getByRole("tabpanel");
		await panel.hover();
		await page.mouse.wheel(0, 10000);
		await expect.poll(() => panel.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
		await expect
			.poll(() =>
				navigation
					.getByRole("tab")
					.evaluateAll((tabs) => tabs.map((tab) => tab.getBoundingClientRect().y)),
			)
			.toEqual(positions);
		await expect(shortcuts).toBeInViewport({ ratio: 1 });
		await settings.screenshot({ path: test.info().outputPath("fixed-sidebar.png") });
	});
}

test("storage locations stay in their info tooltips", async ({ page }) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.getRecordingsDirectory = async () => ({
			success: true,
			path: "/Users/creator/Documents/jshow/Recordings",
		});
		window.electronAPI.getProjectsDirectory = async () => ({
			success: true,
			path: "/Users/creator/Documents/jshow/Projects",
		});
	});
	await page.goto("/?windowType=editor");
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	const settings = page.getByRole("dialog", { name: "Settings", exact: true });
	const storage = settings.locator(".settings-group").filter({
		has: page.getByText("Recordings folder", { exact: true }),
	});
	for (const [label, path] of [
		["Recordings folder", "/Users/creator/Documents/jshow/Recordings"],
		["Projects folder", "/Users/creator/Documents/jshow/Projects"],
	]) {
		const row = storage.locator(".settings-item").filter({
			has: page.getByText(label, { exact: true }),
		});
		await expect(row.locator(".settings-folder-path")).toHaveText(path);
	}
	await storage.screenshot({ path: test.info().outputPath("storage-card.png") });
});

for (const height of [600, 760]) {
	test(`Home settings only scrolls the right pane and contains wheel input at ${height}px`, async ({
		page,
	}) => {
		test.setTimeout(60000);
		await page.emulateMedia({ reducedMotion: "reduce" });
		await page.setViewportSize({ width: 1280, height });
		await installDesktopBridge(page);
		await page.goto("/?windowType=editor");
		await page.getByRole("button", { name: "Home", exact: true }).click();
		const home = page.getByRole("dialog", { name: "Projects dashboard", exact: true });
		await home.getByRole("button", { name: "Settings", exact: true }).click();
		const settings = home.locator(".dashboard-settings");
		const navigation = settings.locator(".dashboard-settings-navigation");
		const panel = settings.getByRole("tabpanel");
		const general = navigation.getByRole("tab", { name: "General", exact: true });
		const shortcuts = navigation.getByRole("tab", { name: "Shortcuts", exact: true });
		await expect(general).toBeInViewport({ ratio: 1 });
		await expect(shortcuts).toBeInViewport({ ratio: 1 });
		const fixedBounds = async () => ({
			settings: await settings.boundingBox(),
			navigation: await navigation.boundingBox(),
			general: await general.boundingBox(),
			shortcuts: await shortcuts.boundingBox(),
			panel: await panel.boundingBox(),
			ancestors: await panel.evaluate((element) => {
				const offsets = [];
				for (let node = element.parentElement; node; node = node.parentElement)
					offsets.push({
						tag: node.tagName,
						className: node.className,
						top: node.scrollTop,
						left: node.scrollLeft,
					});
				return { offsets, windowX: window.scrollX, windowY: window.scrollY };
			}),
		});
		// Wait for native wheel handling and its compositor frames before checking
		// positions, including wheel input past the panel's top and bottom edges.
		const settleWheel = () =>
			page.evaluate(
				() =>
					new Promise<void>((resolve) => {
						let frame = 0;
						const tick = () => {
							if (++frame === 6) resolve();
							else requestAnimationFrame(tick);
						};
						requestAnimationFrame(tick);
					}),
			);
		const before = await fixedBounds();
		await panel.hover();
		await page.mouse.wheel(0, 10000);
		await settleWheel();
		await test.info().attach("home-settings-wheel", {
			contentType: "application/json",
			body: JSON.stringify({
				before,
				after: await fixedBounds(),
				panelScroll: await panel.evaluate((element) => ({
					top: element.scrollTop,
					height: element.clientHeight,
					content: element.scrollHeight,
				})),
			}),
		});
		await expect.poll(() => panel.evaluate((element) => element.scrollTop)).toBeGreaterThan(50);
		await expect(
			settings.getByText("Check for updates on launch", { exact: true }),
		).toBeInViewport();
		expect(await fixedBounds()).toEqual(before);
		for (const target of [panel, navigation]) {
			await target.hover();
			await page.mouse.wheel(0, 1500);
			await settleWheel();
			expect(await fixedBounds()).toEqual(before);
		}
		await panel.hover();
		await page.mouse.wheel(0, -10000);
		await expect.poll(() => panel.evaluate((element) => element.scrollTop)).toBe(0);
		await page.mouse.wheel(0, -1500);
		await settleWheel();
		expect(await fixedBounds()).toEqual(before);
		await expect(general).toBeInViewport({ ratio: 1 });
		await expect(shortcuts).toBeInViewport({ ratio: 1 });
		await home.screenshot({ path: test.info().outputPath("home-settings-fixed.png") });
	});
}
