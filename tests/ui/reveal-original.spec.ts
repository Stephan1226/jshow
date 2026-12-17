import { expect, type Page, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

const source = "/recordings/설명 영상 #1 + 50%.mp4";

async function openEditorWithClip(page: Page) {
	await page.goto("/?windowType=editor");
	// A cold Vite renderer can take longer than a layout assertion.
	// Check the source is loaded even when the button must be absent.
	await expect(page.locator('[data-variant="clip"]').first()).toBeVisible({
		timeout: 30000,
	});
}

for (const width of [1440, 740]) {
	test(
		"the original button selects the local video, including special characters at " +
			width +
			"px",
		async ({ page }) => {
			await page.setViewportSize({ width, height: 850 });
			await installDesktopBridge(page);
			await installDesktopBridgeOverrides(
				page,
				(path) => {
					localStorage.setItem("jshow.locale", "ko");
					window.electronAPI.getCurrentVideoPath = async () => ({ success: true, path });
					window.electronAPI.getLocalMediaUrl = async () => ({
						success: true,
						url: location.origin + "/tests/ui/fixtures/preview.mp4",
					});
					window.electronAPI.revealSourceRecording = async (value) => {
						document.documentElement.dataset.revealed = value;
						return { success: true };
					};
				},
				source,
			);
			await openEditorWithClip(page);
			const reveal = page.getByRole("button", { name: "원본 보기", exact: true });
			await expect(reveal).toBeInViewport({ ratio: 1 });
			await expect(reveal.locator("span.editor-header-button-label")).toBeVisible({
				visible: width > 860,
			});
			await reveal.focus();
			await page.keyboard.press("Enter");
			await expect(page.locator("html")).toHaveAttribute("data-revealed", source);
			await expect(
				page.getByRole("button", { name: "내보내기", exact: true }),
			).toBeInViewport({ ratio: 1 });
			await page.screenshot({
				path: "test-results/jshow-original-" + width + ".png",
				animations: "disabled",
			});
		},
	);
}

test("a missing original is explained and can be retried", async ({ page }) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(
		page,
		(source) => {
			window.electronAPI.getCurrentVideoPath = async () => ({ success: true, path: source });
			window.electronAPI.getLocalMediaUrl = async () => ({
				success: true,
				url: location.origin + "/tests/ui/fixtures/preview.mp4",
			});
			let attempts = 0;
			window.electronAPI.revealSourceRecording = async () => {
				document.documentElement.dataset.revealAttempts = String(++attempts);
				return { success: attempts > 1 };
			};
		},
		source,
	);
	await openEditorWithClip(page);
	const reveal = page.getByRole("button", { name: "Show original", exact: true });
	await reveal.click();
	await expect(page.getByText(/Couldn’t show the original video/).first()).toBeVisible();
	await reveal.click();
	await expect(page.locator("html")).toHaveAttribute("data-reveal-attempts", "2");
});

test("Home opens the configured recordings folder without a current video and retries on failure", async ({
	page,
}) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.getCurrentVideoPath = async () => ({ success: false });
		let attempts = 0;
		window.electronAPI.openRecordingsFolder = async () => {
			document.documentElement.dataset.recordingsOpens = String(++attempts);
			return { success: attempts > 1 };
		};
	});
	await page.goto("/?windowType=editor");
	const home = page.getByRole("dialog", { name: "Projects dashboard" });
	const folder = home.getByRole("button", { name: "Open recordings folder", exact: true });
	await folder.click();
	await expect(
		page.getByText("Could not open this folder.", { exact: true }).first(),
	).toBeVisible();
	await folder.click();
	await expect(page.locator("html")).toHaveAttribute("data-recordings-opens", "2");
	await expect(home).toBeVisible();
});

test("a plain HTTP URL does not become a Finder path", async ({ page }) => {
	await installDesktopBridge(page);
	await openEditorWithClip(page);
	await expect(page.getByRole("navigation", { name: "Editor tools" })).toBeVisible();
	await expect(page.getByRole("button", { name: "Show original", exact: true })).toHaveCount(0);
});

test("an older composite offers its combined video without claiming it is the original", async ({
	page,
}) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		const path = "/recordings/.recordly-media/00000000-0000-0000-0000-000000000000.mp4";
		window.electronAPI.getCurrentVideoPath = async () => ({ success: true, path });
		window.electronAPI.getLocalMediaUrl = async () => ({
			success: true,
			url: location.origin + "/tests/ui/fixtures/preview.mp4",
		});
		window.electronAPI.revealSourceRecording = async (file, choice) => {
			if (choice === "combined") {
				document.documentElement.dataset.revealedComposite = String(file === path);
				return { success: true };
			}
			return { success: true, originals: [] };
		};
	});
	await openEditorWithClip(page);
	const original = page.getByRole("button", { name: "Show original", exact: true });
	await original.press("Enter");
	const dialog = page.getByRole("dialog", { name: "Original recordings" });
	await expect(dialog.getByText(/list of original recordings is unavailable/)).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(original).toBeFocused();
	await original.click();
	await dialog.getByRole("button", { name: "Show combined video", exact: true }).click();
	await expect(page.locator("html")).toHaveAttribute("data-revealed-composite", "true");
});
