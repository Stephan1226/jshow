import { ipcMain } from "electron";
import { quitSignal } from "../../../appLifecycle";
import { isTrustedRenderer } from "../../../trustedRenderer";
import { beginHudCaptureProtection } from "../../../windows";
import { bringSelectedWindowForward } from "../../register/sources";
import { type NativeMacRecordingOptions, type SelectedSource } from "../../types";
import {
	isLinuxPortalCaptureEnabled,
	LinuxPortalSelectionCancelled,
	startLinuxPortalCapture,
} from "../linuxPortal";
import { duringStartup } from "../startup";
import type { RecordingHandlerContext } from "./handlerContext";
import { startMacCapture } from "./startMacCapture";
import { startWindowsCapture } from "./startWindowsCapture";
export function registerNativeStart(context: RecordingHandlerContext) {
	const { recordingProcessGuard, ownerRecovery } = context;
	ipcMain.handle(
		"start-native-screen-recording",
		(
			event: Electron.IpcMainInvokeEvent,
			source: SelectedSource,
			options?: NativeMacRecordingOptions,
		) => {
			if (!isTrustedRenderer(event)) throw new Error("Untrusted recording caller");
			const startup = context.sessionLock.startupSignal(event.sender.id);
			const quit = startup ? AbortSignal.any([quitSignal(), startup]) : quitSignal();
			if (quit.aborted) return { success: false, captureCancelled: true };
			return ownerRecovery.start(event.sender, async (owner) => {
				const signal = AbortSignal.any([quit, owner]);
				try {
					const result = await startNativeCapture(event, signal, source, options);
					return signal.aborted && !result.success
						? { success: false, captureCancelled: true }
						: result;
				} catch (error) {
					if (signal.aborted) return { success: false, captureCancelled: true };
					throw error;
				}
			});
		},
	);
	const startNativeCapture = recordingProcessGuard.wrap(
		async (
			event: Electron.IpcMainInvokeEvent,
			signal: AbortSignal,
			source: SelectedSource,
			options?: NativeMacRecordingOptions,
		) => {
			if (signal.aborted) return { success: false, captureCancelled: true };
			beginHudCaptureProtection();
			if (process.platform === "win32") {
				return await startWindowsCapture(context, source, signal, options);
			}
			const visibleWindowBounds = source.id?.startsWith("window:")
				? await duringStartup(bringSelectedWindowForward(source, signal), signal)
				: null;
			if (signal.aborted) return { success: false, captureCancelled: true };
			if (process.platform === "linux" && isLinuxPortalCaptureEnabled()) {
				const capturesSystemAudio = options?.capturesSystemAudio;
				if (capturesSystemAudio !== undefined && typeof capturesSystemAudio !== "boolean") {
					return {
						success: false,
						message: "Invalid capturesSystemAudio option for Linux portal capture",
					};
				}
				const ownerSession = ownerRecovery.sessionToken;
				try {
					await startLinuxPortalCapture({
						signal,
						systemAudio: capturesSystemAudio === true,
						...(options?.startLinuxCapturePaused === true ? { startPaused: true } : {}),
						trackProcess: (child) => recordingProcessGuard.track(child),
						onUnexpectedExit: () => {
							if (
								ownerRecovery.sessionToken === ownerSession &&
								!event.sender.isDestroyed()
							) {
								event.sender.send("recording-interrupted", {
									reason: "capture-failed",
									message:
										"Wayland screen capture was interrupted. jshow will try to recover the recording.",
								});
							}
						},
					});
					return {
						success: true,
						microphoneFallbackRequired: Boolean(options?.capturesMicrophone),
					};
				} catch (error) {
					if (signal.aborted || error instanceof LinuxPortalSelectionCancelled) {
						return { success: false, captureCancelled: true };
					}
					return {
						success: false,
						message: "Failed to start Linux portal capture",
						error: String(error),
					};
				}
			}
			return await startMacCapture(
				context,
				source,
				options,
				visibleWindowBounds,
				signal,
				event.sender,
			);
		},
	);
}
