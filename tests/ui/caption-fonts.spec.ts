import { expect, type Page, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

const family = "Example Sans";
const url = "https://fonts.googleapis.com/css2?family=Example+Sans";
const file = "https://fonts.gstatic.com/fixture.woff2";
const registered = { id: "trusted", fontFamily: family, importUrl: url, name: "Registered sample" };
const headers = { "Access-Control-Allow-Origin": "*" };
async function setup(page: Page, choice: string | undefined, saved = false, locale = "en") {
	await installDesktopBridge(page, "filmstrip.mp4");
	await installDesktopBridgeOverrides(
		page,
		({ choice, fonts, locale }) => {
			localStorage.setItem("jshow.locale", locale);
			window.electronAPI.setAppSetting("jshow.customFonts.v1", fonts);
			window.electronAPI.getCurrentRecordingSession = async () => ({
				success: true,
				session: null,
			});
			window.electronAPI.loadCurrentProjectFile = async () => ({
				success: true,
				path: "/projects/Typeface.jshow",
				project: {
					version: 2,
					videoPath: `${location.origin}/tests/ui/fixtures/filmstrip.mp4`,
					editor: {
						clipRegions: [
							{ id: "clip", startMs: 0, endMs: 6000, sourceStartMs: 0, speed: 1 },
						],
						autoCaptionSettings: {
							style: "minimal",
							enabled: true,
							fontSize: 36,
							fontOverride: choice,
							animationStyle: "none",
							fontUrl: "https://fonts.googleapis.com/css2?family=Untrusted",
						},
						autoCaptions: [
							{
								id: "cue",
								text: "가나다 jshow",
								startMs: 0,
								endMs: 5200,
								exactTiming: true,
							},
						],
					},
				},
			});
		},
		{ choice, fonts: saved ? [registered] : [], locale },
	);
	await page.goto("/?windowType=editor");
	await expect(page.locator('[data-variant="caption"]')).toHaveCount(1, { timeout: 20000 });
	const ko = locale === "ko";
	const preview = page.getByRole("button", {
		name: ko ? "현재 자막 편집" : "Edit current caption",
		exact: true,
	});
	await expect(preview).toHaveText("가나다 jshow", { timeout: 12000 });
	await page.getByRole("radio", { name: ko ? "자막" : "Captions", exact: true }).click();
	await page.getByRole("switch", { name: ko ? "고급 설정" : "Advanced settings" }).press("Space");
	const picker = page.locator(
		ko
			? '[aria-label="글꼴"][aria-haspopup="listbox"]'
			: '[aria-label="Font"][aria-haspopup="listbox"]',
	);
	await expect(picker).toBeVisible();
	return { preview, picker };
}

test("Korean font picker retains explicit choices and restores preset typography", async ({
	page,
}, info) => {
	await page.setViewportSize({ width: 1180, height: 810 });
	const { preview, picker } = await setup(page, undefined, false, "ko");
	const select = async (name: string) => {
		await picker.click();
		await page.getByRole("option", { name, exact: true }).click();
	};
	await select("Courier New");
	await expect(preview).toHaveCSS("font-family", /Courier New/);
	await page.getByRole("button", { name: "TikTok", exact: true }).click();
	await expect(preview).toHaveCSS("font-family", /Courier New/);
	await select("기본값");
	await expect(preview).toHaveCSS("font-family", /TikTok Sans/);
	await page.keyboard.press("Meta+z");
	await expect(preview).toHaveCSS("font-family", /Courier New/);
	await page.keyboard.press("Meta+Shift+z");
	await expect(preview).toHaveCSS("font-family", /TikTok Sans/);
	await picker.click();
	await expect(page.getByRole("option", { name: "Apple SD Gothic Neo" })).toBeVisible();
	await page.screenshot({ path: info.outputPath("ko-fonts.png"), animations: "disabled" });
});

test("a name in an imported project cannot cause a web request, then an explicit registration restores the preview", async ({
	page,
}) => {
	const requests: string[] = [];
	await page.route("https://fonts.googleapis.com/**", (route) => {
		requests.push(route.request().url());
		return route.fulfill({
			headers,
			contentType: "text/css",
			body: `@font-face{font-family:"${family}";src:url("${file}") format("woff2");}`,
		});
	});
	await page.route(file, (route) =>
		route.fulfill({
			headers,
			contentType: "font/woff2",
			path: "src/assets/fonts/inter/Inter-Variable.woff2",
		}),
	);
	const { preview, picker } = await setup(page, "google:" + family);
	await expect(preview).toHaveCSS("font-family", /SF Pro Text/);
	await expect(picker).toContainText(family);
	await expect(
		page.locator("aside").getByText(/selected caption font is unavailable/),
	).toBeVisible();
	expect(requests).toEqual([]);
	await page.getByRole("button", { name: "Add Google Font", exact: true }).click();
	await page.locator("#import-url").fill(url);
	await page.getByRole("button", { name: "Add Font", exact: true }).click();
	await expect(preview).toHaveCSS("font-family", /Example Sans/);
	await expect(
		page.locator("aside").getByText(/selected caption font is unavailable/),
	).toHaveCount(0);
	expect(requests).toEqual([url]);
});

test("a temporary network failure leaves captions readable and recovers on reconnect", async ({
	page,
}) => {
	let offline = true;
	await page.route(url, (route) =>
		offline
			? route.abort("internetdisconnected")
			: route.fulfill({
					headers,
					contentType: "text/css",
					body: `@font-face{font-family:"${family}";src:url("${file}") format("woff2");}`,
				}),
	);
	await page.route(file, (route) =>
		route.fulfill({
			headers,
			contentType: "font/woff2",
			path: "src/assets/fonts/inter/Inter-Variable.woff2",
		}),
	);
	const { preview, picker } = await setup(page, "google:" + family, true);
	await expect(preview).toHaveCSS("font-family", /SF Pro Text/);
	await expect(picker).toContainText(registered.name);
	offline = false;
	await page.evaluate(() => window.dispatchEvent(new Event("online")));
	await expect(preview).toHaveCSS("font-family", /Example Sans/);
	await expect(preview).toBeVisible();
});
