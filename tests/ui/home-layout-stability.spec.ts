import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

test("local projects keep their position on focus refreshes", async ({ page }) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.listProjectFiles = async () => ({
			success: true,
			projects: [],
			entries: [
				{
					path: "/projects/demo.jshow",
					name: "Stable demo",
					updatedAt: 1759000000000,
					thumbnailPath: `${location.origin}/tests/ui/fixtures/recording-thumbnail.jpg`,
					isCurrent: false,
					isInProjectsDirectory: true,
				},
			],
		});
	});
	await page.goto("/?windowType=editor");
	await page.getByRole("button", { name: "Home", exact: true }).click();
	const home = page.getByRole("dialog", { name: "Projects dashboard", exact: true });
	const card = home.getByRole("button", { name: "Stable demo", exact: true });
	await expect(card).toBeVisible();
	const before = await card.boundingBox();
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
	expect((await card.boundingBox())!.y).toBe(before!.y);
});

for (const empty of [false, true]) {
	test(`known ${empty ? "empty library" : "project cards"} remain visible while Home saves and refreshes`, async ({
		page,
	}) => {
		await installDesktopBridge(page);
		await installDesktopBridgeOverrides(
			page,
			(empty) => {
				const listProjectFiles = async () => ({
					success: true as const,
					entries: empty
						? []
						: [
								{
									path: "/projects/demo.jshow",
									name: "Stable demo",
									updatedAt: 1759000000000,
									thumbnailPath: `${location.origin}/tests/ui/fixtures/recording-thumbnail.jpg`,
									isCurrent: false,
									isInProjectsDirectory: true,
								},
							],
				});
				window.electronAPI.listProjectFiles = async () => {
					if (document.documentElement.dataset.trackHomeRefresh)
						document.documentElement.dataset.homeRefreshed = "true";
					return listProjectFiles();
				};
				const save = window.electronAPI.saveProjectFile;
				window.electronAPI.saveProjectFile = async (...args) => {
					if (document.documentElement.dataset.delayHomeSave && args[3]) {
						document.documentElement.dataset.homeSavePending = "true";
						await new Promise<void>((resolve) =>
							window.addEventListener("test-release-save", () => resolve(), {
								once: true,
							}),
						);
					}
					return save(...args);
				};
			},
			empty,
		);
		await page.goto("/?windowType=editor");
		await expect(page.locator("html")).toHaveAttribute("data-project-creates", "1", {
			timeout: 15000,
		});
		await page.evaluate(() => {
			document.documentElement.dataset.trackHomeRefresh = "true";
		});
		await page.getByRole("button", { name: "Home", exact: true }).click();
		const home = page.getByRole("dialog", { name: "Projects dashboard", exact: true });
		await expect(
			empty
				? home.getByRole("heading", { name: "No projects yet", exact: true })
				: home.getByRole("button", { name: "Stable demo", exact: true }),
		).toBeVisible();
		await expect(page.locator("html")).toHaveAttribute("data-home-refreshed", "true");
		await home.getByRole("button", { name: "Resume Untitled Project", exact: true }).click();
		await page.evaluate(() => {
			document.documentElement.dataset.delayHomeSave = "true";
		});
		await page.getByRole("button", { name: "Home", exact: true }).click();
		await expect(page.locator("html")).toHaveAttribute("data-home-save-pending", "true");
		await expect(
			empty
				? home.getByRole("heading", { name: "No projects yet", exact: true })
				: home.getByRole("button", { name: "Stable demo", exact: true }),
		).toBeVisible();
		await expect(home.getByLabel("Loading projects")).toHaveCount(0);
		await page.evaluate(() => window.dispatchEvent(new Event("test-release-save")));
	});
}
