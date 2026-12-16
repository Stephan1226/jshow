import type { BrowserWindow } from "electron";

type ObservedWindow = Pick<BrowserWindow, "on" | "removeListener">;
const pending = new WeakMap<ObservedWindow, Set<() => void>>();

// Some macOS panels become invisible without emitting Electron's "hide"
// event. Deliver explicit hide requests synchronously, and still handle
// native hide events. Each pending operation is canceled at most once.
export function watchWindowHide(window: ObservedWindow | null | undefined, cancel: () => void) {
	if (!window) return () => undefined;
	const callbacks = pending.get(window) ?? new Set();
	pending.set(window, callbacks);
	const remove = () => {
		window.removeListener("hide", fire);
		callbacks.delete(fire);
	};
	const fire = () => {
		remove();
		cancel();
	};
	callbacks.add(fire);
	window.on("hide", fire);
	return remove;
}

export function hideWindow(
	window: Pick<BrowserWindow, "on" | "removeListener" | "hide"> | null | undefined,
) {
	if (!window) return;
	pending.get(window)?.forEach((fire) => fire());
	window.hide();
}
