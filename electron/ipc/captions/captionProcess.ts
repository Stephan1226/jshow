import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

/** Only abandon a read-only lookup. Transcribers, file writes and subprocesses
 * need to finish cleanup before their caller can release the temporary files. */
export async function captionLookup<T>(signal: AbortSignal | undefined, read: () => Promise<T>) {
	signal?.throwIfAborted();
	if (!signal) return read();
	let cancel!: () => void;
	const aborted = new Promise<never>((_, reject) => {
		cancel = () => reject(signal.reason);
	});
	signal.addEventListener("abort", cancel, { once: true });
	try {
		return await Promise.race([read(), aborted]);
	} finally {
		signal.removeEventListener("abort", cancel);
	}
}

/** Node's built-in execFile signal can reject before the child's close event.
 * Wait for the file handles too, including for a runtime ignoring SIGTERM. */
export async function runCaptionTool(
	file: string,
	args: string[],
	options: { timeout: number; maxBuffer: number; signal?: AbortSignal },
) {
	const { signal, ...limits } = options;
	signal?.throwIfAborted();
	const result = execute(file, args, { ...limits, killSignal: "SIGKILL" });
	const child = result.child;
	let timer: NodeJS.Timeout | undefined;
	const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
	const cancel = () => {
		if (child.exitCode !== null || child.signalCode !== null) return;
		child.kill("SIGTERM");
		timer = setTimeout(() => {
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
		}, 500);
	};
	signal?.addEventListener("abort", cancel, { once: true });
	try {
		return await result;
	} finally {
		await closed;
		signal?.removeEventListener("abort", cancel);
		clearTimeout(timer);
		signal?.throwIfAborted();
	}
}
