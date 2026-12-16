import { randomUUID } from "node:crypto";
import { BrowserWindow, dialog, ipcMain, shell } from "electron";
import { isAppQuitting, quitSignal } from "../../appLifecycle";
import { isTrustedRenderer } from "../../trustedRenderer";
import { watchWindowHide } from "../../windowVisibility";
import { discardRecordingFiles } from "../recording/discardFiles";
import { registerCursorHandlers } from "../recording/handlers/cursorHandlers";
import { registerFfmpegHandlers } from "../recording/handlers/ffmpegHandlers";
import { registerMicrophoneSidecar } from "../recording/handlers/microphoneSidecar";
import { registerNativeControls } from "../recording/handlers/nativeControls";
import { registerNativeStart } from "../recording/handlers/nativeStart";
import { registerRecordingFiles } from "../recording/handlers/recordingFiles";
import {
	applyRecordingState,
	beginWindowsRecordingCursorCapture,
} from "../recording/handlers/recordingState";
import { stopNativeCapture } from "../recording/handlers/stopNativeCapture";
import { performWindowsMux } from "../recording/handlers/windowsMux";
import { RecordingOwnerRecovery } from "../recording/ownerRecovery";
import { RecordingProcessGuard } from "../recording/processGuard";
import { RecordingSessionLock } from "../recording/sessionLock";
import { WindowsRecordingFinalizer } from "../recording/windowsFinalizer";
import { setWindowsPendingVideoPath, windowsPendingVideoPath } from "../state";

export function registerRecordingHandlers(
	onRecordingStateChange?: (recording: boolean, sourceName: string) => void,
) {
	const sessionLock = new RecordingSessionLock(() => setRecordingState(false));

	const recordingProcessGuard = new RecordingProcessGuard((args) =>
		sessionLock.acquire((args[0] as Electron.IpcMainInvokeEvent).sender.id),
	);

	ipcMain.handle("reserve-recording-session", (event) => {
		if (!isTrustedRenderer(event)) throw new Error("Untrusted recording caller");
		const owner = event.sender;
		const window = BrowserWindow.fromWebContents(owner);
		const quit = quitSignal();
		const token = randomUUID();
		let replaced = false;
		const reserve = () => ({
			success:
				!quit.aborted &&
				!replaced &&
				!owner.isDestroyed() &&
				(!window || (!window.isDestroyed() && window.isVisible())) &&
				sessionLock.reserve(owner, token, window, () => {
					if (!owner.isDestroyed()) owner.send("recording-startup-hidden", token);
				}),
			token,
			message: "Another recording session is already starting or active.",
		});
		const recovering = ownerRecovery.pendingRecovery;
		if (!recovering) return reserve();
		// The previous document may still be closing its writer. Do not
		// install a new reservation until its reset has run.
		const gone = () => {
			replaced = true;
		};
		const navigation = (
			event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
		) => {
			if (event.isMainFrame && !event.isSameDocument) gone();
		};
		owner.on("did-start-navigation", navigation);
		owner.once("render-process-gone", gone);
		const unwatchHide = watchWindowHide(window, gone);
		return recovering
			.finally(() => {
				owner.removeListener("did-start-navigation", navigation);
				owner.removeListener("render-process-gone", gone);
				unwatchHide();
			})
			.then(reserve);
	});

	ipcMain.on("cancel-recording-startup", (event, token: unknown) => {
		if (isTrustedRenderer(event) && typeof token === "string")
			sessionLock.cancelStartup(event.sender.id, token);
	});
	ipcMain.on("recording-startup-finished", (event, token: unknown) => {
		if (isTrustedRenderer(event) && typeof token === "string") {
			sessionLock.finishStartup(event.sender.id, token);
		}
	});

	const windowsFinalizer = new WindowsRecordingFinalizer(
		() => Boolean(windowsPendingVideoPath),
		performWindowsMux,
	);

	const windowsInterruptedRecovery = {
		current: null as ReturnType<WindowsRecordingFinalizer["recover"]> | null,
	};

	const ownerRecovery = new RecordingOwnerRecovery({
		stop: stopNativeCapture,
		needsFinish: () => process.platform === "win32" && windowsFinalizer.needsFinish,
		finish: async (result) =>
			process.platform === "win32" && windowsFinalizer.needsFinish
				? await windowsFinalizer.run()
				: result,
		discard: async (videoPath) => {
			setWindowsPendingVideoPath(null);
			await discardRecordingFiles(videoPath);
		},
		reset: () => setRecordingState(false),
		report: async (result) => {
			const response = await dialog.showMessageBox({
				type: result.success ? "warning" : "error",
				title: "Recording interrupted",
				message: result.success
					? "The recording controls closed unexpectedly. Your recording was saved."
					: "The recording controls closed unexpectedly and recording recovery failed.",
				detail: result.path || result.error || result.message,
				buttons: result.path ? ["OK", "Show in Folder"] : ["OK"],
			});
			if (response.response === 1 && result.path) shell.showItemInFolder(result.path);
		},
	});
	const context = {
		sessionLock,
		recordingProcessGuard,
		windowsFinalizer,
		windowsInterruptedRecovery,
		ownerRecovery,
		setRecordingState,
	};
	registerNativeStart(context);
	registerNativeControls(context);
	registerFfmpegHandlers(context);
	registerMicrophoneSidecar();
	registerRecordingFiles();
	ipcMain.handle("begin-windows-recording-cursor-capture", (event) => {
		if (!isTrustedRenderer(event) || !sessionLock.isOwnedBy(event.sender.id)) {
			throw new Error("Invalid recording cursor capture caller");
		}
		if (!isAppQuitting) beginWindowsRecordingCursorCapture();
	});
	ipcMain.handle("set-recording-state", (event, recording: boolean, startedAtMs?: unknown) => {
		if (!isTrustedRenderer(event) || typeof recording !== "boolean")
			throw new Error("Invalid recording state caller");
		if (recording && isAppQuitting) return;
		setRecordingState(
			recording,
			event.sender.id,
			typeof startedAtMs === "number" ? startedAtMs : undefined,
		);
	});
	registerCursorHandlers();
	return sessionLock;
	function setRecordingState(recording: boolean, ownerId?: number, startedAtMs?: number) {
		applyRecordingState(context, recording, ownerId, onRecordingStateChange, startedAtMs);
	}
}
