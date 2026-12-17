import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

for (const scenario of [
	"none",
	"stop",
	"delete",
	"delete-result",
	"quick-retake",
	"drag-away",
	"drag-outside",
] as const) {
	const midTransition =
		scenario === "quick-retake" || scenario === "drag-away" || scenario === "drag-outside";
	const failure = midTransition ? "none" : scenario;
	test(`HUD discard returns to setup only after capture cleanup (${scenario})`, async ({
		page,
	}) => {
		test.setTimeout(60000);
		if (midTransition) await page.emulateMedia({ reducedMotion: "no-preference" });
		await installDesktopBridge(page);
		const setup = (mockFailure: typeof failure) => {
			let starts = 0;
			const events: string[] = [];
			const event = (name: string) => {
				events.push(name);
				document.documentElement.dataset.captureEvents = events.join(",");
			};
			Object.assign(window.electronAPI, {
				setRecordingState: async () => ({ success: true }),
				pauseNativeScreenRecording: async () => ({ success: true }),
				resumeNativeScreenRecording: async () => ({ success: true }),
				getPlatform: async () => "darwin",
				getSelectedSource: async () => ({ id: "screen:1:0", name: "Built-in Display" }),
				pickCaptureTarget: async () => {
					event("pick");
					return { success: false, canceled: true };
				},
				getCountdownDelay: async () => ({ success: true, delay: 0 }),
				getRecordingPreferences: async () => ({
					success: true,
					microphoneEnabled: false,
					webcamEnabled: false,
					systemAudioEnabled: false,
				}),
				startNativeScreenRecording: async () => {
					starts += 1;
					event(`start-${starts}`);
					return { success: true };
				},
				stopNativeScreenRecording: () => {
					event("stop");
					return new Promise((resolve) =>
						window.addEventListener(
							"release-native-stop",
							() =>
								resolve(
									mockFailure === "stop"
										? { success: false, error: "Capture is busy" }
										: { success: true, path: "/discard.mp4" },
								),
							{ once: true },
						),
					);
				},
				deleteRecordingFile: async () => {
					event("delete");
					if (mockFailure === "delete") throw new Error("Could not delete the take");
					if (mockFailure === "delete-result")
						return { success: false, error: "File is locked" };
					return { success: true };
				},
			});
		};
		await installDesktopBridgeOverrides(page, setup, failure);
		await page.goto("/?windowType=hud-overlay");
		const record = page.getByRole("button", { name: "Record", exact: true });
		await expect(record).toBeEnabled({ timeout: 30000 });
		const ready = await record.boundingBox();
		await record.click();
		const controls = page.getByRole("group", { name: "Recording controls", exact: true });
		await expect(controls).toBeVisible();
		await expect(controls.getByRole("timer")).not.toHaveText("0:00");
		if (failure === "stop") {
			await controls.getByRole("button", { name: "Pause", exact: true }).click();
			await expect(
				controls.getByRole("button", { name: "Resume", exact: true }),
			).toBeVisible();
		}
		const bounds = await controls.boundingBox();
		const discard = controls.getByRole("button", { name: "Discard recording", exact: true });
		await discard.click();
		await expect(page.locator("html")).toHaveAttribute("data-capture-events", "start-1,stop");
		await expect(discard).toBeDisabled();
		expect(await controls.boundingBox()).toEqual(bounds);
		if (midTransition) {
			// Keep the real return-to-setup animation near its first frame.
			// A VM might otherwise lay out the entire transition in one tick.
			await page.locator("[data-hud-backdrop]").evaluate((backdrop) => {
				const animate = backdrop.animate.bind(backdrop);
				backdrop.animate = (frames, options) => {
					const animation = animate(frames, options);
					if (backdrop.closest('[data-recording-state="idle"]')) {
						animation.playbackRate = 0.0001;
						animation.currentTime = 5;
					}
					return animation;
				};
			});
		}
		await page.evaluate(() => window.dispatchEvent(new Event("release-native-stop")));
		if (failure === "stop") {
			await expect(discard).toBeEnabled();
			await expect(
				controls.getByRole("button", { name: "Resume", exact: true }),
			).toBeVisible();
			await expect(page.locator("html")).toHaveAttribute(
				"data-capture-events",
				"start-1,stop",
			);
		} else {
			await expect(record).toBeVisible();
			await expect(
				page.getByRole("group", { name: "Recording setup", exact: true }),
			).toBeVisible();
			await expect(page.locator("html")).toHaveAttribute(
				"data-capture-events",
				/^start-1,stop(?:,delete)+$/,
			);
			if (failure === "none") {
				if (midTransition) {
					const bar = page.locator('[data-recording-state="idle"] [data-hud-backdrop]');
					await expect
						.poll(() => bar.evaluate((node) => node.getAnimations()[0]?.playState))
						.toBe("running");
					const before = await record.boundingBox();
					if (!before || !ready) throw new Error("Missing Record button");
					expect(before.x).toBeCloseTo(ready.x, 1);
					expect(before.y).toBeCloseTo(ready.y, 1);
					const x = before.x + before.width / 2;
					const y = before.y + before.height / 2;
					await page.mouse.move(x, y);
					await page.mouse.down();
					const underPointer = await record.evaluate(
						(node, { x, y }) => ({
							pressed: node.contains(document.elementFromPoint(x, y)),

							target: document
								.elementFromPoint(x, y)
								?.closest("button")
								?.getAttribute("aria-label"),
						}),
						{ x, y },
					);
					const drag = scenario === "drag-away" || scenario === "drag-outside";
					if (scenario === "drag-away") {
						await page.mouse.move(x + 64, y);
						expect(
							await page.evaluate(
								({ x, y }) =>
									document
										.elementFromPoint(x, y)
										?.closest("button")
										?.getAttribute("aria-label"),
								{ x: x + 64, y },
							),
						).toBe("Choose recording source");
					}
					if (scenario === "drag-outside") await page.mouse.move(x, y - 85);
					// The first press finishes the animation. Even while held,
					// the original target must stay fixed and no sibling can move under it.
					await expect
						.poll(() => bar.evaluate((node) => node.getAnimations().length))
						.toBe(0);
					const after = await record.boundingBox();
					if (!after) throw new Error("Record disappeared during a press");
					// A pressed button may scale around its center.
					expect(after.x + after.width / 2).toBeCloseTo(x, 0);
					expect(after.y + after.height / 2).toBeCloseTo(y, 0);
					await page.mouse.up();
					expect(underPointer, "Record at x=" + before.x).toMatchObject({
						pressed: true,
						target: "Record",
					});
					if (drag) {
						await expect(page.locator("html")).toHaveAttribute(
							"data-capture-events",
							"start-1,stop,delete",
						);
						await expect(record).toBeEnabled();
						await record.click();
					}
				} else {
					await record.click();
				}
				await expect(controls).toBeVisible();
				await expect(page.locator("html")).toHaveAttribute(
					"data-capture-events",
					"start-1,stop,delete,start-2",
				);
			} else {
				let startError: string | undefined;
				page.once("dialog", async (dialog) => {
					startError = dialog.message();
					await dialog.dismiss();
				});
				await record.click();
				await expect
					.poll(() => startError)
					.toContain(
						failure === "delete" ? "Could not delete the take" : "File is locked",
					);
				await expect(record).toBeEnabled();
				await expect(controls).toBeHidden();
				await expect(page.locator("html")).toHaveAttribute(
					"data-capture-events",
					/^start-1,stop(?:,delete){2,}$/,
				);
			}
		}
	});
}
