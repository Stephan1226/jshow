import "./fixtures/desktop-only.mjs";
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import { fixtureEnvironment } from "./fixtures/environment.mjs";
import { checkFixtureProfile, quitElectron } from "./fixtures/quit-electron.mjs";

// Preserve the error while keeping local file capabilities out of CI logs.
function redactMedia(text) {
	return text.replace(
		/https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/video\?[^\s"<>]+/gi,
		"[local video]",
	);
}

await mkdir(".tmp", { recursive: true });
const profile = await mkdtemp(path.join(await realpath(os.tmpdir()), "jshow-e2e-"));
const media = path.join(profile, "recordings", "screen 한글 #1 + 01.mp4");
await mkdir(path.dirname(media));
await copyFile("tests/ui/fixtures/preview.mp4", media);
const library = path.join(profile, "recordings", "Projects");
const savedVideo = path.join(profile, "recordings", "녹화 #2 + (edit).mp4");
await mkdir(library, { recursive: true });
await copyFile("tests/ui/fixtures/filmstrip.mp4", savedVideo);
await writeFile(
	path.join(library, "Hover sample.jshow"),
	JSON.stringify({
		version: 2,
		videoPath: savedVideo,
		editor: {
			wallpaper: "#145a62",
			clipRegions: [{ id: "hover", startMs: 0, endMs: 5500, sourceStartMs: 0, speed: 1 }],
		},
	}),
);
await writeFile(
	path.join(profile, "app-settings.json"),
	JSON.stringify({ "jshow.locale": "en", "jshow.checkUpdates": false }),
);
let app;
try {
	app = await electron.launch({
		args: [".", `--user-data-dir=${profile}`],
		env: { ...fixtureEnvironment(profile), JSHOW_DEV_OPEN_RECORDING_INPUT: media },
		timeout: 30000,
	});
	await checkFixtureProfile(app, profile);
	const page = await app.firstWindow({ timeout: 20000 });
	const failures = [];
	page.on("pageerror", (error) => failures.push(redactMedia(error.message)));
	page.on("console", (message) => {
		if (message.type() === "error") failures.push(redactMedia(message.text()).slice(0, 220));
	});
	const runtime = await app.evaluate(({ app }) => ({
		version: app.getVersion(),
		profile: app.getPath("userData"),
	}));
	assert.equal(runtime.profile, profile);
	assert.equal(runtime.version, JSON.parse(await readFile("package.json", "utf8")).version);
	await expect(page.getByRole("navigation", { name: "Editor tools" })).toBeVisible({
		timeout: 20000,
	});
	await expect
		.poll(
			() =>
				page
					.locator("video")
					.evaluateAll((nodes) => nodes.some((node) => node.readyState >= 2)),
			{ timeout: 20000 },
		)
		.toBe(true);
	const exposed = await page.evaluate(() =>
		Object.keys(window.electronAPI).filter((key) =>
			/cloud|authStorage|authCallback|billing|announcements/i.test(key),
		),
	);
	assert.deepEqual(exposed, []);
	await app.evaluate(({ shell }) => {
		globalThis.revealedSource = null;
		shell.showItemInFolder = (source) => {
			globalThis.revealedSource = source;
		};
	});
	const original = page.getByRole("button", { name: "Show original", exact: true });
	const assertRevealed = async (expected) => {
		await app.evaluate(() => {
			globalThis.revealedSource = null;
		});
		await original.click();
		await expect.poll(() => app.evaluate(() => globalThis.revealedSource)).toBe(expected);
	};
	await assertRevealed(media);
	assert.equal(
		await page.evaluate(() => window.electronAPI.getAppSetting("jshow.checkUpdates")),
		false,
	);
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	const launchUpdates = page.getByRole("switch", {
		name: "Check for updates on launch",
		exact: true,
	});
	await expect(launchUpdates).not.toBeChecked();
	await launchUpdates.press("Space");
	await expect(launchUpdates).toBeChecked();
	await expect
		.poll(() => page.evaluate(() => window.electronAPI.getAppSetting("jshow.checkUpdates")))
		.toBe(true);
	await launchUpdates.press("Space");
	await expect(launchUpdates).not.toBeChecked();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog", { name: "Settings", exact: true })).toHaveCount(0);
	await page.getByRole("button", { name: "Export", exact: true }).click();
	await expect(page.getByRole("grid", { name: "Format" })).toBeVisible();
	await page.screenshot({ path: ".tmp/desktop-editor.png", animations: "disabled" });
	await page.keyboard.press("Escape");
	// Exercise the local media server and the real project library, including a
	// fresh load of the same recording after the first preview is discarded.
	// A user who prefers reduced motion intentionally gets the static thumbnail.
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.getByRole("button", { name: "Home", exact: true }).click();
	const home = page.getByRole("dialog", { name: "Projects dashboard" });
	const card = home.getByRole("button", { name: "Hover sample", exact: true });
	await expect(card).toBeVisible({ timeout: 15000 });
	// Home can show the cached sample while autosaving the editor. The new
	// current project can then move the sample out from under a stationary mouse.
	const current = home
		.getByRole("list", { name: "Your projects" })
		.locator('button[aria-current="true"]');
	const position = () =>
		card.evaluate((button) => {
			const { x, y } = button.getBoundingClientRect();
			return { x: Math.round(x), y: Math.round(y) };
		});
	const firstVisible = await position();
	await expect(current).toBeVisible({ timeout: 15000 });
	await expect(current).not.toHaveAttribute("aria-label", "Hover sample");
	await expect(card).toBeEnabled();
	await expect(card.locator("[data-thumbnail-duration]")).toBeVisible({ timeout: 15000 });
	console.log("Home sample", { firstVisible, readyToHover: await position() });
	const hover = card.locator("[data-project-hover-preview]");
	let previousLoad = "";
	for (let pass = 1; pass <= 2; pass++) {
		await card.hover();
		// Keep only state transitions. Never log a media URL, path or token.
		let last;
		const read = async () => {
			const state = await card.evaluateAll((items, file) => {
				if (items.length !== 1) return { cards: items.length };
				const button = items[0];
				const host = button.querySelector("[data-project-hover-preview]");
				const video = host?.querySelector("video:not([data-preview-background])");
				const url = video?.currentSrc ? new URL(video.currentSrc) : null;
				const id = url?.searchParams.get("previewLoad");
				const style = host && getComputedStyle(host);
				const rect = button.getBoundingClientRect();
				return {
					x: Math.round(rect.x),
					y: Math.round(rect.y),
					hovered: button.matches(":hover"),
					enabled: !button.disabled,
					visible: !document.hidden,
					mounted: !!host,
					hasSrcAttribute: !!video?.hasAttribute("src"),
					hasCurrentSrc: !!url,
					readyState: video?.readyState ?? null,
					errorCode: video?.error?.code ?? null,
					local:
						url?.hostname === "127.0.0.1" &&
						url.pathname === "/video" &&
						url.searchParams.get("path") === file &&
						!!url.searchParams.get("token"),
					diagnostic: id && /^[a-f0-9]{16}$/.test(id) ? id : null,
					decoded: !!video && video.readyState >= 2 && video.videoWidth > 0,
					revealed:
						style?.visibility === "visible" &&
						style.opacity === "1" &&
						host.dataset.previewReady === "true",
					playing: !!video && !video.paused && video.muted && video.currentTime > 0.05,
				};
			}, savedVideo);
			if (JSON.stringify(state) !== JSON.stringify(last)) {
				console.log("Home hover", pass, JSON.stringify(state));
			}
			last = state;
			return state;
		};
		const decoded = { hovered: true, local: true, decoded: true };
		await expect.poll(read, { timeout: 12000 }).toMatchObject({
			...decoded,
			diagnostic: expect.stringMatching(/^[a-f0-9]{16}$/),
		});
		const load = last.diagnostic;
		assert.notEqual(load, previousLoad);
		previousLoad = load;
		await expect.poll(read, { timeout: 10000 }).toMatchObject({
			...decoded,
			diagnostic: load,
			revealed: true,
			playing: true,
		});
		await page.mouse.move(0, 0);
		await expect(hover).toHaveCount(0);
	}
	await page.keyboard.press("Escape");
	await expect(home).toHaveCount(0);
	await page.emulateMedia({ reducedMotion: null });
	await assertRevealed(media);
	console.log(
		"PASS · Hovered a saved local project twice, with fresh playback and the active recording unchanged",
	);
	const second = path.join(profile, "Outside recordings.m4v");
	await copyFile(media, second);
	const project = path.join(profile, "Finder-test.jshow");
	await writeFile(
		project,
		JSON.stringify({ version: 2, videoPath: second, editor: { wallpaper: "#145a62" } }),
	);
	await app.evaluate(({ app }, filePath) => {
		app.emit("open-file", { preventDefault: () => undefined }, filePath);
	}, project);
	await expect(page.locator(".editor-header-title")).toContainText("Finder-test", {
		timeout: 10000,
	});
	await expect
		.poll(() =>
			page
				.locator("video")
				.evaluateAll((nodes) => nodes.some((node) => node.readyState >= 2)),
		)
		.toBe(true);
	await assertRevealed(second);
	await app.evaluate(({ dialog }, file) => {
		dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
	}, media);
	await page.getByRole("button", { name: "Add", exact: true }).click();
	await page.getByRole("menuitem", { name: "Import from device…", exact: true }).click();
	await expect(page.getByText("Video added to timeline", { exact: true }).first()).toBeVisible({
		timeout: 45000,
	});
	const list = page.getByRole("dialog", { name: "Original recordings" });
	for (const file of [second, media]) {
		await app.evaluate(() => {
			globalThis.revealedSource = null;
		});
		await original.click();
		await expect(list).toBeVisible();
		await list
			.getByRole("button")
			.filter({ hasText: path.basename(file) })
			.click();
		await expect.poll(() => app.evaluate(() => globalThis.revealedSource)).toBe(file);
		await expect(list).toHaveCount(0);
	}
	await original.click();
	await list.getByRole("button", { name: "Show combined video", exact: true }).click();
	await expect
		.poll(() => app.evaluate(() => globalThis.revealedSource))
		.toContain(".jshow-media");
	if (process.platform === "darwin") {
		// Exercise the real window and IPC with simulated grants. Never request
		// system permissions, start capture or launch System Settings in QA.
		await app.evaluate(({ ipcMain }) => {
			globalThis.accessibilityReady = false;
			ipcMain.removeHandler("get-screen-recording-permission-status");
			ipcMain.removeHandler("get-accessibility-permission-status");
			ipcMain.handle("get-screen-recording-permission-status", () => ({
				success: true,
				status: "granted",
			}));
			ipcMain.handle("get-accessibility-permission-status", () => ({
				success: true,
				trusted: globalThis.accessibilityReady,
			}));
		});
		// Read both native windows together in the main process. Keep the original
		// editor ID, not a remote JSHandle to a window during its transition.
		const editorId = await app.evaluate(({ BrowserWindow }, url) => {
			const matches = BrowserWindow.getAllWindows().filter(
				(win) => !win.webContents.isDestroyed() && win.webContents.getURL() === url,
			);
			if (matches.length !== 1) throw new Error("Expected exactly one editor window");
			return matches[0].id;
		}, page.url());
		const visibility = (permissionsURL) =>
			app.evaluate(
				({ BrowserWindow }, { editorId, permissionsURL }) => ({
					editor: BrowserWindow.fromId(editorId)?.isVisible() ?? null,
					permissions: BrowserWindow.getAllWindows().flatMap((win) => {
						if (win.webContents.isDestroyed()) return [];
						const url = win.webContents.getURL();
						if (!URL.canParse(url)) return [];
						const query = new URL(url).searchParams;
						if (
							query.get("windowType") !== "onboarding" ||
							query.get("permissionsOnly") !== "1"
						)
							return [];
						return [{ samePage: url === permissionsURL, visible: win.isVisible() }];
					}),
				}),
				{ editorId, permissionsURL },
			);
		await expect.poll(() => visibility(null)).toEqual({ editor: true, permissions: [] });
		for (const action of ["finish", "cancel"]) {
			// macOS may also open helper windows for dragging the app to Settings.
			const findDialog = () =>
				app.windows().find((win) => /[?&]windowType=onboarding(?:&|$)/.test(win.url()));
			await page.evaluate(() => window.electronAPI.showRecordingPermissions());
			await expect.poll(() => Boolean(findDialog()), { timeout: 15000 }).toBe(true);
			const permissions = findDialog();
			permissions.on("pageerror", (error) => failures.push(redactMedia(error.message)));
			const dialog = permissions.getByRole("dialog", { name: "Permissions", exact: true });
			await expect(dialog).toBeVisible({ timeout: 15000 });
			const permissionsURL = permissions.url();
			assert.equal(new URL(permissionsURL).searchParams.get("permissionsOnly"), "1");
			await expect
				.poll(() => visibility(permissionsURL), { timeout: 15000 })
				.toEqual({ editor: false, permissions: [{ samePage: true, visible: true }] });
			await expect(
				dialog.getByRole("status", { name: "Screen Recording: Allowed" }),
			).toBeVisible();
			await expect(dialog).not.toContainText(/sign in|signedIn|account/i);
			const ready = dialog.getByRole("button", { name: "Continue", exact: true });
			await expect(ready).toBeInViewport({ ratio: 1 });
			if (action === "finish") {
				await expect(
					dialog.getByRole("button", { name: "Allow Accessibility", exact: true }),
				).toBeVisible();
				await expect(ready).toBeDisabled();
				await app.evaluate(() => {
					globalThis.accessibilityReady = true;
				});
				await permissions.evaluate(() => window.dispatchEvent(new Event("focus")));
				await expect(
					dialog.getByRole("status", { name: "Accessibility: Allowed" }),
				).toBeVisible();
				await expect(ready).toBeEnabled();
			}
			const button =
				action === "finish"
					? ready
					: dialog.getByRole("button", { name: "Close", exact: true });
			await Promise.all([
				permissions.waitForEvent("close", { timeout: 10000 }),
				button.click(),
			]);
			await expect
				.poll(() => visibility(permissionsURL))
				.toEqual({ editor: true, permissions: [] });
			await expect(original).toBeVisible();
		}
		console.log(
			"PASS · recording permissions waited for both simulated grants and restored the editor after completion and cancellation",
		);
	}
	assert.deepEqual(failures, []);
	console.log(
		"PASS · Electron " +
			runtime.version +
			" verified export controls, Finder project switching, M4V playback and both originals of an imported sequence",
	);
} catch (error) {
	for (const page of app?.windows() ?? []) {
		console.error(
			redactMedia(
				await page
					.locator("body")
					.innerText({ timeout: 2000 })
					.catch(() => ""),
			).slice(0, 600),
		);
		await page
			.screenshot({ path: ".tmp/desktop-failure.png", timeout: 4000 })
			.catch(() => undefined);
	}
	throw error;
} finally {
	await quitElectron(app, profile, { discardScratch: true });
	await rm(profile, { recursive: true, force: true, maxRetries: 4 });
}
