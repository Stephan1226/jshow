import { BrowserWindow } from "electron";

function broadcast(
	channel: "recording-state-changed" | "recording-interrupted",
	payload: Record<string, unknown>,
) {
	for (const win of BrowserWindow.getAllWindows()) {
		if (win.isDestroyed()) continue;
		// The HUD's WebContents is destroyed before BrowserWindow leaves
		// getAllWindows(). A closing recipient must not abort owner cleanup.
		const contents = win.webContents;
		if (!contents || contents.isDestroyed()) continue;
		try {
			contents.send(channel, payload);
		} catch (error) {
			if (!contents.isDestroyed() && !win.isDestroyed())
				console.warn("Unable to send recording notification", channel, error);
		}
	}
}

export function emitRecordingState(recording: boolean, sourceName: string) {
	broadcast("recording-state-changed", { recording, sourceName });
}

export function emitRecordingInterrupted(reason: string, message: string) {
	broadcast("recording-interrupted", { reason, message });
}
