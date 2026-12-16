import { expect, test } from "@playwright/test";
import type { ExportProgress } from "@/lib/exporter";

test("progress starts empty, moves smoothly forwards through stages, and resets for a new export", async ({
	page,
}) => {
	await page.goto("/tests/ui/export-progress.html?modern&preparing");
	const dialog = page.getByRole("region", { name: "Export", exact: true });
	const bar = dialog.getByRole("progressbar", { name: "Exporting" });
	const fill = dialog.locator(".export-progress-fill");
	await expect(bar.locator(".progress-bar__track")).toHaveCSS("height", "6px");
	await expect(bar).toHaveAttribute("aria-valuenow", "0");
	const headline = dialog.locator(".export-progress-headline");
	await expect(headline).toBeVisible();
	await expect(dialog.getByText("Preparing export...", { exact: true })).toHaveCount(0);
	await expect(fill).toHaveCSS("animation-name", "none");
	await expect(fill).toHaveCSS("visibility", "hidden");
	const push = (update: Partial<ExportProgress> | null) =>
		page.evaluate((update) => {
			window.dispatchEvent(
				new CustomEvent("export-fixture-progress", {
					detail:
						update === null
							? null
							: {
									phase: "extracting",
									currentFrame: 0,
									totalFrames: 100,
									estimatedTimeRemaining: 10,
									percentage: 0,
									...update,
								},
				}),
			);
		}, update);
	const initialWidth = await fill.evaluate((element) =>
		parseFloat(getComputedStyle(element).width),
	);
	await push({ percentage: 42 });
	await expect(bar).toHaveAttribute("aria-valuenow", "42");
	await expect(fill).toHaveCSS("transition-duration", "0.4s");
	await expect(fill).toHaveCSS("transition-timing-function", "linear");
	const widths = await fill.evaluate((element) => {
		const transition = element
			.getAnimations()
			.find(
				(animation) =>
					animation instanceof CSSTransition && animation.transitionProperty === "width",
			);
		if (!transition) throw new Error("Expected the progress width transition");
		transition.pause();
		const samples = [0, 200, 400].map((time) => {
			transition.currentTime = time;
			return parseFloat(getComputedStyle(element).width);
		});
		transition.finish();
		return samples;
	});
	expect(widths[1]).toBeGreaterThan(initialWidth);
	expect(widths[2]).toBeGreaterThan(widths[1]);
	await expect(headline).toBeVisible();
	await push({ percentage: 7 });
	await expect(bar).toHaveAttribute("aria-valuenow", "42");
	expect(
		await fill.evaluate((element) => parseFloat(getComputedStyle(element).width)),
	).toBeCloseTo(widths[2], 1);
	await push({ percentage: 100 });
	await expect(bar).toHaveAttribute("aria-valuenow", "99");
	await push({ phase: "finalizing", percentage: 0, audioProgress: 0 });
	await expect(bar).toHaveAttribute("aria-valuenow", "99");
	await expect(dialog.getByText("Finishing video…", { exact: true })).toBeVisible();
	await expect(bar.getByText("99%", { exact: true })).toBeVisible();
	await push({ phase: "saving", percentage: 100 });
	await expect(bar).toHaveAttribute("aria-valuenow", "99");
	await expect(dialog.getByText("Saving video…", { exact: true })).toBeVisible();
	await expect(dialog).not.toContainText("100%");
	await push(null);
	await expect(bar).toHaveAttribute("aria-valuenow", "0");
	await expect(fill).toHaveCSS("visibility", "hidden");
	await push({ percentage: 3 });
	await expect(bar).toHaveAttribute("aria-valuenow", "3");
});

for (const mode of ["modern", "legacy", "gif"]) {
	test(`${mode} export shows progress without tips or implementation details`, async ({
		page,
	}) => {
		await page.goto(`/tests/ui/export-progress.html?${mode}`);
		const publish = page.getByRole("button", { name: "Export", exact: true });
		const dialog = page.getByRole("region", { name: "Export", exact: true });
		await expect(dialog.getByRole("progressbar", { name: "Exporting" })).toHaveAttribute(
			"aria-valuenow",
			"42",
		);
		const percent = dialog.getByText("42%", { exact: true });
		await expect(percent).toBeVisible();
		const { trackRight, percentLeft, trackCenter, percentCenter } = await percent.evaluate(
			(output) => {
				const track = output
					.closest('[role="progressbar"]')
					?.querySelector(".progress-bar__track");
				if (!track) throw new Error("Progress track is missing");
				const trackRect = track.getBoundingClientRect();
				const percentRect = output.getBoundingClientRect();
				return {
					trackRight: trackRect.right,
					percentLeft: percentRect.left,
					trackCenter: trackRect.y + trackRect.height / 2,
					percentCenter: percentRect.y + percentRect.height / 2,
				};
			},
		);
		expect(percentLeft).toBeGreaterThanOrEqual(trackRight);
		expect(percentCenter).toBeCloseTo(trackCenter, 0);
		const headline = dialog.locator(".export-progress-headline");
		await expect(headline).toBeVisible();
		await expect(dialog).not.toContainText("Tip:");
		await expect(publish).toBeDisabled();
		await expect(dialog).not.toContainText(
			/Breeze|Path:|WebGPU|Native skipped|Render speed|Processing audio|Lightning export|Promotional announcement|Extra announcement content/,
		);
		if (mode === "modern") {
			const firstLine = await headline.textContent();
			await expect
				.poll(
					async () =>
						(await headline.allTextContents()).some(
							(line) => line && line !== firstLine,
						),
					{ timeout: 12500 },
				)
				.toBe(true);
			await expect(percent).toBeVisible();
			await expect(dialog).not.toContainText(
				/Tip:|Promotional announcement|Extra announcement content/,
			);
		}
		const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
		await expect(cancel).toBeVisible();
		await cancel.press("Escape");
		await expect(dialog).toBeVisible();
		if (mode === "modern")
			await dialog.screenshot({ path: "test-results/export-progress.png" });
		await cancel.press("Enter");
		await expect(page.locator("html")).toHaveAttribute("data-cancelled", "true");
		await expect(dialog).toHaveCount(0);
		await expect(publish).toBeEnabled();
	});
}

for (const phase of ["preparing", "finalizing", "saving", "audio"]) {
	test(`${phase} export remains free of technical details`, async ({ page }) => {
		await page.goto(`/tests/ui/export-progress.html?modern&${phase}`);
		const dialog = page.getByRole("region", { name: "Export", exact: true });
		await expect(dialog.getByRole("progressbar", { name: "Exporting" })).toBeVisible();
		await expect(dialog).not.toContainText("Tip:");
		await expect(dialog).not.toContainText(
			/Breeze|Path:|WebGPU|Native skipped|Render speed|Muxing|Rendering audio|Processing audio/,
		);
	});
}

for (const [phase, label] of [
	["finalizing", "Finishing GIF…"],
	["optimizing", "Optimizing GIF…"],
	["saving", "Saving GIF…"],
]) {
	test(`GIF ${phase} shows activity without claiming completion`, async ({ page }) => {
		await page.goto(`/tests/ui/export-progress.html?gif&${phase}&complete-frames`);
		const dialog = page.getByRole("region", { name: "Export", exact: true });
		await expect(dialog.getByRole("status")).toContainText(label);
		await expect(dialog.getByRole("progressbar", { name: "Exporting" })).toHaveAttribute(
			"aria-valuenow",
			"95",
		);
		await expect(dialog).not.toContainText(/100%|0s|0 seconds/);
		await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeEnabled();
	});
}

test("GIF frame progress cannot round up to completion before the file is saved", async ({
	page,
}) => {
	await page.goto("/tests/ui/export-progress.html?gif&complete-frames");
	const dialog = page.getByRole("region", { name: "Export", exact: true });
	await expect(dialog.getByRole("progressbar", { name: "Exporting" })).toHaveAttribute(
		"aria-valuenow",
		"95",
	);
	await expect(dialog.getByText("95%", { exact: true })).toBeVisible();
	await expect(dialog).not.toContainText("100%");
});

for (const [query, extension] of [
	["modern", "mp4"],
	["gif", "gif"],
]) {
	test(`${extension} save completion stays on Save to device in Publish`, async ({ page }) => {
		await page.goto(`/tests/ui/export-progress.html?${query}&saving&finish-save`);
		const dialog = page.getByRole("region", { name: "Export", exact: true });
		await expect(dialog.getByRole("progressbar")).toBeVisible();
		const recordNew = dialog.getByRole("button", { name: "Record new", exact: true });
		await expect(recordNew).toHaveCount(0);
		await page
			.locator("button")
			.filter({ hasText: /^Finish saving$/ })
			.evaluate((button: HTMLButtonElement) => button.click());
		await expect(dialog.getByText("Export complete", { exact: true })).toBeVisible();
		await expect(dialog.getByTitle(`export.${extension}`, { exact: true })).toBeVisible();
		await expect(
			dialog.getByRole("button", { name: "Show In Folder", exact: true }),
		).toBeVisible();
		await expect(recordNew).toBeVisible();
		await recordNew.click();
		await expect(page.locator("html")).toHaveAttribute("data-record-new", "true");
		await expect(dialog.getByRole("progressbar")).toHaveCount(0);
		await dialog.hover();
		await dialog.getByRole("button", { name: "Close", exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await page.getByRole("button", { name: "Export", exact: true }).click();
		const publish = page.getByRole("dialog", { name: "Export", exact: true });
		await expect(publish.getByRole("heading", { name: "Save to device" })).toBeVisible();
	});
}
