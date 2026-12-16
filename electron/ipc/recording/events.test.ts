import { describe, expect, it, vi } from "vitest";
import { emitRecordingInterrupted, emitRecordingState } from "./events";

const windows = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ BrowserWindow: { getAllWindows: windows } }));

describe("recording notifications during HUD teardown", () => {
	it("skips dead windows, survives teardown during send and still reaches the editor", () => {
		const send = vi.fn();
		const delivered = vi.fn();
		let closed = false;
		const hud = {
			isDestroyed: () => false,
			webContents: {
				isDestroyed: () => closed,
				send: vi.fn(() => {
					closed = true;
					throw new TypeError("Object has been destroyed");
				}),
			},
		};
		windows.mockReturnValue([
			{
				isDestroyed: () => true,
				get webContents() {
					throw new Error("dead window accessed");
				},
			},
			{ isDestroyed: () => false, webContents: null },
			{ isDestroyed: () => false, webContents: { isDestroyed: () => true, send } },
			hud,
			{
				isDestroyed: () => false,
				webContents: { isDestroyed: () => false, send: delivered },
			},
		]);
		emitRecordingState(false, "Screen");
		emitRecordingInterrupted("stopped", "Recording stopped");
		expect(send).not.toHaveBeenCalled();
		expect(hud.webContents.send).toHaveBeenCalledOnce();
		expect(delivered.mock.calls).toEqual([
			["recording-state-changed", { recording: false, sourceName: "Screen" }],
			["recording-interrupted", { reason: "stopped", message: "Recording stopped" }],
		]);
	});
});
