import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { hideWindow, watchWindowHide } from "./windowVisibility";

it.each([
	true,
	false,
])("cancels pending work once whether the OS emits hide or not (%s)", (emits) => {
	const win = Object.assign(new EventEmitter(), {
		hide: vi.fn(() => {
			if (emits) win.emit("hide");
		}),
	});
	const cancel = vi.fn();
	const removed = vi.fn();
	const window = win as unknown as Electron.BrowserWindow;
	watchWindowHide(window, removed)();
	watchWindowHide(window, cancel);
	hideWindow(window);
	expect(cancel).toHaveBeenCalledOnce();
	expect(removed).not.toHaveBeenCalled();
	expect(win.hide).toHaveBeenCalledOnce();
	expect(win.listenerCount("hide")).toBe(0);
});
