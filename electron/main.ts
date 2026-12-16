import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	app,
	BrowserWindow,
	desktopCapturer,
	dialog,
	webContents as electronWebContents,
	ipcMain,
	Menu,
	nativeImage,
	session,
	shell,
	systemPreferences,
	Tray,
} from "electron";
import { activateFromDesktopIcon } from "./appActivation";
import { isAppQuitting, setAppQuitting } from "./appLifecycle";
import { createAppLinkRelay, shouldForwardPlainLaunch } from "./appLinkRelay";
import { initializeInstanceSession, RECORDINGS_DIR } from "./appPaths";
import { readAppSetting, writeAppSetting } from "./appSettingsStore";
import { showCursor } from "./cursorHider";
import {
	desktopPresenceNeedsTray,
	initializeDesktopPresence,
	refreshDesktopPresence,
	setDesktopPresenceRecording,
	stopRecordingFromDesktopIcon,
} from "./desktopPresence";
import {
	captureEditorMenuTarget,
	createEditorCommandMenus,
	type ProjectMenuAction,
	withHiddenDockEditorMenus,
} from "./editorCommandMenu";
import { getGpuBlocklistOverrideSwitches, getGpuSwitches } from "./gpuSwitches";
import { captionJob } from "./ipc/captions/captionJob";
import {
	cleanupAllExportStreams,
	cleanupNativeVideoExportSessions,
	getSelectedSourceId,
	killLinuxPortalCaptureProcess,
	killWindowsCaptureProcess,
	registerIpcHandlers,
} from "./ipc/handlers";
import { prewarmMonitorHandles } from "./ipc/monitorResolver";
import { recordingFocus } from "./ipc/recording/focus";
import { clearRecordingTrashUndo } from "./ipc/recording/library";
import { drainRecorderStarts } from "./ipc/recording/startup";
import { setRecordingZoomShortcutActive } from "./ipc/recording/zoomShortcut";
import {
	drainAppProcessDiagnostics,
	installAppProcessDiagnostics,
} from "./ipc/register/exportDiagnostics";
import { resolveDisplayMediaSource } from "./ipc/register/sourceMapping";
import { validateAppLocaleRequest } from "./localeIpc";
import { ensureMediaServer } from "./mediaServer";
import { nativeT, setNativeLocale } from "./nativeI18n";
import {
	hardenWebContentsNavigation,
	isInternalRendererTarget,
	shouldHardenWebContentsType,
} from "./navigationPolicy";
import { shouldGrantDisplayCapture, shouldGrantMediaPermission } from "./permissionPolicy";
import { ensurePackagedRendererServer, getPackagedRendererBaseUrl } from "./rendererServer";
import { createSaveBeforeCloseController } from "./saveBeforeClose";
import { isTrustedRenderer } from "./trustedRenderer";
import { checkForUpdates, registerUpdateHandlers } from "./updates";
import {
	beginHudCaptureProtection,
	cancelHiddenHudRestoreOnActivation,
	closeOnboardingWindow,
	createEditorWindow,
	createHudOverlayWindow,
	createSourceSelectorWindow,
	focusOnboardingWindow,
	getHudOverlayWindow,
	getOnboardingWindow,
	getStartupOnboardingWindow,
	isHudHiddenByUser,
	isHudOverlayMousePassthroughSupported,
	reassertHudOverlayMousePassthrough as reassertHudOverlayMouseState,
	replayOnboardingIntro,
	revealStartupOnboardingWindow,
	setHudOverlayRecordingActive,
	shouldRestoreHiddenHudOnActivation,
	showOnboardingWindow,
} from "./windows";
import { hideWindow } from "./windowVisibility";

const electronMainDir = path.dirname(fileURLToPath(import.meta.url));
// Electron normally keeps macOS logs outside userData. Explicit test and
// development profiles must never prune diagnostics for the installed app.
if (process.argv.some((arg) => arg.startsWith("--user-data-dir="))) {
	app.setAppLogsPath(path.join(app.getPath("userData"), "logs"));
}
const IS_SMOKE_EXPORT = process.env.JSHOW_SMOKE_EXPORT === "1";
let startupWindowsReady = false;
let quitCleanupState: "idle" | "waiting" | "ready" = "idle";
// Desktop launchers still target this instance until the real quit event.
// Coalesce duplicate launch and Dock events. A specific document has
// priority over a general request to bring the application forward.
let reopenAfterCleanup = false;
let pendingMenuAction: ProjectMenuAction | undefined;
let finishDeferredExit: (() => void) | undefined;
function deferWhileClosing() {
	if (!isAppQuitting || quitCleanupState === "ready") return false;
	reopenAfterCleanup = true;
	return true;
}

// Launch Services may deliver the document before app.whenReady or before React mounts.
// Keep the path in the main process until the editor asks for it after loading.
let pendingDocument: string | null = null;
function showPendingDocument() {
	if (
		!startupWindowsReady ||
		!pendingDocument ||
		isAppQuitting ||
		desktopRecordingActive ||
		exportingRenderers.size
	)
		return;
	closeOnboardingWindow();
	const editor = createEditorWindowWrapper();
	if (editor && isOwnedEditorWindow(editor)) editor.webContents.send("project-document-ready");
}

app.on("open-file", (event, filePath) => {
	if (!path.isAbsolute(filePath) || path.extname(filePath).toLowerCase() !== ".jshow") return;
	event.preventDefault();
	pendingDocument = filePath;
	if (!deferWhileClosing()) showPendingDocument();
});

ipcMain.handle("take-project-document", (event) => {
	const editor = BrowserWindow.fromWebContents(event.sender);
	if (
		!editor ||
		isAppQuitting ||
		!isOwnedEditorWindow(editor) ||
		!isTrustedRenderer(event) ||
		desktopRecordingActive ||
		exportingRenderers.size
	)
		return null;
	const document = pendingDocument;
	pendingDocument = null;
	return document;
});
let devOnboardingShown = false;
initializeInstanceSession();

function ignoreBrokenConsolePipe(stream: NodeJS.WritableStream | undefined) {
	stream?.on("error", (error: NodeJS.ErrnoException) => {
		if (error.code === "EPIPE" || error.code === "EIO") {
			return;
		}
		throw error;
	});
}

ipcMain.handle("show-onboarding-window", (_event, options?: { preview?: boolean }) => {
	if (isAppQuitting) return false;
	showOnboardingWindow({ preview: !app.isPackaged && options?.preview === true });
	return true;
});
ipcMain.handle("replay-onboarding-intro", (event) => {
	if (isAppQuitting) return false;
	const owner = BrowserWindow.fromWebContents(event.sender);
	return owner ? replayOnboardingIntro(owner) : false;
});
ipcMain.handle("close-onboarding-window", () => {
	closeOnboardingWindow();
	return true;
});
ipcMain.handle("resolve-startup-onboarding", (event, action: unknown) => {
	if (isAppQuitting || !isTrustedRenderer(event)) return false;
	if (action === "restart" && app.isPackaged) {
		if (getOnboardingWindow()?.webContents !== event.sender) return false;
		app.relaunch({ args: [] });
		app.quit();
		return true;
	}
	if (getStartupOnboardingWindow()?.webContents !== event.sender) return false;
	if (action === "show") {
		revealStartupOnboardingWindow();
		return true;
	}
	if (action === "continue") {
		createRecordingControls();
		closeOnboardingWindow();
		return true;
	}
	return false;
});

ignoreBrokenConsolePipe(process.stdout);
ignoreBrokenConsolePipe(process.stderr);
installAppProcessDiagnostics();

for (const gpuSwitch of getGpuBlocklistOverrideSwitches()) {
	app.commandLine.appendSwitch(gpuSwitch);
}

app.on("web-contents-created", (_event, contents) => {
	if (!shouldHardenWebContentsType(contents.getType())) {
		return;
	}

	hardenWebContentsNavigation(contents, (url) => shell.openExternal(url));
});

function configureGpuAccelerationSwitches() {
	const { useAngle, useGl, disableFeatures, enableSoftwareWebGl, allowWebGlAfterGpuReset } =
		getGpuSwitches(process.platform, process.env);
	if (useAngle) {
		app.commandLine.appendSwitch("use-angle", useAngle);
	}
	if (useGl) {
		app.commandLine.appendSwitch("use-gl", useGl);
	}
	if (disableFeatures && disableFeatures.length > 0) {
		app.commandLine.appendSwitch("disable-features", disableFeatures.join(","));
	}
	if (enableSoftwareWebGl) {
		app.commandLine.appendSwitch("enable-unsafe-swiftshader");
	}
	if (allowWebGlAfterGpuReset) {
		app.commandLine.appendSwitch("disable-domain-blocking-for-3d-apis");
	}
}

async function logSmokeExportGpuDiagnostics() {
	if (!IS_SMOKE_EXPORT) {
		return;
	}

	try {
		console.log("[smoke-export] GPU feature status", JSON.stringify(app.getGPUFeatureStatus()));
		console.log("[smoke-export] GPU info", JSON.stringify(await app.getGPUInfo("basic")));
	} catch (error) {
		console.warn("[smoke-export] Failed to read GPU diagnostics:", error);
	}
}

configureGpuAccelerationSwitches();

async function ensureRecordingsDir() {
	try {
		await fs.mkdir(RECORDINGS_DIR, { recursive: true });
		console.log("RECORDINGS_DIR:", RECORDINGS_DIR);
		console.log("User Data Path:", app.getPath("userData"));
	} catch (error) {
		console.error("Failed to create recordings directory:", error);
	}
}

// The built directory structure
//
// ├─┬─┬ dist
// │ │ └── index.html
// │ │
// │ ├─┬ dist-electron
// │ │ ├── main.js
// │ │ └── preload.js
// │
process.env.APP_ROOT = path.join(electronMainDir, "..");

// Use ['ENV_NAME'] avoid vite:define plugin - Vite@2.x
export const VITE_DEV_SERVER_URL = process.env["VITE_DEV_SERVER_URL"];
export const MAIN_DIST = path.join(process.env.APP_ROOT, "dist-electron");
export const RENDERER_DIST = path.join(process.env.APP_ROOT, "dist");
const IS_DEV = Boolean(VITE_DEV_SERVER_URL);

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL
	? path.join(process.env.APP_ROOT, "public")
	: RENDERER_DIST;

function getTrustedCaptureDocumentBaseUrls(): string[] {
	const trustedUrls = [pathToFileURL(path.join(RENDERER_DIST, "index.html")).href];

	if (VITE_DEV_SERVER_URL) {
		trustedUrls.push(VITE_DEV_SERVER_URL);
	}

	const packagedRendererBaseUrl = getPackagedRendererBaseUrl();
	if (packagedRendererBaseUrl) {
		trustedUrls.push(new URL("/", packagedRendererBaseUrl).href);
	}

	return trustedUrls;
}

ipcMain.handle("set-app-locale", (event, locale: unknown) => {
	if (!validateAppLocaleRequest(event, locale, getTrustedCaptureDocumentBaseUrls())) {
		throw new Error("Invalid app locale request");
	}
	setNativeLocale(locale);
	setupApplicationMenu();
	updateTrayMenu(desktopRecordingActive);
	refreshDesktopPresence();
	const onboarding = getOnboardingWindow();
	if (onboarding && !onboarding.isDestroyed()) onboarding.setTitle(nativeT("welcome"));
	try {
		return writeAppSetting("jshow.locale", locale);
	} catch (error) {
		console.warn("Could not save app locale:", error);
		return false;
	}
});

function isHudWebContents(webContents: Electron.WebContents | null): boolean {
	if (!webContents || webContents.isDestroyed()) {
		return false;
	}

	const hudWindow = getHudOverlayWindow();
	return Boolean(hudWindow && hudWindow.webContents === webContents);
}

// Window references
let mainWindow: BrowserWindow | null = null;
let sourceSelectorWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let trayContextMenu: Menu | null = null;
let selectedSourceName = "";
let editorHasUnsavedChanges = false;
const exportingRenderers = new Set<number>();
const observedExportRenderers = new WeakSet<Electron.WebContents>();
let isForceClosing = false;
let isCreatingMainWindow = false;
let isCreatingEditorWindow = false;
// Multiple app instances are supported. Recording handlers acquire the OS
// instance lock only while a recording is starting or capturing.

// Existing Windows/Linux instances can receive subsequent desktop launches.
const appLinks = createAppLinkRelay({
	directory: path.join(app.getPath("userData"), "app-links"),
	protocol: "jshow",
});

function bringAppForward() {
	if (deferWhileClosing()) return;
	focusOrCreateMainWindow();
	// Windows refuses focus() from a background process (the browser owns the
	// foreground), so the window would only flash in the taskbar. Briefly making
	// it topmost is permitted and leaves it above other apps once cleared.
	// Windows that are already always-on-top (the HUD, toasts) are left alone.
	if (process.platform !== "win32") return;
	const target = getOnboardingWindow() ?? mainWindow;
	if (!target || target.isDestroyed() || !target.isVisible() || target.isAlwaysOnTop()) return;
	target.setAlwaysOnTop(true);
	target.focus();
	target.setAlwaysOnTop(false);
}

/** True when a running instance accepted this launch's activation link. */
async function forwardActivationLink(): Promise<boolean> {
	if (process.platform === "darwin") return false;
	// Repeated clicks on the shortcut bring the running app forward instead of
	// opening another instance with its own recording controls.
	if (
		shouldForwardPlainLaunch({
			platform: process.platform,
			isPackaged: app.isPackaged,
			smokeExport: IS_SMOKE_EXPORT,
		})
	) {
		if (await appLinks.forward()) return true;
		// The relay only listens once startup finishes, so clicks during another
		// launch's startup find nobody. Electron's lock settles that race: the first
		// launch keeps it and later ones exit, raising "second-instance" there.
		return !app.requestSingleInstanceLock({ jshowDesktopLaunch: true });
	}
	return false;
}

function closeEditorWindowBypassingUnsavedPrompt(window: BrowserWindow | null) {
	if (!window || window.isDestroyed()) {
		return;
	}

	if (isEditorWindow(window)) {
		isForceClosing = true;
		editorHasUnsavedChanges = false;
	}
	window.close();
}

function closeEditorWindowToHud(window: BrowserWindow | null) {
	if (!window || window.isDestroyed()) {
		return;
	}

	// The HUD renderer normally remains hidden while the editor is open so
	// recording finalization can continue. Restore that HUD before destroying
	// the editor, keeping jshow in its ready-to-record state on the taskbar.
	hideWindow(window);
	if (mainWindow === window) {
		mainWindow = null;
	}
	createWindow();
	closeEditorWindowBypassingUnsavedPrompt(window);
}

function restoreWindowSafely(window: BrowserWindow | null) {
	if (!window || window.isDestroyed()) {
		return;
	}

	if (!isEditorWindow(window) && process.platform === "win32") {
		showHudOverlayFromTray();
		return;
	}

	if (window.isMinimized()) {
		window.restore();
	}

	if (!window.isVisible()) {
		window.show();
	}

	window.moveTop();
	window.focus();
}

function getExistingEditorWindow(): BrowserWindow | null {
	return (
		BrowserWindow.getAllWindows().find(
			(window) => !window.isDestroyed() && isEditorWindow(window),
		) ?? null
	);
}

// Tray Icons (lazily created after app is ready to avoid accessing Electron APIs too early)
let defaultTrayIcon: ReturnType<typeof getTrayIcon> | null = null;
let recordingTrayIcon: ReturnType<typeof getTrayIcon> | null = null;

function getPlatformAppIconFilename(size: 32 | 128 | 512) {
	const baseName = "jshow";
	return `app-icons/${baseName}-${size}.png`;
}

function getDefaultTrayIcon() {
	if (!defaultTrayIcon) {
		defaultTrayIcon = getTrayIcon(getPlatformAppIconFilename(32));
	}
	return defaultTrayIcon;
}

function getRecordingTrayIcon() {
	if (!recordingTrayIcon) {
		recordingTrayIcon = getTrayIcon("rec-button.png");
	}
	return recordingTrayIcon;
}

function showHudOverlayFromTray() {
	const hud = getHudOverlayWindow();
	if (!hud) {
		return false;
	}

	if (hud.isMinimized()) {
		hud.restore();
	}

	if (process.platform === "win32" && isHudOverlayMousePassthroughSupported()) {
		hud.showInactive();
		hud.moveTop();
		reassertHudOverlayMouseState();
		return true;
	}

	hud.show();
	hud.moveTop();
	hud.focus();
	return true;
}

ipcMain.on("set-has-unsaved-changes", (_event, hasChanges: boolean) => {
	editorHasUnsavedChanges = hasChanges;
});

ipcMain.on("set-export-in-progress", (event, active: unknown) => {
	const window = BrowserWindow.fromWebContents(event.sender);
	if (!window || !isEditorWindow(window) || typeof active !== "boolean") return;
	const id = event.sender.id;
	if (active) {
		if (!observedExportRenderers.has(event.sender)) {
			observedExportRenderers.add(event.sender);
			event.sender.once("destroyed", () => exportingRenderers.delete(id));
		}
		exportingRenderers.add(id);
	} else {
		exportingRenderers.delete(id);
		showPendingDocument();
	}
});

function createWindow() {
	if (isAppQuitting || !startupWindowsReady) return;

	if (isCreatingMainWindow) {
		return;
	}

	if (mainWindow && !mainWindow.isDestroyed()) {
		restoreWindowSafely(mainWindow);
		return;
	}

	const existingHudWindow = getHudOverlayWindow();
	if (existingHudWindow) {
		mainWindow = existingHudWindow;
		restoreWindowSafely(existingHudWindow);
		return;
	}

	if (getOnboardingWindow()) {
		focusOnboardingWindow();
		return;
	}

	if (app.isPackaged) {
		showOnboardingWindow({
			intro: false,
			startup: true,
			permissionsOnly: true,
		});
		return;
	}

	// Dev restarts happen constantly; only preview onboarding when asked to.
	if (IS_DEV && process.env.JSHOW_DEV_ONBOARDING === "1" && !devOnboardingShown) {
		devOnboardingShown = true;
		showOnboardingWindow({ preview: true }).once("closed", () => {
			if (!isAppQuitting) createRecordingControls();
		});
		return;
	}

	createRecordingControls();
}

function createRecordingControls() {
	if (isAppQuitting) return;
	const existingHud = getHudOverlayWindow();
	if (existingHud) {
		mainWindow = existingHud;
		restoreWindowSafely(existingHud);
		return;
	}
	isCreatingMainWindow = true;
	try {
		const createdHudWindow = createHudOverlayWindow();
		mainWindow = createdHudWindow;
		prewarmMonitorHandles();
		createdHudWindow.once("closed", () => {
			recordingFocus.stop();
			if (mainWindow === createdHudWindow) {
				mainWindow = null;
			}
		});
	} finally {
		isCreatingMainWindow = false;
	}
}

function focusOrCreateMainWindow() {
	if (deferWhileClosing() || !startupWindowsReady) return;
	const onboarding = getOnboardingWindow();
	if (onboarding) {
		focusOnboardingWindow();
		return;
	}
	if (!mainWindow || mainWindow.isDestroyed()) {
		const existingHud = getHudOverlayWindow();
		if (existingHud && !existingHud.isDestroyed()) {
			mainWindow = existingHud;
		} else {
			createWindow();
			return;
		}
	}

	if (mainWindow && !mainWindow.isDestroyed()) {
		// On Linux/Wayland, focus() often doesn't take effect (compositor ignores it). Apps like Telegram
		// work because they receive an XDG activation token via StatusNotifierItem.ProvideXdgActivationToken;
		// Electron's tray doesn't handle that yet. Workaround: destroy and recreate the HUD so the new
		// window gets focus (creation path works). Only for HUD, not editor.
		// Never recreate the HUD while it owns an active recording.
		if (
			process.platform === "linux" &&
			!desktopRecordingActive &&
			!mainWindow.isFocused() &&
			!isEditorWindow(mainWindow)
		) {
			const win = mainWindow;
			mainWindow = null;
			win.once("closed", () => createWindow());
			win.destroy();
			return;
		}

		// On Win32 with mouse passthrough enabled (Win11+), calling
		// show/moveTop/focus on the transparent HUD overlay permanently corrupts
		// setIgnoreMouseEvents forwarding, making it click-through.  Only focus
		// the editor window; the HUD is alwaysOnTop so it doesn't need explicit
		// focus.  On Win10 (passthrough disabled), the HUD is always interactive
		// and can be safely shown/restored.
		if (
			process.platform === "win32" &&
			!isEditorWindow(mainWindow) &&
			isHudOverlayMousePassthroughSupported()
		) {
			showHudOverlayFromTray();
			return;
		}

		mainWindow.show();
		if (mainWindow.isMinimized()) mainWindow.restore();
		mainWindow.moveTop();
		mainWindow.focus();
	}
}

function isEditorWindow(window: BrowserWindow) {
	return window.webContents.getURL().includes("windowType=editor");
}

function isOwnedEditorWindow(window: BrowserWindow): boolean {
	return (
		!window.isDestroyed() &&
		BrowserWindow.fromId(window.id) === window &&
		!window.webContents.isDestroyed() &&
		isEditorWindow(window) &&
		getTrustedCaptureDocumentBaseUrls().some((base) =>
			isInternalRendererTarget(base, window.webContents.getURL()),
		)
	);
}

function sendEditorMenuAction(
	channel: ProjectMenuAction,
	capturedTarget?: BrowserWindow,
	ensureOpen = false,
) {
	if (!startupWindowsReady) return;
	if (isAppQuitting) {
		// Save commands belong to the document that is closing. Never
		// replay them on a newly created editor or a different document.
		if (!capturedTarget && channel === "menu-load-project" && deferWhileClosing())
			pendingMenuAction = channel;
		return;
	}
	if (getOnboardingWindow()) {
		focusOnboardingWindow();
		return;
	}
	if (capturedTarget) {
		if (isOwnedEditorWindow(capturedTarget)) capturedTarget.webContents.send(channel);
		return;
	}
	let targetWindow = BrowserWindow.getFocusedWindow() ?? mainWindow;

	if (!targetWindow || targetWindow.isDestroyed() || !isEditorWindow(targetWindow)) {
		createEditorWindowWrapper();
		targetWindow = mainWindow;
		if (!targetWindow || targetWindow.isDestroyed()) return;

		const send = () => {
			if (!targetWindow || targetWindow.isDestroyed()) return;
			targetWindow.webContents.send(channel, ensureOpen);
		};
		if (targetWindow.webContents.isLoadingMainFrame())
			targetWindow.webContents.once("did-finish-load", send);
		else send();
		return;
	}

	targetWindow.webContents.send(channel, ensureOpen);
}

function setupApplicationMenu() {
	const isMac = process.platform === "darwin";
	const template: Electron.MenuItemConstructorOptions[] = [];
	const editorMenus = createEditorCommandMenus({
		translate: nativeT,
		onProjectAction: sendEditorMenuAction,
	});
	if (!isMac)
		editorMenus[0].submenu.push(
			{ type: "separator" },
			{ label: nativeT("quit"), role: "quit", accelerator: "CmdOrCtrl+Q" },
		);
	if (isMac) {
		template.push({
			label: app.name,
			submenu: [
				{ label: nativeT("about"), role: "about" },
				{ type: "separator" },
				{ label: nativeT("services"), role: "services" },
				{ type: "separator" },
				{ label: nativeT("hide"), role: "hide" },
				{ label: nativeT("hideOthers"), role: "hideOthers" },
				{ label: nativeT("unhide"), role: "unhide" },
				{ type: "separator" },
				{ label: nativeT("quit"), role: "quit" },
			],
		});
	}

	template.push(
		...editorMenus,
		{
			label: nativeT("view"),
			submenu: [
				{ label: nativeT("reload"), role: "reload" },
				{ label: nativeT("forceReload"), role: "forceReload" },
				{ label: nativeT("toggleDevTools"), role: "toggleDevTools" },
				{ type: "separator" },
				{ label: nativeT("resetZoom"), role: "resetZoom" },
				{ label: nativeT("zoomIn"), role: "zoomIn" },
				{ label: nativeT("zoomOut"), role: "zoomOut" },
				{ type: "separator" },
				{ label: nativeT("toggleFullscreen"), role: "togglefullscreen" },
			],
		},
		{
			label: nativeT("window"),
			submenu: isMac
				? [
						{ label: nativeT("minimize"), role: "minimize" },
						{ label: nativeT("zoom"), role: "zoom" },
						{ type: "separator" },
						{ label: nativeT("front"), role: "front" },
					]
				: [
						{ label: nativeT("minimize"), role: "minimize" },
						{ label: nativeT("close"), role: "close" },
					],
		},
		{
			label: nativeT("help"),
			submenu: [
				{ label: nativeT("checkUpdates"), click: () => void checkForUpdates(true) },
				{
					label: "jshow · AGPLv3",
					click: () =>
						void shell.openPath(
							app.isPackaged
								? path.join(process.resourcesPath, "licenses", "LICENSE.md")
								: path.join(app.getAppPath(), "LICENSE.md"),
						),
				},
				{
					label: "jshow · Source code",
					click: () => void shell.openExternal("https://github.com/Stephan1226/jshow"),
				},
			],
		},
	);

	const menu = Menu.buildFromTemplate(template);
	Menu.setApplicationMenu(menu);
}

function isPrimaryTrayClick(event: unknown) {
	const button =
		event && typeof event === "object" && "button" in event
			? (event as { button?: number | string }).button
			: undefined;
	return button === undefined || button === 0 || button === "left";
}

function activateDesktopEntryPoint() {
	if (deferWhileClosing()) return;
	activateFromDesktopIcon({
		stopRecording: stopRecordingFromDesktopIcon,
		getPriorityWindow: () => {
			return getOnboardingWindow();
		},
		getHudWindow: getHudOverlayWindow,
		restoreHiddenHud: shouldRestoreHiddenHudOnActivation(),
		showHud: () => {
			showHudOverlayFromTray();
		},
		showMain: focusOrCreateMainWindow,
	});
}

function createTray() {
	tray = new Tray(getDefaultTrayIcon());
	if (process.platform === "darwin") tray.setIgnoreDoubleClickEvents(true);
	const activate = activateDesktopEntryPoint;
	tray.on("click", (event) => {
		if (!isPrimaryTrayClick(event)) {
			return;
		}

		activate();
	});

	if (process.platform === "win32" || process.platform === "darwin") {
		tray.on("right-click", () => {
			if (process.platform === "darwin" && app.dock && !app.dock.isVisible())
				updateTrayMenu(desktopRecordingActive);
			if (!tray || !trayContextMenu) {
				return;
			}

			tray.popUpContextMenu(trayContextMenu);
		});
		return;
	}

	tray.on("double-click", activate);
}

function shouldUseTray() {
	return (
		process.platform === "linux" ||
		(process.platform === "win32" && isHudHiddenByUser()) ||
		desktopPresenceNeedsTray()
	);
}

function getPublicAssetPath(filename: string) {
	return path.join(process.env.VITE_PUBLIC || RENDERER_DIST, filename);
}

function getAppImage(filename: string) {
	return nativeImage.createFromPath(getPublicAssetPath(filename));
}

function getTrayIcon(filename: string) {
	return getAppImage(filename).resize({
		width: 24,
		height: 24,
		quality: "best",
	});
}

function syncDockIcon() {
	// Packaged builds use the system-rendered Icon Composer asset in the app bundle.
	if (process.platform !== "darwin" || app.isPackaged || !app.dock) {
		return;
	}

	const dockIcon = getAppImage(getPlatformAppIconFilename(512));
	if (!dockIcon.isEmpty()) {
		app.dock.setIcon(dockIcon);
	}
}

let desktopRecordingActive = false;

function requestStopRecording() {
	// Capture belongs to the HUD, which can outlive the current main/editor window.
	for (const win of BrowserWindow.getAllWindows()) {
		if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
			win.webContents.send("stop-recording-from-tray");
		}
	}
}

function refreshTrayPresence() {
	if (shouldUseTray()) {
		if (!tray) createTray();
		updateTrayMenu(desktopRecordingActive);
	} else if (tray) {
		tray.destroy();
		tray = null;
		trayContextMenu = null;
	}
}

function updateTrayMenu(recording: boolean = false) {
	if (!tray) return;
	const trayIcon = recording ? getRecordingTrayIcon() : getDefaultTrayIcon();
	const trayToolTip = recording
		? nativeT("stopTooltip", { source: selectedSourceName })
		: "jshow";
	const menuTemplate = recording
		? [
				{
					label: nativeT("showControls"),
					click: () => {
						if (!showHudOverlayFromTray()) {
							focusOrCreateMainWindow();
						}
					},
				},
				{
					label: nativeT("stopRecording"),
					click: requestStopRecording,
				},
			]
		: [
				{
					label: nativeT("open"),
					click: () => {
						if (!showHudOverlayFromTray()) {
							focusOrCreateMainWindow();
						}
					},
				},
				{
					label: nativeT("quit"),
					click: () => {
						app.quit();
					},
				},
			];
	const focused = BrowserWindow.getFocusedWindow();
	const target = captureEditorMenuTarget(
		getOnboardingWindow()
			? null
			: focused && isOwnedEditorWindow(focused)
				? focused
				: mainWindow,
		isOwnedEditorWindow,
	);
	const menu = Menu.buildFromTemplate(
		withHiddenDockEditorMenus(menuTemplate, {
			platform: process.platform,
			dockVisible: app.dock?.isVisible() ?? true,
			translate: nativeT,
			onProjectAction: sendEditorMenuAction,
			target,
		}),
	);
	trayContextMenu = menu;
	tray.setImage(trayIcon);
	tray.setToolTip(trayToolTip);
	// A native macOS context menu consumes the primary click. Keep that click
	// available for stopping capture, and open the menu on right-click instead.
	if (process.platform === "linux") {
		tray.setContextMenu(menu);
	}
}

function createEditorWindowWrapper() {
	cancelHiddenHudRestoreOnActivation();
	const existingEditorWindow = getExistingEditorWindow();
	if (existingEditorWindow) {
		mainWindow = existingEditorWindow;
		restoreWindowSafely(existingEditorWindow);
		return existingEditorWindow;
	}

	if (isCreatingEditorWindow) {
		const currentWindow = mainWindow;
		if (currentWindow && !currentWindow.isDestroyed()) {
			return currentWindow;
		}

		const currentEditorWindow = getExistingEditorWindow();
		if (currentEditorWindow) {
			mainWindow = currentEditorWindow;
			return currentEditorWindow;
		}
	}

	isCreatingEditorWindow = true;
	const previousWindow = mainWindow;
	if (previousWindow && !previousWindow.isDestroyed()) {
		const closingEditorWindow = isEditorWindow(previousWindow);

		if (closingEditorWindow) {
			closeEditorWindowBypassingUnsavedPrompt(previousWindow);
		} else {
			// It's the HUD or another window. Hide it instead of closing so background
			// tasks (like webcam finalizing) can finish in its renderer process.
			hideWindow(previousWindow);
		}

		if (!closingEditorWindow) {
			isForceClosing = false;
		}
		if (mainWindow === previousWindow) {
			mainWindow = null;
		}
	}
	const editorWindow = createEditorWindow();
	mainWindow = editorWindow;
	editorHasUnsavedChanges = false;

	editorWindow.on("closed", () => {
		if (mainWindow === editorWindow) {
			mainWindow = null;
		}
		isCreatingEditorWindow = false;
		isForceClosing = false;
		editorHasUnsavedChanges = false;
	});

	const closeAfterSave = () => {
		if (isAppQuitting) {
			// Preventing close to await an asynchronous save canceled the
			// original quit attempt. Continue without requesting a second save.
			isForceClosing = true;
			app.quit();
			return;
		}
		if (process.platform === "win32" && !getOnboardingWindow())
			closeEditorWindowToHud(editorWindow);
		else closeEditorWindowBypassingUnsavedPrompt(editorWindow);
	};
	let closeSaveRequestId = 0;
	const closeSave = createSaveBeforeCloseController({
		requestSave: () =>
			editorWindow.webContents.send("request-save-before-close", ++closeSaveRequestId),
		subscribe: (done) => {
			const saved = (event: Electron.IpcMainEvent, success: unknown, requestId: unknown) => {
				if (event.sender === editorWindow.webContents && requestId === closeSaveRequestId)
					done(success === true);
			};
			ipcMain.on("save-before-close-done", saved);
			return () => ipcMain.removeListener("save-before-close-done", saved);
		},
		offerDiscard: async () => {
			const prompt: Electron.MessageBoxOptions = {
				type: "warning",
				buttons: [nativeT("discardClose"), nativeT("cancel")],
				defaultId: 1,
				cancelId: 1,
				title: nativeT("saveFailedTitle"),
				message: nativeT("saveFailedMessage"),
			};
			// A macOS sheet attached to a hidden or minimized editor cannot
			// be dismissed while permissions or onboarding cover the editor.
			const result =
				!editorWindow.isDestroyed() &&
				editorWindow.isVisible() &&
				!editorWindow.isMinimized()
					? await dialog.showMessageBox(editorWindow, prompt)
					: await dialog.showMessageBox(prompt);
			return result.response === 0;
		},
		close: closeAfterSave,
		cancel: () => {
			if (isAppQuitting) {
				resumeAfterQuit();
				if (
					!editorWindow.isDestroyed() &&
					!getOnboardingWindow() &&
					!editorWindow.isVisible()
				)
					restoreWindowSafely(editorWindow);
			}
		},
	});
	editorWindow.once("closed", closeSave.dispose);
	editorWindow.on("close", (event) => {
		if (isForceClosing || !editorHasUnsavedChanges) {
			if (
				process.platform === "win32" &&
				!isForceClosing &&
				!isAppQuitting &&
				!getOnboardingWindow()
			) {
				event.preventDefault();
				closeEditorWindowToHud(editorWindow);
			}
			return;
		}
		event.preventDefault();
		closeSave.start();
	});

	return editorWindow;
}

function createSourceSelectorWindowWrapper() {
	sourceSelectorWindow = createSourceSelectorWindow();
	sourceSelectorWindow.on("closed", () => {
		sourceSelectorWindow = null;
	});
	return sourceSelectorWindow;
}

// On macOS, applications and their menu bar stay active until the user quits
// explicitly with Cmd + Q.
app.on("before-quit", () => {
	recordingFocus.stop();
	setAppQuitting(true);
	void clearRecordingTrashUndo().catch((error) =>
		console.warn("Could not clear recording undo cache", error),
	);
	killWindowsCaptureProcess();
	killLinuxPortalCaptureProcess();
	showCursor();
	void cleanupAllExportStreams();
});

// "quit" cannot be cancelled (unlike before-quit, which an unsaved editor can
// cancel), so the activation relay stays available until the app really exits.
app.on("quit", () => {
	void appLinks.close();
});

function resumeAfterQuit() {
	const menu = pendingMenuAction;
	const reopen = reopenAfterCleanup;
	reopenAfterCleanup = false;
	pendingMenuAction = undefined;
	quitCleanupState = "idle";
	setAppQuitting(false);
	refreshDesktopPresence();
	// A request made just before before-quit may still be waiting
	// for the renderer to consume it when the user cancels quitting.
	if (pendingDocument) showPendingDocument();
	else if (menu) sendEditorMenuAction(menu, undefined, true);
	else if (reopen) bringAppForward();
}

app.on("will-quit", (event) => {
	setRecordingZoomShortcutActive(false);
	if (quitCleanupState === "ready") return;
	if (quitCleanupState === "waiting") {
		event.preventDefault();
		// A subsequent explicit quit supersedes an earlier launch request.
		reopenAfterCleanup = false;
		pendingMenuAction = undefined;
		pendingDocument = null;
		finishDeferredExit?.();
		return;
	}
	const cleanup = cleanupNativeVideoExportSessions();
	const diagnosticWrites = drainAppProcessDiagnostics();
	const captures = drainRecorderStarts();
	const captions = captionJob.shutdown();
	if (!cleanup && !diagnosticWrites && !captures && !captions && !reopenAfterCleanup) return;
	event.preventDefault();
	quitCleanupState = "waiting";
	let timeout: NodeJS.Timeout | undefined;
	const deadline = new Promise<void>((resolve) => {
		timeout = setTimeout(resolve, 3000);
	});
	// A native recognition window already in progress must deliver its
	// callback before Node exits. Cancel all further windows immediately.
	const drained = Promise.allSettled([cleanup, diagnosticWrites, captures]);
	void Promise.allSettled([Promise.race([drained, deadline]), captions]).then(async () => {
		clearTimeout(timeout);
		// The exit deadline is best effort. Reusing this process requires
		// actual cleanup, even if a slow write passed that deadline.
		if (reopenAfterCleanup) {
			await Promise.race([
				drained,
				new Promise<void>((resolve) => {
					finishDeferredExit = resolve;
				}),
			]);
			finishDeferredExit = undefined;
			if (reopenAfterCleanup) {
				captionJob.resume();
				resumeAfterQuit();
				return;
			}
		}
		quitCleanupState = "ready";
		app.quit();
	});
});

app.on("window-all-closed", () => {
	if (!isAppQuitting && (IS_SMOKE_EXPORT || process.platform !== "darwin")) {
		app.quit();
	}
});

app.on("activate", activateDesktopEntryPoint);

app.on("second-instance", (_event, _commandLine, _workingDirectory, additionalData) => {
	if ((additionalData as { jshowDesktopLaunch?: boolean })?.jshowDesktopLaunch === true) {
		bringAppForward();
	} else {
		activateDesktopEntryPoint();
	}
});

// Register all IPC handlers when app is ready
app.whenReady().then(async () => {
	setNativeLocale(String(readAppSetting("jshow.locale") || app.getLocale()));
	registerUpdateHandlers();
	if (await forwardActivationLink()) {
		// A running instance came forward; this launcher has no window.
		app.quit();
		return;
	}
	if (process.platform === "win32" && !process.windowsStore) {
		// Dev gets its own taskbar identity; sharing the installed app's ID makes
		// Windows show the installed shortcut's icon for dev windows.
		app.setAppUserModelId(IS_DEV ? "com.stephan1226.jshow.dev" : "com.stephan1226.jshow");
	}

	session.defaultSession.setPermissionCheckHandler(
		(webContents, permission, requestingOrigin, details) => {
			return shouldGrantMediaPermission(
				{
					permission,
					isTrustedCaptureWindow: isHudWebContents(webContents),
					isMainFrame: details.isMainFrame,
					currentDocumentUrl: webContents?.getURL() ?? "",
					// Electron 39 may supply the last committed document URL, including its
					// query, in the requestingOrigin argument for media checks.
					requestingUrl: details.requestingUrl ?? requestingOrigin,
					securityOrigins:
						details.securityOrigin === undefined ? [] : [details.securityOrigin],
				},
				getTrustedCaptureDocumentBaseUrls(),
			);
		},
	);

	session.defaultSession.setPermissionRequestHandler(
		(webContents, permission, callback, details) => {
			const securityOrigin = "securityOrigin" in details ? details.securityOrigin : undefined;

			callback(
				shouldGrantMediaPermission(
					{
						permission,
						isTrustedCaptureWindow: isHudWebContents(webContents),
						isMainFrame: details.isMainFrame,
						currentDocumentUrl: webContents.getURL(),
						requestingUrl: details.requestingUrl,
						securityOrigins: securityOrigin === undefined ? [] : [securityOrigin],
					},
					getTrustedCaptureDocumentBaseUrls(),
				),
			);
		},
	);

	// jshow does not use WebHID, Web Serial, or WebUSB. Do not grant devices by default.
	session.defaultSession.setDevicePermissionHandler(() => false);

	// macOS prompts for camera and microphone access at the point of use. Asking
	// here blocks the first window behind two modal OS permission flows and makes
	// a fresh install look hung. Windows has no equivalent request API, so retain
	// its diagnostic warnings.
	if (process.platform === "win32") {
		const cameraStatus = systemPreferences.getMediaAccessStatus("camera");
		const micStatus = systemPreferences.getMediaAccessStatus("microphone");
		if (cameraStatus !== "granted") {
			console.warn(
				`[permissions] Camera access is "${cameraStatus}" — webcam may not work. Check Windows Settings > Privacy > Camera.`,
			);
		}
		if (micStatus !== "granted") {
			console.warn(
				`[permissions] Microphone access is "${micStatus}" — mic recording may not work. Check Windows Settings > Privacy > Microphone.`,
			);
		}
	}

	ipcMain.on("hud-overlay-close", () => {
		const hud = getHudOverlayWindow();
		if (hud) {
			console.log("[main] Closing HUD window via hud-overlay-close");
			hud.close();
		}

		// If this was the last window (or we are in a state where we should quit), do it.
		// We use a small delay to allow window.close() to propagate.
		setTimeout(() => {
			const windows = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
			if (windows.length === 0 && !isAppQuitting) {
				console.log("[main] No windows left, quitting app");
				app.quit();
			}
		}, 100);
	});
	syncDockIcon();
	initializeDesktopPresence({
		refreshDockIcon: syncDockIcon,
		refreshEntryPoints: refreshTrayPresence,
		stopRecording: requestStopRecording,
		onRecordingOwnerLost: () => {
			desktopRecordingActive = false;
			setHudOverlayRecordingActive(false);
			setDesktopPresenceRecording(false);
		},
		stopIcon: getAppImage("rec-button.png").resize({ width: 16, height: 16 }),
	});
	setupApplicationMenu();
	await Promise.all([
		ensureRecordingsDir(),
		!VITE_DEV_SERVER_URL
			? ensurePackagedRendererServer(RENDERER_DIST).catch((error) => {
					console.warn(
						"[renderer-server] Failed to start packaged renderer server:",
						error,
					);
				})
			: Promise.resolve(),
		ensureMediaServer().catch((error) => {
			console.warn("[media-server] Failed to start media server:", error);
		}),
	]);

	registerIpcHandlers(
		() => {
			if (getOnboardingWindow()) focusOnboardingWindow();
			else createEditorWindowWrapper();
		},
		createSourceSelectorWindowWrapper,
		() => mainWindow,
		() => sourceSelectorWindow,
		(recording: boolean, sourceName: string) => {
			selectedSourceName = sourceName;
			setHudOverlayRecordingActive(recording);
			desktopRecordingActive = recording;
			setDesktopPresenceRecording(recording);
			if (recording) {
				reassertHudOverlayMouseState();
			} else if (pendingDocument) showPendingDocument();
			// Idle updates also follow cancelled starts and discarded recordings.
			// Only the explicit editor handoff should reveal/focus the editor.
		},
	);
	startupWindowsReady = true;
	if (process.platform !== "darwin") {
		void appLinks.listen(bringAppForward);
		app.on("browser-window-focus", () => void appLinks.markFocused());
	}

	if (pendingDocument) {
		showPendingDocument();
	} else if (IS_SMOKE_EXPORT || process.env.JSHOW_DEV_OPEN_RECORDING_INPUT) {
		await logSmokeExportGpuDiagnostics();
		if (IS_SMOKE_EXPORT) {
			const smokeSource =
				process.env.JSHOW_SMOKE_EXPORT_PROJECT ??
				process.env.JSHOW_SMOKE_EXPORT_INPUT ??
				"<missing input>";
			console.log(`[smoke-export] Starting editor smoke export for ${smokeSource}`);
		} else {
			console.log(
				`[dev-open-recording] Starting editor for ${process.env.JSHOW_DEV_OPEN_RECORDING_INPUT}`,
			);
		}
		createEditorWindowWrapper();
		return;
	}

	if (!getExistingEditorWindow() && !isCreatingEditorWindow && !mainWindow) createWindow();
	if (app.isPackaged && readAppSetting("jshow.checkUpdates") !== false)
		void checkForUpdates(false);

	// Resolve getDisplayMedia to the source chosen in jshow or the Linux portal.
	//
	// IMPORTANT: The callback must receive a plain { id, name } Video object.
	// Passing the full DesktopCapturerSource (with thumbnail, appIcon, etc.)
	// via an unsafe cast breaks Electron's internal cursor-constraint
	// propagation and causes cursor: 'never' from the renderer to be silently
	// ignored by the native capture pipeline.
	session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
		// Electron accepts null for denial, but its generated Streams type omits it.
		const respond = callback as (streams: Electron.Streams | null) => void;
		let video: Awaited<ReturnType<typeof resolveDisplayMediaSource>>;
		try {
			const frame = request.frame;
			const isLiveFrame = Boolean(frame && !frame.isDestroyed());
			const requestingWebContents =
				isLiveFrame && frame ? electronWebContents.fromFrame(frame) : undefined;
			const isHudMainFrame = Boolean(
				isLiveFrame &&
					requestingWebContents &&
					isHudWebContents(requestingWebContents) &&
					frame === requestingWebContents.mainFrame,
			);

			if (
				!shouldGrantDisplayCapture(
					{
						isTrustedCaptureWindow: isHudMainFrame,
						isMainFrame: Boolean(isLiveFrame && frame?.parent === null),
						currentDocumentUrl: isLiveFrame ? (frame?.url ?? "") : "",
						securityOrigin: request.securityOrigin,
						videoRequested: request.videoRequested,
					},
					getTrustedCaptureDocumentBaseUrls(),
				)
			) {
				respond(null);
				return;
			}

			// Browser and Linux portal capture starts as soon as this callback
			// resolves, before recording-state-changed is emitted.
			beginHudCaptureProtection();

			video = await resolveDisplayMediaSource({
				platform: process.platform,
				env: process.env,
				selectedSourceId: getSelectedSourceId(),
				getSources: () =>
					desktopCapturer.getSources({
						types: ["screen", "window"],
						thumbnailSize: { width: 0, height: 0 },
					}),
			});
		} catch (error) {
			console.error("setDisplayMediaRequestHandler error:", error);
			video = null;
		}
		respond(video ? { video } : null);
	});
});
