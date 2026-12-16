import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import { app } from "electron";
import { getMonitorHandles } from "../../monitorResolver";
import { getWindowsCaptureExePath } from "../../paths/binaries";
import {
	setNativeScreenRecordingActive,
	setWindowsCaptureOutputBuffer,
	setWindowsCapturePaused,
	setWindowsCaptureProcess,
	setWindowsCaptureStopRequested,
	setWindowsCaptureTargetPath,
	setWindowsCaptureTempPath,
	setWindowsMicAudioPath,
	setWindowsNativeCaptureActive,
	setWindowsOrphanedMicAudioPath,
	setWindowsSystemAudioPath,
	setWindowsWindowCaptureSize,
	windowsCaptureOutputBuffer,
	windowsCaptureProcess,
	windowsCaptureTargetPath,
	windowsMicAudioPath,
	windowsSystemAudioPath,
} from "../../state";
import { type NativeMacRecordingOptions, type SelectedSource } from "../../types";
import { getRecordingsDir, getScreen } from "../../utils";
import { resolveWindowsCaptureTarget } from "../../windowsCaptureSelection";
import { recordNativeCaptureDiagnostics } from "../diagnostics";
import { checkCaptureFiles, duringStartup, takeId, waitForRecorder } from "../startup";
import {
	attachWindowsCaptureLifecycle,
	isNativeWindowsCaptureAvailable,
	recoverNativeWindowsCaptureOutput,
	waitForWindowsCaptureStart,
} from "../windows";
import {
	shouldStartWindowsBrowserMicrophoneFallback,
	shouldUseWindowsBrowserMicrophoneFallback,
} from "../windowsFallbacks";
import type { RecordingHandlerContext } from "./handlerContext";

const WINDOW_UNAVAILABLE =
	"Selected window is no longer available. Please choose the window again.";
const MAX_CAPTURE_OUTPUT_LENGTH = 64 * 1024;

export async function startWindowsCapture(
	context: Pick<
		RecordingHandlerContext,
		| "recordingProcessGuard"
		| "windowsFinalizer"
		| "windowsInterruptedRecovery"
		| "ownerRecovery"
	>,
	source: SelectedSource,
	signal: AbortSignal,
	options?: NativeMacRecordingOptions,
) {
	const { recordingProcessGuard, windowsFinalizer, windowsInterruptedRecovery, ownerRecovery } =
		context;

	const windowsCaptureAvailable = await duringStartup(isNativeWindowsCaptureAvailable(), signal);
	if (signal.aborted) return { success: false, captureCancelled: true };
	if (!windowsCaptureAvailable) {
		return {
			success: false,
			message: "Native Windows capture is not available on this system.",
		};
	}

	if (windowsCaptureProcess) {
		return {
			success: false,
			message: "A native Windows screen recording is already active.",
		};
	}

	let prepared = false;
	let wcProc: ChildProcessWithoutNullStreams | null = null;
	let tempVideoPath: string | null = null;
	let tempSystemAudioPath: string | null = null;
	let tempMicPath: string | null = null;
	let captureOutput = "";
	try {
		const exePath = getWindowsCaptureExePath();
		const recordingsDir = await duringStartup(getRecordingsDir(), signal);
		if (signal.aborted) return { success: false, captureCancelled: true };
		const id = takeId();
		const outputPath = path.join(recordingsDir, `recording-${id}.mp4`);
		tempVideoPath = path.join(app.getPath("temp"), `jshow-native-${id}.mp4`);

		let systemAudioPath: string | null = null;
		let microphonePath: string | null = null;
		let orphanedMicAudioPath: string | null = null;

		const browserMicFallbackRequested = shouldStartWindowsBrowserMicrophoneFallback(options);
		const captureTarget = resolveWindowsCaptureTarget(
			source,
			getScreen().getAllDisplays(),
			getScreen().getPrimaryDisplay(),
		);
		const displayBounds = captureTarget.kind === "display" ? captureTarget.bounds : null;

		const config: Record<string, unknown> = {
			outputPath: tempVideoPath,
			fps: 60,
		};

		if (captureTarget.kind === "invalid-window") {
			return {
				success: false,
				windowUnavailable: true,
				message: WINDOW_UNAVAILABLE,
			};
		}

		if (captureTarget.kind === "invalid-area") {
			return {
				success: false,
				message: "Selected area is no longer available. Please choose the area again.",
			};
		}

		if (captureTarget.kind === "window") {
			config.windowHandle = captureTarget.windowHandle;
		} else if (captureTarget.region) {
			// Match the exact physical monitor origin in WGC. A nearest-monitor
			// fallback could record another screen after a display change.
			const { x, y } = getScreen().dipToScreenPoint({
				x: captureTarget.bounds.x,
				y: captureTarget.bounds.y,
			});
			config.displayX = x;
			config.displayY = y;
			config.regionX = captureTarget.region.x;
			config.regionY = captureTarget.region.y;
			config.regionWidth = captureTarget.region.width;
			config.regionHeight = captureTarget.region.height;
			config.regionMaxEdgeRounding = captureTarget.region.maxEdgeRounding;
		} else {
			// Windows Graphics Capture (WGC) requires a raw HMONITOR handle.
			// We attempt to resolve the handle by matching the physical coordinates of the target display.
			const monitors = await duringStartup(getMonitorHandles(), signal);
			if (signal.aborted) return { success: false, captureCancelled: true };
			const matchedMonitor = monitors.find(
				(monitor) =>
					monitor.x === Math.round(captureTarget.bounds.x) &&
					monitor.y === Math.round(captureTarget.bounds.y),
			);

			if (matchedMonitor) {
				config.displayId = matchedMonitor.handle;
			} else {
				// Fallback to coordinate-based matching if handle resolution fails
				config.displayId = captureTarget.displayId;
			}

			config.displayX = Math.round(captureTarget.bounds.x);
			config.displayY = Math.round(captureTarget.bounds.y);
			config.displayW = Math.round(captureTarget.bounds.width);
			config.displayH = Math.round(captureTarget.bounds.height);
		}

		if (options?.capturesSystemAudio) {
			systemAudioPath = path.join(recordingsDir, `recording-${id}.system.wav`);
			tempSystemAudioPath = path.join(app.getPath("temp"), `jshow-native-${id}.system.wav`);
			config.captureSystemAudio = true;
			config.audioOutputPath = tempSystemAudioPath;
		}

		if (options?.capturesMicrophone && !browserMicFallbackRequested) {
			microphonePath = path.join(recordingsDir, `recording-${id}.mic.wav`);
			tempMicPath = path.join(app.getPath("temp"), `jshow-native-${id}.mic.wav`);
			config.captureMic = true;
			config.micOutputPath = tempMicPath;
			if (options.microphoneDeviceId) {
				config.micDeviceId = options.microphoneDeviceId;
			}
			if (options.microphoneLabel) {
				config.micDeviceName = options.microphoneLabel;
			}
		} else if (browserMicFallbackRequested) config.captureMic = false;
		const destinations = await duringStartup(
			checkCaptureFiles([
				tempVideoPath,
				tempSystemAudioPath,
				tempMicPath,
				outputPath,
				systemAudioPath,
				microphonePath,
			]),
			signal,
		);
		if (signal.aborted) return { success: false, captureCancelled: true };

		const outputs = destinations.filter(
			(file) =>
				file === tempVideoPath || file === tempSystemAudioPath || file === tempMicPath,
		);
		prepared = true;
		windowsInterruptedRecovery.current = null;
		setWindowsOrphanedMicAudioPath(null);
		setWindowsSystemAudioPath(systemAudioPath);
		setWindowsMicAudioPath(microphonePath);
		recordNativeCaptureDiagnostics({
			backend: "windows-wgc",
			phase: "start",
			sourceId: source?.id ?? null,
			sourceType: source?.sourceType ?? "unknown",
			displayId: typeof config.displayId === "number" ? config.displayId : null,
			displayBounds,
			windowHandle: typeof config.windowHandle === "number" ? config.windowHandle : null,
			helperPath: exePath,
			outputPath,
			systemAudioPath,
			microphonePath,
		});

		setWindowsCaptureOutputBuffer("");
		setWindowsCaptureTargetPath(outputPath);
		setWindowsCaptureTempPath(tempVideoPath);
		setWindowsCaptureStopRequested(false);
		setWindowsCapturePaused(false);

		wcProc = recordingProcessGuard.track(
			spawn(exePath, [JSON.stringify(config)], {
				cwd: recordingsDir,
				stdio: ["pipe", "pipe", "pipe"],
				env: process.env,
			}),
		);
		setWindowsCaptureProcess(wcProc);
		attachWindowsCaptureLifecycle(wcProc, () => {
			const recovery = windowsFinalizer.recover(recoverNativeWindowsCaptureOutput);
			windowsInterruptedRecovery.current = recovery;
			void recovery.catch((error) =>
				console.error("Windows interrupted recording recovery failed:", error),
			);
			return recovery;
		});
		const ownerSession = ownerRecovery.sessionToken;
		wcProc.once("close", () => {
			if (ownerRecovery.sessionToken === ownerSession) ownerRecovery.captureExited();
		});

		// Keep complete lines from each pipe so interleaved chunks cannot hide a helper marker.
		for (const input of [wcProc.stdout, wcProc.stderr]) {
			const lines = createInterface({ input, crlfDelay: Infinity });
			lines.on("line", (line) => {
				captureOutput += `${line}\n`;
				if (captureOutput.length > MAX_CAPTURE_OUTPUT_LENGTH) {
					const boundary = captureOutput.indexOf(
						"\n",
						captureOutput.length - MAX_CAPTURE_OUTPUT_LENGTH,
					);
					captureOutput = captureOutput.slice(boundary + 1);
				}
				if (windowsCaptureProcess === wcProc) setWindowsCaptureOutputBuffer(captureOutput);
			});
			lines.on("error", (error) =>
				console.warn("Windows capture output pipe failed:", error),
			);
		}

		const captureStart = await waitForRecorder(
			wcProc,
			waitForWindowsCaptureStart(wcProc),
			signal,
			outputs,
		);
		const { captureSize } = captureStart;
		const systemAudioCaptureUnavailable =
			options?.capturesSystemAudio === true && captureStart.systemAudioCaptureUnavailable;
		if (systemAudioCaptureUnavailable) {
			systemAudioPath = null;
			setWindowsSystemAudioPath(null);
		}
		const microphoneFallbackRequired =
			browserMicFallbackRequested ||
			shouldUseWindowsBrowserMicrophoneFallback(captureOutput, options);
		if (microphoneFallbackRequired) {
			orphanedMicAudioPath = tempMicPath ?? microphonePath;
			setWindowsOrphanedMicAudioPath(orphanedMicAudioPath);
			microphonePath = null;
			setWindowsMicAudioPath(null);
		}
		setWindowsWindowCaptureSize(
			captureTarget.kind === "window" && source.id && captureSize
				? { sourceId: source.id, ...captureSize }
				: null,
		);
		setWindowsNativeCaptureActive(true);
		setNativeScreenRecordingActive(true);
		recordNativeCaptureDiagnostics({
			backend: "windows-wgc",
			phase: "start",
			sourceId: source?.id ?? null,
			sourceType: source?.sourceType ?? "unknown",
			displayId: typeof config.displayId === "number" ? config.displayId : null,
			displayBounds,
			windowHandle: typeof config.windowHandle === "number" ? config.windowHandle : null,
			helperPath: exePath,
			outputPath,
			systemAudioPath,
			microphonePath,
			processOutput: captureOutput.trim() || undefined,
		});
		return { success: true, microphoneFallbackRequired, systemAudioCaptureUnavailable };
	} catch (error) {
		if (!prepared)
			return signal.aborted
				? { success: false, captureCancelled: true }
				: {
						success: false,
						error: String(error),
						message: "Failed to prepare native Windows capture",
					};
		recordNativeCaptureDiagnostics({
			backend: "windows-wgc",
			phase: "start",
			sourceId: source?.id ?? null,
			sourceType: source?.sourceType ?? "unknown",
			helperPath: windowsCaptureTargetPath ? getWindowsCaptureExePath() : null,
			outputPath: windowsCaptureTargetPath,
			systemAudioPath: windowsSystemAudioPath,
			microphonePath: windowsMicAudioPath,
			processOutput: windowsCaptureOutputBuffer.trim() || undefined,
			helperExitCode: wcProc?.exitCode,
			helperSignal: wcProc?.signalCode,
			error: String(error),
		});
		if (!signal.aborted) console.error("Failed to start native Windows capture:", error);
		try {
			if (wcProc) wcProc.kill();
		} catch {
			/* ignore */
		}
		// Preserve potential partial output and its destinations. A kill request
		// does not close the writer; its lifecycle retains process ownership.
		setWindowsNativeCaptureActive(false);
		setNativeScreenRecordingActive(false);
		setWindowsOrphanedMicAudioPath(null);
		setWindowsCaptureStopRequested(false);
		setWindowsCapturePaused(false);
		if (signal.aborted) return { success: false, captureCancelled: true };
		if (/^ERROR: Invalid window handle \d+\r?$/m.test(captureOutput)) {
			return { success: false, windowUnavailable: true, message: WINDOW_UNAVAILABLE };
		}
		const regionError = captureOutput.match(/^WINDOW_REGION_UNAVAILABLE: ([^\r\n]+)\r?$/m);
		return {
			success: false,
			message: regionError?.[1] ?? "Failed to start native Windows capture",
			error: String(error),
		};
	}
}
