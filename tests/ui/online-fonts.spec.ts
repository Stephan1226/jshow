import { expect, type Page, test } from "@playwright/test";
import { installDesktopBridge } from "./bridge";

const url = "https://fonts.googleapis.com/css2?family=Test+Font&display=swap";
const file = "https://fonts.gstatic.com/fixture.woff2";
const headers = { "Access-Control-Allow-Origin": "*" };
const css = {
	headers,
	contentType: "text/css",
	body: `@font-face {font-family: "Test Font"; src: url("${file}") format("woff2");}`,
};

async function open(page: Page) {
	await installDesktopBridge(page, "filmstrip.mp4");
	await page.goto("/?windowType=editor");
	await expect(page.locator("[data-preview-overlay]")).toBeVisible({ timeout: 20000 });
	await page.getByRole("button", { name: "Add", exact: true }).click();
	await page.getByRole("menuitem", { name: "Annotation", exact: true }).click();
	await page.getByRole("button", { name: "Add Google Font" }).click();
	const dialog = page.getByRole("dialog", { name: "Add Google Font" });
	await dialog.locator("#import-url").fill(url);
	await expect(dialog.locator("#font-name")).toHaveValue("Test Font");
	return dialog;
}

function saved(page: Page) {
	return page.evaluate(() => window.electronAPI.getAppSetting("jshow.customFonts.v1"));
}

test("a broken font file can be retried and the new font survives reloading", async ({ page }) => {
	let fail = true;
	let offline = false;
	await page.route(url, (route) =>
		offline ? route.abort("internetdisconnected") : route.fulfill(css),
	);
	await page.route(file, (route) =>
		fail
			? route.fulfill({ headers, contentType: "font/woff2", body: "bad" })
			: route.fulfill({
					headers,
					contentType: "font/woff2",
					path: "src/assets/fonts/inter/Inter-Variable.woff2",
				}),
	);
	const dialog = await open(page);
	const add = dialog.getByRole("button", { name: "Add Font", exact: true });
	await add.click();
	await expect(page.getByText("Failed to add font", { exact: true })).toBeVisible();
	await expect(add).toBeEnabled();
	expect(await saved(page)).toBeNull();
	await expect(page.locator('link[href*="fonts.googleapis.com"]')).toHaveCount(0);
	fail = false;
	await dialog.locator("#font-name").fill("My display label");
	await add.click();
	await expect(dialog).toBeHidden();
	await expect(page.locator("[data-annotation-text]")).toHaveCSS("font-family", /Test Font/);
	expect(await saved(page)).toMatchObject([
		{ name: "My display label", fontFamily: "Test Font", importUrl: url },
	]);
	offline = true;
	await Promise.all([page.waitForRequest(url), page.reload()]);
	await expect(page.locator('link[href*="fonts.googleapis.com"]')).toHaveCount(0);
	await page.getByRole("button", { name: "Add", exact: true }).click();
	await page.getByRole("menuitem", { name: "Annotation", exact: true }).click();
	await page.getByRole("button", { name: /Font Style/ }).click();
	const choice = page.getByRole("option", { name: "My display label", exact: true });
	await Promise.all([page.waitForRequest(url), choice.click()]);
	await expect(page.getByText(/The font could not be loaded/)).toBeVisible();
	await expect(page.locator("[data-annotation-text]")).not.toHaveCSS("font-family", /Test Font/);
	offline = false;
	await page.getByRole("button", { name: /Font Style/ }).click();
	await Promise.all([page.waitForRequest(url), choice.click()]);
	await expect(page.locator("[data-annotation-text]")).toHaveCSS("font-family", /Test Font/);
});

test("closing an in-flight request keeps the next font dialog and current annotation intact", async ({
	page,
}) => {
	let release!: () => void;
	const pending = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(url, async (route) => {
		await pending;
		await route.fulfill(css);
	});
	await page.route(file, (route) =>
		route.fulfill({
			headers,
			contentType: "font/woff2",
			path: "src/assets/fonts/inter/Inter-Variable.woff2",
		}),
	);
	const dialog = await open(page);
	const request = page.waitForRequest(url);
	await dialog.getByRole("button", { name: "Add Font", exact: true }).click();
	await request;
	await expect(dialog.locator("#import-url")).toBeDisabled();
	await dialog.getByRole("button", { name: "Cancel" }).click();
	await expect(dialog).toBeHidden();
	await expect(page.locator('link[href*="fonts.googleapis.com"]')).toHaveCount(0);
	await page.getByRole("button", { name: "Add Google Font" }).click();
	await dialog
		.locator("#import-url")
		.fill("https://fonts.googleapis.com/css2?family=Noto+Sans+KR");
	release();
	await expect(dialog.locator("#font-name")).toHaveValue("Noto Sans KR");
	await expect(dialog.getByRole("button", { name: "Add Font", exact: true })).toBeEnabled();
	expect(await saved(page)).toBeNull();
	await expect(page.locator("[data-annotation-text]")).not.toHaveCSS("font-family", /Test Font/);
});

test("non-Latin ranges load and numeric family names are quoted in CSS", async ({ page }) => {
	const digits = "https://fonts.googleapis.com/css2?family=42dot+Sans";
	await page.route(digits, (route) =>
		route.fulfill({
			...css,
			body: `@font-face { font-family: "42dot Sans"; unicode-range: U+1F600; src: url("${file}") format("woff2"); }`,
		}),
	);
	await page.route(file, (route) =>
		route.fulfill({
			headers,
			contentType: "font/woff2",
			path: "src/assets/fonts/inter/Inter-Variable.woff2",
		}),
	);
	const dialog = await open(page);
	const input = dialog.locator("#import-url");
	const name = dialog.locator("#font-name");
	await input.clear();
	await input.fill(digits);
	await expect(name).toHaveValue("42dot Sans");
	await name.fill("Numbers");
	await input.clear();
	await input.fill(digits);
	await expect(name).toHaveValue("Numbers");
	await Promise.all([
		page.waitForResponse(file),
		dialog.getByRole("button", { name: "Add Font", exact: true }).click(),
	]);
	await expect(dialog).toBeHidden();
	await expect(page.locator("[data-annotation-text]")).toHaveCSS("font-family", '"42dot Sans"');
	expect(await saved(page)).toMatchObject([
		{ name: "Numbers", fontFamily: "42dot Sans", importUrl: digits },
	]);
});
