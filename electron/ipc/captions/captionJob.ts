/** Caption generation is single-owner across all editor windows. The native
 * decoder cannot be torn down while a callback is pending in Node-API. */
export class CaptionJob {
	private active?: { controller: AbortController; finished: Promise<void> };
	private closing = false;

	get busy() {
		return this.closing || !!this.active;
	}

	async run<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
		if (this.busy) throw new Error("Caption generation is unavailable");
		const controller = new AbortController();
		let finish!: () => void;
		const finished = new Promise<void>((resolve) => {
			finish = resolve;
		});
		this.active = { controller, finished };
		try {
			return await work(controller.signal);
		} finally {
			this.active = undefined;
			finish();
		}
	}

	// An activation can supersede a pending quit after the final
	// native callback and file cleanup, never during a running job.
	resume() {
		if (this.active) throw new Error("Wait for caption cleanup before reopening");
		this.closing = false;
	}

	// Called only at will-quit, after any unsaved-document prompt.
	shutdown() {
		this.closing = true;
		const current = this.active;
		current?.controller.abort();
		return current?.finished;
	}
}

export const captionJob = new CaptionJob();
