import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

async function prepare(page: Parameters<typeof installDesktopBridge>[0]) {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.getCurrentVideoPath = async () => ({ success: false });
	});
}

test("project empty states distinguish first use, folder and combined filters", async ({
	page,
}) => {
	await prepare(page);
	await page.goto("/?windowType=editor");
	const home = page.getByRole("dialog", { name: "Projects dashboard" });
	await expect(home.getByRole("heading", { name: "No projects yet" })).toBeVisible();
	await expect(home.getByRole("button", { name: "Import video", exact: true })).toBeVisible();
	await home.getByRole("button", { name: "New folder", exact: true }).click();
	await home.getByRole("button", { name: "Untitled folder", exact: true }).click();
	await expect(home.getByRole("heading", { name: "This folder is empty" })).toBeVisible();
	await home.getByRole("button", { name: "Last 7 days", exact: true }).click();
	await home.getByRole("textbox", { name: "Search projects" }).fill("missing");
	await expect(home.getByRole("heading", { name: "No matching projects" })).toBeVisible();
	await home.getByRole("button", { name: "Clear filters", exact: true }).click();
	await expect(home.getByRole("textbox", { name: "Search projects" })).toHaveValue("");
	await expect(home.getByRole("button", { name: "All", exact: true })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await expect(home.getByRole("heading", { name: "No projects yet" })).toBeVisible();
});
