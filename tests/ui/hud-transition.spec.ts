import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

test("HUD close requests a native hide immediately", async ({ page }) => {
	await installDesktopBridge(page);
	await page.goto("/?windowType=hud-overlay");
	await expect(page.getByRole("group", { name: "Recording setup", exact: true })).toBeVisible({
		timeout: 30000,
	});
	await page.evaluate(() => {
		window.electronAPI.hudOverlayHide = () => {
			document.documentElement.dataset.hudHidden = "true";
		};
	});
	const close = page.getByRole("button", { name: "Hide HUD", exact: true });
	await expect(close).toBeEnabled();
	const hidden = await close.evaluate((button: HTMLButtonElement) => {
		button.click();
		return document.documentElement.dataset.hudHidden;
	});
	expect(hidden).toBe("true");
});

for (const mode of ["reduce", "no-preference", "camera", "x11"] as const) {
	test(`HUD transition between ready and recording (${mode})`, async ({ page }) => {
		await page.emulateMedia({ reducedMotion: mode === "reduce" ? "reduce" : "no-preference" });
		await installDesktopBridge(page);
		await installDesktopBridgeOverrides(
			page,
			(mode) => {
				if (mode === "camera") {
					window.electronAPI.getMediaPermissionStatus = async () => ({
						success: true,
						microphone: "granted",
						camera: "granted",
					});
					window.electronAPI.getRecordingPreferences = async () => ({
						success: true,
						webcamEnabled: true,
						floatingWebcamPreviewVisible: true,
						microphoneEnabled: false,
						systemAudioEnabled: false,
					});
					navigator.mediaDevices.getUserMedia = async () =>
						document.createElement("canvas").captureStream(15);
					navigator.mediaDevices.enumerateDevices = async () => [];
				}
				if (mode === "x11") {
					window.electronAPI.getPlatform = async () => "linux";
					window.electronAPI.getHudOverlayMousePassthroughSupported = async () => ({
						success: true,
						supported: true,
						dragX11Window: true,
					});
					window.electronAPI.hudOverlaySetInteractiveBounds = (_bounds, shape) => {
						if (shape?.length)
							document.documentElement.dataset.recordingShape = String(
								shape[0].right - shape[0].left,
							);
					};
				}
				window.electronAPI.onRecordingStateChanged = (callback) => {
					const listener = (event: Event) =>
						callback({
							recording: (event as CustomEvent).detail,
							sourceName: "Built-in Display",
						});
					window.addEventListener("test-recording", listener);
					return () => window.removeEventListener("test-recording", listener);
				};
			},
			mode,
		);
		await page.goto("/?windowType=hud-overlay");
		await expect(page.getByRole("group", { name: "Recording setup", exact: true })).toBeVisible(
			{ timeout: 30000 },
		);
		if (mode === "camera")
			await expect(page.locator("[data-floating-webcam-preview]")).toHaveAttribute(
				"data-hud-layout",
				"beside",
			);
		const result = await page.evaluate(async () => {
			window.dispatchEvent(new CustomEvent("test-recording", { detail: true }));
			// The first animation frame can precede the React commit. Sample the
			// first recording frame and report failure if no transition occurs.
			const end = performance.now() + 5000;
			while (performance.now() < end) {
				await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
				const bar = document.querySelector<HTMLElement>("[data-recording-state=recording]");
				if (!bar) continue;
				const backdrop = bar.querySelector("[data-hud-backdrop]");
				if (!backdrop) throw new Error("Missing recording backdrop");
				const animations = backdrop.getAnimations();
				const frames = (
					animations[0]?.effect as KeyframeEffect | undefined
				)?.getKeyframes();
				const background = backdrop.getBoundingClientRect();
				const surface = bar.getBoundingClientRect();
				return {
					centerDelta:
						(background.left + background.right - surface.left - surface.right) / 2,
					backgroundWidth: background.width,
					animations: animations.length,
					surfaceWidth: bar.getBoundingClientRect().width,
					from: frames?.[0]?.width,
					to: frames?.[1]?.width,
				};
			}
			throw new Error("Recording state did not reach the HUD");
		});
		expect(result.centerDelta).toBeCloseTo(0, 1);
		if (mode === "x11") {
			await expect(page.locator("html")).toHaveAttribute(
				"data-recording-shape",
				String(result.surfaceWidth),
			);
		}
		if (mode === "reduce" || mode === "x11") {
			expect(result.animations).toBe(0);
			expect(result.backgroundWidth).toBeCloseTo(result.surfaceWidth, 1);
		} else {
			expect(result.animations).toBe(1);
			expect(result.surfaceWidth).toBeCloseTo(Number.parseFloat(String(result.to)), 1);
			expect(Number.parseFloat(String(result.from))).toBeGreaterThan(
				Number.parseFloat(String(result.to)),
			);
		}
		const bar = page.locator("[data-recording-state]");
		await expect
			.poll(() =>
				bar.evaluate(
					(node) =>
						node
							.getAnimations({ subtree: true })
							.filter((animation) => animation.playState === "running").length,
				),
			)
			.toBe(0);
		const stop = page.getByRole("button", { name: "Stop", exact: true });
		const red = await stop.locator("span").evaluate((node) => {
			const context = document.createElement("canvas").getContext("2d")!;
			context.fillStyle = getComputedStyle(node).backgroundColor;
			context.fillRect(0, 0, 1, 1);
			return [...context.getImageData(0, 0, 1, 1).data];
		});
		expect(red[0]).toBeGreaterThan(red[1] + 50);
		expect(red[0]).toBeGreaterThan(red[2] + 50);
		await page.evaluate(() =>
			window.dispatchEvent(new CustomEvent("test-recording", { detail: false })),
		);
		await expect(
			page.getByRole("group", { name: "Recording setup", exact: true }),
		).toBeVisible();
	});
}
