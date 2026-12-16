import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { quitElectron } from "../scripts/fixtures/quit-electron.mjs";

function fixture({ code = 0, signal = null } = {}) {
	const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null });
	const exit = (code, signal) => {
		child.exitCode = code;
		child.signalCode = signal;
		child.emit("exit", code, signal);
	};
	child.kill = vi.fn((signal) => exit(null, signal));
	const app = { getPath: () => "/test-profile", quit: vi.fn(() => exit(code, signal)) };
	const ipcMain = { emit: vi.fn() };
	const instance = {
		process: () => child,
		evaluate: async (fn, args) => fn({ app, ipcMain }, args),
	};
	return { app, child, instance, ipcMain };
}
it("quits outside the inspector callback and skips the save prompt only for disposable work", async () => {
	const { app, instance, ipcMain } = fixture();
	const done = quitElectron(instance, "/test-profile", { discardScratch: true });
	expect(app.quit).not.toHaveBeenCalled();
	expect(ipcMain.emit).not.toHaveBeenCalled();
	await done;
	expect(ipcMain.emit).toHaveBeenCalledExactlyOnceWith("set-has-unsaved-changes", {}, false);
	expect(app.quit).toHaveBeenCalledOnce();
});
it("reports an abnormal exit instead of passing on a lost debugger connection", async () => {
	const { instance, ipcMain } = fixture({ code: null, signal: "SIGSEGV" });
	await expect(quitElectron(instance, "/test-profile")).rejects.toThrow("SIGSEGV");
	expect(ipcMain.emit).not.toHaveBeenCalled();
});
it("does not clear unsaved state in a mismatched profile", async () => {
	const { instance, ipcMain } = fixture();
	await expect(
		quitElectron(instance, "/wrong-profile", { discardScratch: true, timeout: 25 }),
	).rejects.toThrow("Unexpected test profile");
	expect(ipcMain.emit).not.toHaveBeenCalled();
});
it("preserves the termination signal and the earlier inspector error", async () => {
	const { instance, app } = fixture({ code: null, signal: "SIGSEGV" });
	const cause = new Error("Inspector disconnected");
	instance.evaluate = async () => {
		setImmediate(() => app.quit());
		throw cause;
	};
	await expect(quitElectron(instance, "/test-profile")).rejects.toMatchObject({
		message: expect.stringContaining("SIGSEGV"),
		cause,
	});
});
