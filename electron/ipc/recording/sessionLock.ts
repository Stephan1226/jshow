import type { BrowserWindow, WebContents } from "electron";
import { watchWindowHide } from "../../windowVisibility";

type Owner = Pick<WebContents, "id" | "on" | "removeListener">;
type Release = () => void;

/** One recording per main process; separate app instances record independently. */
export class RecordingSessionLock {
	private ownerId: number | null = null;
	private holds = 0;
	private renderer: {
		owner: Owner;
		token: string;
		release: Release;
		active: boolean;
		startup: AbortController;
		unwatch: Release;
	} | null = null;
	constructor(private onOwnerLost: () => void) {}
	isOwnedBy(ownerId: number) {
		return this.ownerId === ownerId;
	}

	acquire(ownerId: number): Release | null {
		if (this.ownerId !== null && this.ownerId !== ownerId) return null;
		this.ownerId = ownerId;
		this.holds++;
		let released = false;
		return () => {
			if (released) return;
			released = true;
			if (--this.holds === 0) {
				this.ownerId = null;
			}
		};
	}
	reserve(
		owner: Owner,
		token = "",
		window?: Pick<BrowserWindow, "on" | "removeListener"> | null,
		notifyHidden?: () => void,
	): boolean {
		if (this.renderer) return false;
		const release = this.acquire(owner.id);
		if (!release) return false;
		const gone = () => {
			this.clearRenderer();
			// Native capture owns another hold and performs its own save/recovery.
			if (this.holds === 0) this.onOwnerLost();
		};
		const hide = () => {
			if (!this.isPending(owner.id, token)) return;
			this.cancelStartup(owner.id, token);
			notifyHidden?.();
		};
		const unwatchHide = watchWindowHide(window, hide);
		owner.on("destroyed", gone);
		owner.on("render-process-gone", gone);
		owner.on("did-navigate", gone);
		this.renderer = {
			owner,
			token,
			release,
			active: false,
			startup: new AbortController(),
			unwatch: () => {
				unwatchHide();
				owner.removeListener("destroyed", gone);
				owner.removeListener("render-process-gone", gone);
				owner.removeListener("did-navigate", gone);
			},
		};
		return true;
	}
	startupSignal(ownerId: number) {
		const current = this.renderer;
		return current?.owner.id === ownerId && !current.active
			? current.startup.signal
			: undefined;
	}
	isPending(ownerId: number, token: string) {
		const current = this.renderer;
		return current?.owner.id === ownerId && current.token === token && !current.active;
	}
	cancelStartup(ownerId: number, token: string) {
		if (this.isPending(ownerId, token)) this.renderer?.startup.abort();
	}
	setRecording(ownerId: number | undefined, active: boolean) {
		if (ownerId === undefined && !active) {
			this.clearRenderer();
			return;
		}
		if (!this.renderer || this.renderer.owner.id !== ownerId) return;
		this.renderer.active = active;
		if (!active) this.clearRenderer();
	}
	finishStartup(ownerId: number, token = "") {
		if (
			this.renderer?.owner.id === ownerId &&
			this.renderer.token === token &&
			!this.renderer.active
		)
			this.clearRenderer();
	}
	private clearRenderer() {
		const renderer = this.renderer;
		this.renderer = null;
		if (renderer && !renderer.active) renderer.startup.abort();
		renderer?.unwatch();
		renderer?.release();
	}
}
