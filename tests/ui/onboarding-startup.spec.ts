import { expect, test } from "@playwright/test";

for (const colorScheme of ["light", "dark"] as const) {
	test(`onboarding uses its window background before JavaScript in ${colorScheme} mode`, async ({
		page,
	}) => {
		await page.emulateMedia({ colorScheme });
		await page.route("**/src/main.tsx*", (route) => route.abort());
		await page.goto("/?windowType=onboarding");
		await expect(page.locator("[data-onboarding-loading]")).toHaveCount(0);
		await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
		await expect(page.locator("html")).toHaveCSS(
			"background-color",
			colorScheme === "dark" ? "rgb(23, 23, 25)" : "rgb(246, 246, 247)",
		);
	});
}
