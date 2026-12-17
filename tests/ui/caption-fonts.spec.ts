import { expect, type Page, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

const family = "Example Sans";
const url = "https://fonts.googleapis.com/css2?family=Example+Sans";
const file = "https://fonts.gstatic.com/fixture.woff2";
const registered = { id: "trusted", fontFamily: family, importUrl: url, name: "Registered sample" };
const headers = { "Access-Control-Allow-Origin": "*" };
async function setup(
	page: Page,
	choice: string | undefined,
	saved: boolean | typeof registered = false,
	locale = "en",
	enabled = true,
) {
	await installDesktopBridge(page, "filmstrip.mp4");
	await installDesktopBridgeOverrides(
		page,
		({ choice, fonts, locale, enabled }) => {
			localStorage.setItem("jshow.locale", locale);
			window.electronAPI.setAppSetting("jshow.customFonts.v1", fonts);
			window.electronAPI.getCurrentRecordingSession = async () => ({
				success: true,
				session: null,
			});
			window.electronAPI.onMenuSaveProject = (callback) => {
				const save = async () => {
					await callback();
					window.dispatchEvent(new Event("test-project-saved"));
				};
				window.addEventListener("test-save-project", save);
				return () => window.removeEventListener("test-save-project", save);
			};
			window.electronAPI.saveProjectFile = async () => ({
				success: true,
				path: "/projects/Typeface.jshow",
			});
			let next: string | null = null;
			window.electronAPI.takeProjectDocument = async () => {
				const file = next;
				next = null;
				return file;
			};
			window.electronAPI.onProjectDocumentReady = (callback) => {
				const ready = () => {
					next = "/projects/Second.jshow";
					callback();
				};
				window.addEventListener("test-open-second", ready);
				return () => window.removeEventListener("test-open-second", ready);
			};
			window.electronAPI.openProjectFileAtPath = async (path) => ({
				...(await window.electronAPI.loadCurrentProjectFile()),
				path,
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
							enabled,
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
		{ choice, fonts: saved ? [saved === true ? registered : saved] : [], locale, enabled },
	);
	await page.goto("/?windowType=editor");
	await expect(page.locator('[data-variant="caption"]')).toHaveCount(1, { timeout: 20000 });
	const ko = locale === "ko";
	const preview = page.getByRole("button", {
		name: ko ? "현재 자막 편집" : "Edit current caption",
		exact: true,
	});
	if (enabled) await expect(preview).toHaveText("가나다 jshow", { timeout: 12000 });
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
	const appleFont = page.getByRole("option", { name: "Apple SD Gothic Neo" });
	if (await page.evaluate(() => /^Mac/.test(navigator.platform)))
		await expect(appleFont).toBeVisible();
	else await expect(appleFont).toHaveCount(0);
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

const hangul = "https://fonts.gstatic.com/hangul.woff2";
const latin = "https://fonts.gstatic.com/latin.woff2";
const fileResponse = {
	headers,
	contentType: "font/woff2",
	path: "src/assets/fonts/inter/Inter-Variable.woff2",
};

async function twoRanges(page: Page) {
	await page.route(url, (route) =>
		route.fulfill({
			contentType: "text/css",
			headers,
			body: `@font-face{font-family:"${family}";unicode-range:U+AC00-D7AF;src:url("${hangul}")}
			@font-face{font-family:"${family}";unicode-range:U+0-FF;src:url("${latin}")}`,
		}),
	);
	await page.route(latin, (route) => route.fulfill(fileResponse));
}

test("a delayed Hangul subset keeps preview text visible, then updates it without a reconnect", async ({
	page,
}) => {
	await page.clock.install();
	await twoRanges(page);
	let resume!: () => void;
	const held = new Promise<void>((resolve) => {
		resume = resolve;
	});
	await page.route(hangul, async (route) => {
		await held;
		await route.fulfill(fileResponse);
	});
	const requested = page.waitForRequest(hangul);
	const { preview } = await setup(page, "google:" + family, true);
	await requested;
	await expect(preview).toBeVisible();
	await expect(preview).toHaveCSS("font-family", /SF Pro Text/);
	// Advance past the previous deadline while leaving the file in flight.
	await page.clock.fastForward(9000);
	await expect(preview).toBeVisible();
	resume();
	await expect(preview).toHaveCSS("font-family", /Example Sans/);
});

test("an errored Korean subset is recreated independently of the initial Latin probe", async ({
	page,
}) => {
	await twoRanges(page);
	let latinRequests = 0;
	page.on("request", (request) => {
		if (request.url() === latin) latinRequests++;
	});
	let attempts = 0;
	let reject!: () => void;
	const held = new Promise<void>((resolve) => {
		reject = resolve;
	});
	await page.route(hangul, async (route) => {
		if (++attempts > 1) return route.fulfill(fileResponse);
		await held;
		await route.abort("internetdisconnected");
	});
	// The fallback toast is transient. Keep the first request pending
	// until the slower guest has finished opening the settings panel.
	const requested = page.waitForRequest(hangul);
	const { preview } = await setup(page, "google:" + family, true);
	await requested;
	reject();
	await expect(page.getByText(/selected caption font is unavailable/)).toBeVisible();
	await expect(preview).toHaveCSS("font-family", /SF Pro Text/);
	await page.evaluate(() => window.dispatchEvent(new Event("online")));
	await expect(preview).toHaveCSS("font-family", /Example Sans/);
	expect(attempts).toBe(2);
	expect(latinRequests).toBe(1);
});

test("hidden captions leave cue-specific ranges alone", async ({ page }) => {
	await twoRanges(page);
	let hangulRequests = 0;
	await page.route(hangul, (route) => {
		hangulRequests++;
		return route.fulfill(fileResponse);
	});
	const probe = page.waitForResponse(latin);
	const { preview } = await setup(page, "google:" + family, true, "en", false);
	await probe;
	await page.evaluate(() => document.fonts.ready.then(() => true));
	await expect(preview).toHaveCount(0);
	expect(hangulRequests).toBe(0);
});

test("bundled and Google Inter use different typefaces despite an identical family name", async ({
	page,
}) => {
	const link = "https://fonts.googleapis.com/css2?family=Inter";
	await page.route(link, (route) =>
		route.fulfill({
			headers,
			contentType: "text/css",
			body: `@font-face{font-family:"Inter";font-weight:100 900;src:url("${file}")}`,
		}),
	);
	// Serve a visibly different bundled fixture for the mock web variant.
	await page.route(file, (route) =>
		route.fulfill({
			headers,
			contentType: "font/ttf",
			path: "src/assets/fonts/dm-sans/DMSans-Variable.ttf",
		}),
	);
	const { preview, picker } = await setup(page, "google:Inter", {
		...registered,
		fontFamily: "Inter",
		name: "Inter",
		importUrl: link,
	});
	await expect(preview).toHaveCSS("font-family", /jshow web Inter/);
	const width = () =>
		preview.evaluate((node) => {
			const ctx = document.createElement("canvas").getContext("2d")!;
			ctx.font = "500 48px " + getComputedStyle(node).fontFamily;
			return ctx.measureText("wwwiiii ABC 123").width;
		});
	const web = await width();
	await picker.click();
	await page.getByRole("option", { name: "Inter", exact: true }).click();
	await expect(preview).toHaveCSS("font-family", /^Inter,|^"Inter",/);
	const local = await width();
	expect(Math.abs(local - web)).toBeGreaterThan(1);
	await picker.click();
	await page.getByRole("option", { name: "Inter · Google Fonts", exact: true }).click();
	await expect(preview).toHaveCSS("font-family", /jshow web Inter/);
	expect(await width()).toBeCloseTo(web);
});

async function pendingRegistration(page: Page) {
	let release!: () => void;
	const pending = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(url, async (route) => {
		await pending;
		await route.fulfill({
			contentType: "text/css",
			headers,
			body: `@font-face{font-family:"${family}";src:url("${file}")}`,
		});
	});
	await page.route(file, (route) => route.fulfill(fileResponse));
	const { preview, picker } = await setup(page, "Courier New");
	await page.getByRole("button", { name: "Add Google Font", exact: true }).click();
	await page.locator("#import-url").fill(url);
	const requested = page.waitForRequest(url);
	await page.getByRole("button", { name: "Add Font", exact: true }).click();
	await requested;
	return { preview, picker, release };
}

test("a pending font registration cannot change the next project using the same video", async ({
	page,
}) => {
	const { preview, picker, release } = await pendingRegistration(page);
	try {
		await page.evaluate(() => window.dispatchEvent(new Event("test-open-second")));
		await expect(page.locator(".editor-header-title")).toContainText("Second", {
			timeout: 15000,
		});
		await expect(page.locator("#import-url")).toHaveCount(0);
	} finally {
		release();
	}
	await expect(preview).toHaveCSS("font-family", /Courier New/);
	await expect(picker).toContainText("Courier New");
	expect(
		await page.evaluate(() => window.electronAPI.getAppSetting("jshow.customFonts.v1")),
	).toEqual([]);
});

async function saveProject(page: Page) {
	await page.evaluate(
		() =>
			new Promise<void>((resolve) => {
				window.addEventListener("test-project-saved", () => resolve(), { once: true });
				window.dispatchEvent(new Event("test-save-project"));
			}),
	);
}

test("saving the same project leaves a pending font registration intact", async ({ page }) => {
	const { preview, picker, release } = await pendingRegistration(page);
	try {
		await saveProject(page);
		await expect(page.locator("#import-url")).toBeVisible();
	} finally {
		release();
	}
	await expect(preview).toHaveCSS("font-family", /Example Sans/);
	await expect(picker).toContainText(family);
});

for (const save of [false, true]) {
	test(`an online event during a stalled subset retries after rejection${save ? " across a project save" : ""}`, async ({
		page,
	}) => {
		await twoRanges(page);
		let release!: () => void;
		const pending = new Promise<void>((resolve) => {
			release = resolve;
		});
		let attempts = 0;
		await page.route(hangul, async (route) => {
			if (++attempts === 1) {
				await pending;
				return route.abort("internetdisconnected");
			}
			return route.fulfill(fileResponse);
		});
		const started = page.waitForRequest(hangul);
		const { preview, picker } = await setup(page, "google:" + family.toLowerCase(), true);
		await started;
		try {
			await expect(picker).toContainText(registered.name);
			await page.evaluate(() => window.dispatchEvent(new Event("online")));
			if (save) {
				await preview.evaluate((element) => {
					element.setAttribute("data-before-save", "yes");
				});
				await saveProject(page);
				await expect(page.locator('[data-before-save="yes"]')).toHaveCount(0);
				await expect(preview).toBeVisible({ timeout: 15000 });
				await expect(preview).toHaveCSS("font-family", /SF Pro Text/);
			}
		} finally {
			release();
		}
		await expect(preview).toHaveCSS("font-family", /Example Sans/i);
		expect(attempts).toBe(2);
	});
}
