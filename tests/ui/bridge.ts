import type { Page } from "@playwright/test";
import packageJson from "../../package.json" with { type: "json" };

declare global {
	interface Window {
		__jshowTestBridgeReady?: boolean;
		__jshowTestBridgeOverrides?: (() => void)[];
	}
}
export async function installDesktopBridge(page: Page, videoFixture = "preview.mp4") {
	await page.addInitScript(
		({ videoFixture, version }) => {
			let applicationPreferences = {
				success: true,
				showInDock: true,
				hideWhileRecording: false,
				launchAtLogin: false,
				launchAtLoginSupported: true,
				platform: "darwin",
			};
			const success = async () => ({ success: true });
			const subscribe = () => () => undefined;
			const folderKey = "jshow.project-folders.v1";
			const nativeFolderKey = "test-native-project-folders";
			const getAppSetting = (key: string) => {
				if (key === "jshow.checkUpdates" || key === "jshow.customFonts.v1")
					return JSON.parse(sessionStorage.getItem(key) ?? "null");
				if (key === folderKey)
					return JSON.parse(sessionStorage.getItem(nativeFolderKey) || "null");
				if (key !== "jshow.editor.preferences.v2") return null;

				const defaultPreferences = { autoApplyFreshRecordingAutoZooms: false };
				try {
					const stored = localStorage.getItem(key);
					const preferences: unknown = stored ? JSON.parse(stored) : null;
					if (
						preferences &&
						typeof preferences === "object" &&
						!Array.isArray(preferences)
					) {
						return { ...defaultPreferences, ...preferences };
					}
				} catch {
					// Unreadable fixture settings fall back to the test defaults.
				}
				return defaultPreferences;
			};
			const source = {
				id: "screen:1:0",
				name: "Built-in Display",
				thumbnail: "",
				display_id: "1",
			};
			Object.assign(window, {
				electronAPI: {
					getAppSetting,
					getAppSettingWithStatus: (key: string) => {
						const value = getAppSetting(key);
						return { success: true, found: value !== null, value };
					},
					reserveRecordingSession: async () => ({
						success: true,
						message: "",
						token: "ui-recording-reservation",
					}),
					onRecordingStartupHidden: () => () => undefined,
					cancelRecordingStartup: (_token: string) => undefined,
					releaseRecordingStartup: (_token: string) => undefined,
					setRecordingState: async (_recording: boolean) => undefined,
					finishRecordingStartup: async () => undefined,
					showProjectDashboard: async () => {
						document.documentElement.dataset.dashboardOpened = "true";
					},
					chooseRecordingsDirectory: async () => ({
						success: true,
						path: "/new-recordings",
						canceled: false,
					}),
					setHudOverlayCaptureProtection: async (enabled: boolean) => {
						document.documentElement.dataset.hideHud = String(enabled);
						return { success: true, enabled };
					},
					setRecordingsRemoved: async () => ({ success: true, value: null }),
					getRecordingThumbnail: async () => ({
						success: false,
						error: "Unavailable",
					}),
					setAppSetting: (key: string, value: unknown) => {
						if (key === "jshow.checkUpdates" || key === "jshow.customFonts.v1")
							sessionStorage.setItem(key, JSON.stringify(value));
						if (key === folderKey)
							sessionStorage.setItem(nativeFolderKey, JSON.stringify(value));
						return true;
					},
					getApplicationPreferences: async () => applicationPreferences,
					setApplicationPreferences: async (
						patch: Partial<typeof applicationPreferences>,
					) => {
						applicationPreferences = { ...applicationPreferences, ...patch };
						return applicationPreferences;
					},
					showRecordingPermissions: async () => {
						document.documentElement.dataset.permissionsOpened = "true";
					},
					onRecordingPermissionsRequested: subscribe,
					showOnboardingWindow: async () => false,
					closeOnboardingWindow: async () => {
						document.documentElement.dataset.onboardingClosed = "true";
						return true;
					},
					openScreenRecordingPreferences: success,
					openAccessibilityPreferences: success,
					preloadPermissionAccessories: async () => undefined,
					requestRecordingPermissionPrompt: success,
					getScreenRecordingPermissionStatus: async () => ({
						success: true,
						status: "granted",
					}),
					getAccessibilityPermissionStatus: async () => ({
						success: true,
						trusted: true,
					}),
					getPlatform: async () => "darwin",
					getWindowChrome: async () => ({ trafficLightsVisible: true }),
					onWindowChromeChanged: (
						callback: (chrome: { trafficLightsVisible: boolean }) => void,
					) => {
						const listener = (event: Event) => callback((event as CustomEvent).detail);
						window.addEventListener("test-window-chrome", listener);
						return () => window.removeEventListener("test-window-chrome", listener);
					},
					getAppVersion: async () => version,
					getProjectsDirectory: async () => ({
						success: true,
						path: "/projects",
					}),
					openProjectsDirectory: success,
					openRecordingsFolder: success,
					openExternalUrl: success,
					getMediaPermissionStatus: async () => ({
						success: true,
						microphone: "not-determined",
						camera: "denied",
					}),
					openMediaPermissionPreferences: success,
					checkForAppUpdates: success,
					getProjectPreview: async () => ({
						success: false,
						error: "Preview unavailable",
					}),
					loadCurrentProjectFile: async () => ({ success: false }),
					createProjectFile: async () => {
						document.documentElement.dataset.projectCreates = String(
							Number(document.documentElement.dataset.projectCreates || 0) + 1,
						);
						return {
							success: true,
							path: "/projects/Untitled Project.jshow",
							projectId: "test-project",
						};
					},
					saveProjectFile: async (
						_data: unknown,
						_name: string,
						projectPath: string,
						thumbnail?: string,
					) => {
						document.documentElement.dataset.projectSaves = String(
							Number(document.documentElement.dataset.projectSaves || 0) + 1,
						);
						if (thumbnail)
							document.documentElement.dataset.savedThumbnail = thumbnail.slice(
								0,
								22,
							);
						return {
							success: true,
							path: projectPath,
							projectId: "test-project",
						};
					},
					showRecordingHud: async () => {
						document.documentElement.dataset.hudOpened = "true";
					},
					trashProjectFiles: async (paths: string[]) => ({
						success: true,
						deleted: paths,
						errors: [],
					}),
					getCurrentRecordingSession: async () => ({
						success: true,
						session: null,
					}),
					getCurrentVideoPath: async () => ({
						success: true,
						path: `${location.origin}/tests/ui/fixtures/${videoFixture}`,
					}),
					getCursorTelemetry: async () => ({ success: true, samples: [] }),
					getVideoAudioFallbackPaths: async () => ({
						success: true,
						paths: [],
					}),
					getWhisperSmallModelStatus: async () => ({
						success: true,
						exists: false,
					}),
					getCaptionAudioStatus: async () => "unknown",
					getCaptionModelStatus: async () => ({
						success: true,
						exists: false,
						path: null,
					}),
					onCaptionModelDownloadProgress: subscribe,
					getParakeetModelStatus: async () => ({
						success: true,
						exists: false,
					}),
					listProjectFiles: async () => ({
						success: true,
						projects: [],
						entries: [],
					}),
					setCurrentVideoPath: success,
					finishRecordingImport: success,
					setCurrentRecordingSession: success,
					setHasUnsavedChanges: success,
					onProjectThumbnailReady: subscribe,
					onMenuSaveProject: subscribe,
					onMenuSaveProjectAs: subscribe,
					onMenuLoadProject: subscribe,
					onRequestSaveBeforeClose: subscribe,
					onRecordingSessionChanged: subscribe,
					onWhisperSmallModelDownloadProgress: subscribe,
					onParakeetModelDownloadProgress: subscribe,
					getSelectedSource: async () => source,
					getSources: async () => [source],
					selectSource: success,
					onSelectedSourceChanged: subscribe,
					getRecordingsDirectory: async () => ({
						success: true,
						path: "/recordings",
					}),
					getHudOverlayMousePassthroughSupported: async () => ({
						success: true,
						supported: true,
					}),
					getHudOverlayCaptureProtection: async () => ({
						success: true,
						enabled: false,
						supported: true,
					}),
					getRecordingAudioLabConfig: async () => ({
						success: true,
						enabled: false,
					}),
					getCountdownDelay: async () => ({ success: true, delay: 3 }),
					setCountdownDelay: success,
					getRecordingPreferences: async () => ({
						success: true,
						microphoneEnabled: false,
						webcamEnabled: false,
						systemAudioEnabled: true,
					}),
					setRecordingPreferences: success,
					onStopRecordingFromTray: subscribe,
					onRecordingStateChanged: subscribe,
					onRecordingInterrupted: subscribe,
					hudOverlayRendererReady: success,
					hudOverlaySetIgnoreMouse: success,
					hudOverlaySetWebcamPreviewVisible: success,
					getEditorMode: async () => false,
					onEditorModeChanged: subscribe,
					getActiveCountdown: async () => ({ success: true, seconds: 3 }),
					onCountdownTick: subscribe,
					cancelCountdown: async () => {
						document.documentElement.dataset.countdownCancelled = "true";
						return { success: true };
					},
					// Earlier init scripts may have installed only partial overrides.
					...(window.electronAPI as Partial<Window["electronAPI"]> | undefined),
				},
			});
			const overrides = window.__jshowTestBridgeOverrides ?? [];
			window.__jshowTestBridgeOverrides = [];
			window.__jshowTestBridgeReady = true;
			for (const applyOverride of overrides) applyOverride();
		},
		{ videoFixture, version: packageJson.version },
	);
}

/** Overrides can run before or after bridge defaults; Playwright does not order init scripts. */
export async function installDesktopBridgeOverrides<T = undefined>(
	page: Page,
	setup: (arg: T) => void,
	arg?: T,
) {
	await page.addInitScript({
		content: `(() => {
			const applyOverride = () => (${setup.toString()})(${JSON.stringify(arg) ?? "undefined"});
			if (window.__jshowTestBridgeReady) applyOverride();
			else (window.__jshowTestBridgeOverrides ??= []).push(applyOverride);
		})();`,
	});
}
