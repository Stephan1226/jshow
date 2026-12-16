import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";
import { compressGifBuffer } from "../../electron/ipc/export/gifOptimization";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";
import { productionTest } from "./production";

const ffmpegPath = createRequire(import.meta.url)("ffmpeg-static") as string;

test.beforeEach(async ({ page }) => {
	const jobs = new Map<string, AbortController>();
	await page.exposeFunction("__compressGif", async (requestId: string, data: number[]) => {
		const controller = new AbortController();
		jobs.set(requestId, controller);
		try {
			return {
				success: true,
				data: Array.from(
					await compressGifBuffer(new Uint8Array(data), {
						ffmpegPath,
						signal: controller.signal,
					}),
				),
			};
		} catch (error) {
			return { success: false, error: String(error) };
		} finally {
			jobs.delete(requestId);
		}
	});
	await page.exposeFunction("__cancelGif", (requestId: string) => {
		jobs.get(requestId)?.abort();
		return { success: true };
	});
	page.on("close", () => {
		for (const job of jobs.values()) job.abort();
	});
	await installDesktopBridgeOverrides(page, () => {
		const native = window as unknown as {
			__compressGif: (
				id: string,
				data: number[],
			) => Promise<{ success: boolean; data?: number[]; error?: string }>;
			__cancelGif: (id: string) => Promise<{ success: boolean }>;
		};
		window.electronAPI.optimizeGif = async (id, data) => {
			const response = await native.__compressGif(id, Array.from(new Uint8Array(data)));
			return { ...response, data: response.data ? new Uint8Array(response.data) : undefined };
		};
		window.electronAPI.cancelGifOptimization = (id) => native.__cancelGif(id);
	});
});

test("size optimization is available without a subscription", async ({ page }) => {
	await page.goto("/tests/ui/gif-optimization.html");
	const checkbox = page.getByRole("checkbox", { name: "Optimize size" });
	await page.locator('[data-slot="checkbox-content"]').click();
	await expect(checkbox).toBeChecked();
	await expect(page.getByText("Upgrade requested")).toHaveCount(0);
});
test("users can toggle optimization and see real FFmpeg savings", async ({ page }) => {
	await installDesktopBridge(page);
	await page.goto("/tests/ui/gif-optimization.html");
	const checkbox = page.getByRole("checkbox", { name: "Optimize size" });
	await page.locator('[data-slot="checkbox-content"]').click();
	await expect(checkbox).toBeChecked();
	await page.locator('[data-slot="checkbox-content"]').click();
	await expect(checkbox).not.toBeChecked();
	await page.getByRole("button", { name: "Optimize sample" }).click();
	await expect(page.getByText("Frames, timing and loop preserved")).toBeVisible({
		timeout: 60000,
	});
	await expect(page.locator('div[role="status"]')).toContainText(/Saved .+\([\d.]+% smaller\)/);
	await page.screenshot({ path: "test-results/gif-optimization.png" });
});

for (const target of ["met", "missed", "failed"] as const) {
	test(`shows honest GIF optimization result when target is ${target}`, async ({ page }) => {
		await page.goto(`/tests/ui/gif-optimization.html?summary=${target}`);
		const result = page.locator('div[role="status"]');
		if (target === "failed") {
			await expect(result).toContainText("Optimization unavailable. Original GIF kept.");
			await expect(result).not.toContainText("Target not reached");
			await expect(result).not.toContainText("320 × 240");
		} else {
			await expect(result).toContainText("800 × 600 → 320 × 240");
			await expect(result).toContainText(
				target === "met" ? "90.0% smaller" : "80.0% smaller",
			);
			if (target === "missed") await expect(result).toContainText("Target not reached");
			else await expect(result).not.toContainText("Target not reached");
		}
	});
}

productionTest(
	"optimized GIF exports save locally without a subscription and can be repeated",
	async ({ page }) => {
		test.setTimeout(90000);
		await installDesktopBridge(page);
		await installDesktopBridgeOverrides(page, () => {
			const native = window as unknown as {
				__compressGif: (
					id: string,
					data: number[],
				) => Promise<{ success: boolean; data?: number[]; error?: string }>;
				__cancelGif: (id: string) => Promise<{ success: boolean }>;
			};
			window.electronAPI.optimizeGif = async (id, data) => {
				const response = await native.__compressGif(id, Array.from(new Uint8Array(data)));
				return {
					...response,
					data: response.data ? new Uint8Array(response.data) : undefined,
				};
			};
			window.electronAPI.cancelGifOptimization = (id) => native.__cancelGif(id);
			window.electronAPI.suggestExportFileName = async (name) =>
				name.replace(/\.gif$/, " 2.gif");
			const allowSave = new Promise<void>((resolve) =>
				window.addEventListener("test-allow-gif-save", () => resolve(), { once: true }),
			);
			window.electronAPI.saveExportedVideo = async (data) => {
				await allowSave;
				const bytes = new Uint8Array(data);
				const saveCount = Number(document.documentElement.dataset.savedGifCount ?? 0) + 1;
				document.documentElement.dataset.savedGifCount = String(saveCount);
				document.documentElement.dataset.savedGifHeader = String.fromCharCode(
					...bytes.subarray(0, 6),
				);
				document.documentElement.dataset.savedGifBytes = String(bytes.length);
				return { success: true, path: "/exports/Renamed capture 3.gif" };
			};
		});

		await page.goto("/?windowType=editor");
		await expect(page.getByRole("row", { name: "Colors", exact: true })).toBeVisible({
			timeout: 15000,
		});
		await expect
			.poll(
				() =>
					page
						.locator("video")
						.evaluateAll((videos) =>
							videos.some((video) => (video as HTMLVideoElement).readyState >= 2),
						),
				{ timeout: 20000 },
			)
			.toBe(true);
		await page.getByRole("button", { name: "Export", exact: true }).click();
		const fileSize = page.getByRole("status", { name: "Estimated file size", exact: true });
		await expect(fileSize).toHaveCount(0);

		await page.getByRole("row", { name: "GIF", exact: true }).click();
		const checkbox = page.getByRole("checkbox", { name: "Optimize size" });
		await expect(checkbox).not.toBeChecked();
		await page.locator('[data-slot="checkbox-content"]').filter({ has: checkbox }).click();
		await expect(checkbox).toBeChecked();
		await expect(fileSize).toHaveCount(0);
		await expect(page.getByText(/^Estimated: /)).toHaveCount(0);
		await expect(
			page.getByText(
				"Targets 90% smaller by reducing colors and resolution. Actual size may vary.",
			),
		).toBeVisible();
		await expect(page.getByText("Export complete", { exact: true })).toHaveCount(0);
		const previewCanvas = await page
			.locator("[data-preview-captions-ready] canvas")
			.first()
			.elementHandle();
		await page.screenshot({ path: "test-results/gif-estimate-editor.png" });
		await page.getByRole("button", { name: "Export GIF", exact: true }).click();
		const activity = page.getByRole("region", { name: "Export", exact: true });
		const pricing = page.getByRole("dialog", { name: "jshow Plus", exact: true });
		await expect(page.locator(".editor-export-card p[title]")).toHaveAttribute(
			"title",
			/ 2\.gif$/,
		);
		await expect(pricing).toHaveCount(0);
		await expect(page.locator("html")).not.toHaveAttribute("data-saved-gif-header");
		await page.evaluate(() => window.dispatchEvent(new Event("test-allow-gif-save")));
		await expect(page.getByText("Export complete", { exact: true })).toBeVisible({
			timeout: 60000,
		});
		await expect(pricing).toHaveCount(0);
		await expect(activity.getByTitle("Renamed capture 3.gif", { exact: true })).toBeVisible();
		expect(await previewCanvas.evaluate((canvas) => canvas.isConnected)).toBe(true);
		await expect(
			activity.getByRole("button", { name: "Show In Folder", exact: true }),
		).toBeVisible();
		await expect(page.locator("html")).toHaveAttribute("data-saved-gif-header", /^GIF8[79]a$/);
		await expect(page.locator("html")).toHaveAttribute("data-saved-gif-bytes", /^[1-9]\d*$/);
		await expect(page.getByText(/Saved .+\([\d.]+% smaller\)/)).toBeVisible();
		await expect(page.getByText("Optimization unavailable. Original GIF kept.")).toHaveCount(0);

		const recordNew = { name: "Record new", exact: true };
		await expect(page.getByRole("banner").getByRole("button", recordNew)).toHaveCount(0);
		await activity.getByRole("button", recordNew).click();
		await expect(page.locator("html")).toHaveAttribute("data-hud-opened", "true");
		await expect(page.locator("html")).toHaveAttribute("data-saved-gif-count", "1");
		await activity.hover();
		await activity.getByRole("button", { name: "Close", exact: true }).click();
		await page.getByRole("button", { name: "Export", exact: true }).click();
		await page.getByRole("button", { name: "Export GIF", exact: true }).click();
		await expect(page.locator("html")).toHaveAttribute("data-saved-gif-count", "2", {
			timeout: 60000,
		});
		await expect(activity.getByText("Export complete", { exact: true })).toBeVisible();
		await expect(pricing).toHaveCount(0);
	},
);
