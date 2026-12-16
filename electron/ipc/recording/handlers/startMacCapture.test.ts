import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	nativeCaptureProcess,
	nativeCaptureTargetPath,
	nativeScreenRecordingActive,
} from "../../state";
import { startMacCapture } from "./startMacCapture";

const mocks = vi.hoisted(() => ({
	directory: "",
	parent: { isDestroyed: () => false },
	spawn: vi.fn(),
	wait: vi.fn(),
	dialog: vi.fn(),
	open: vi.fn(),
	kill: vi.fn(),
}));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("electron", () => ({
	app: { getName: () => "jshow" },
	BrowserWindow: { fromWebContents: () => mocks.parent },
	desktopCapturer: { getSources: async () => [] },
	dialog: { showMessageBox: mocks.dialog },
	shell: { openExternal: mocks.open },
	systemPreferences: { getMediaAccessStatus: () => "granted" },
}));
vi.mock("../../../nativeI18n", () => ({ nativeT: (s: string) => s }));
vi.mock("../../../windows", () => ({ getHudOverlayCaptureProtectionEnabled: () => true }));
vi.mock("../../constants", () => ({ ALLOW_JSHOW_WINDOW_CAPTURE: false }));
vi.mock("../../paths/binaries", () => ({ ensureNativeCaptureHelperBinary: async () => "fixture" }));
vi.mock("../../utils", () => ({
	getRecordingsDir: async () => mocks.directory,
	getMacPrivacySettingsUrl: (permission: string) => permission,
	parseWindowId: () => null,
}));
vi.mock("../diagnostics", () => ({}));
vi.mock("../mac", () => ({
	attachNativeCaptureLifecycle: vi.fn(),
	waitForNativeCaptureStart: mocks.wait,
}));
vi.mock("./nativeCaptureSupport", () => ({ normalizeDesktopSourceName: (s: string) => s }));
const platform = process.platform;
function start(signal: AbortSignal) {
	return startMacCapture(
		{
			recordingProcessGuard: { track: (child: unknown) => child },
			ownerRecovery: { captureExited: vi.fn() },
		} as unknown as Parameters<typeof startMacCapture>[0],
		{ id: "screen:1:0", name: "Test", display_id: "1" },
		{ capturesMicrophone: true },
		null,
		signal,
		{ isDestroyed: () => false } as Electron.WebContents,
	);
}
beforeEach(async () => {
	mocks.directory = await fs.mkdtemp(path.join(os.tmpdir(), "jshow-capture-start-"));
	vi.resetAllMocks();
	Object.defineProperty(process, "platform", { value: "darwin" });
	mocks.spawn.mockImplementation(() =>
		Object.assign(new EventEmitter(), {
			stdout: new EventEmitter(),
			stderr: new EventEmitter(),
			exitCode: null,
			signalCode: null,
			kill: mocks.kill.mockImplementation(function (
				this: EventEmitter & { signalCode: string },
			) {
				this.signalCode = "SIGTERM";
				queueMicrotask(() => this.emit("close", null, "SIGTERM"));
				return true;
			}),
		}),
	);
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
	await fs.rm(mocks.directory, { recursive: true, force: true });
	vi.restoreAllMocks();
	Object.defineProperty(process, "platform", { value: platform });
});
it.each([
	"SCREEN_RECORDING_PERMISSION_DENIED",
	"MICROPHONE_PERMISSION_DENIED",
])("suppresses a stale %s dialog and cleans up", async (code) => {
	const controller = new AbortController();
	mocks.wait.mockImplementation(async () => {
		controller.abort();
		throw new Error(code);
	});
	await expect(start(controller.signal)).resolves.toEqual({
		success: false,
		captureCancelled: true,
	});
	expect(mocks.dialog).not.toHaveBeenCalled();
	expect(mocks.open).not.toHaveBeenCalled();
	expect(mocks.kill).toHaveBeenCalledOnce();
	expect(nativeCaptureProcess).toBeNull();
	expect(nativeCaptureTargetPath).toBeNull();
	expect(nativeScreenRecordingActive).toBe(false);
});
it.each([
	"screen",
	"microphone",
])("still offers %s permission help to the active HUD", async (permission) => {
	mocks.wait.mockRejectedValue(
		new Error(permission === "screen" ? "declined TCC" : "MICROPHONE_PERMISSION_DENIED"),
	);
	mocks.dialog.mockResolvedValue({ response: 0 });
	await expect(start(new AbortController().signal)).resolves.toMatchObject({
		userNotified: true,
		success: false,
	});
	expect(mocks.open).toHaveBeenCalledExactlyOnceWith(permission);
	expect(mocks.kill).toHaveBeenCalledOnce();
	expect(nativeCaptureProcess).toBeNull();
});
it("always releases the helper when the permission prompt itself fails", async () => {
	mocks.wait.mockRejectedValue(new Error("declined TCC"));
	mocks.dialog.mockRejectedValue(new Error("Dialog unavailable"));
	await expect(start(new AbortController().signal)).rejects.toThrow("Dialog unavailable");
	expect(mocks.kill).toHaveBeenCalledOnce();
	expect(nativeCaptureProcess).toBeNull();
});

it("binds a pending permission sheet to its parent and ignores its answer after cancellation", async () => {
	const controller = new AbortController();
	mocks.wait.mockRejectedValue(new Error("declined TCC"));
	mocks.dialog.mockImplementation(async (parent, options) => {
		expect(parent).toBe(mocks.parent);
		expect(options.signal).toBe(controller.signal);
		controller.abort();
		return { response: 0 };
	});
	await expect(start(controller.signal)).resolves.toEqual({
		success: false,
		captureCancelled: true,
	});
	expect(mocks.open).not.toHaveBeenCalled();
	expect(nativeCaptureProcess).toBeNull();
});
