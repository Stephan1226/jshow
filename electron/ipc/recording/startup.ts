import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";

/** Drop the result of an OS permission request or lookup that cannot itself be canceled. */
export function duringStartup<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
	if (!signal) return work;
	return new Promise<T>((resolve, reject) => {
		const cancel = () => reject(signal.reason);
		work.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
		if (signal.aborted) cancel();
		else signal.addEventListener("abort", cancel, { once: true });
	});
}

// Separate app instances can share both the temporary directory and a
// recordings folder. Keep the numeric filename accepted by legacy projects.
export function takeId() {
	return String(Date.now()) + randomBytes(8).readBigUInt64BE().toString().padStart(20, "0");
}

/** Refuse a collision before handing any path to the capture helper. */
export async function checkCaptureFiles(files: (string | null)[]) {
	const outputs = files.filter((file): file is string => file !== null);
	await Promise.all(
		outputs.map(async (file) => {
			try {
				await fs.lstat(file);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
				throw error;
			}
			throw new Error("The recording destination already exists. Please try again.");
		}),
	);
	return outputs;
}

const starting = new Set<Promise<unknown>>();
export function drainRecorderStarts() {
	return starting.size ? Promise.allSettled(starting) : undefined;
}
export function waitForRecorder<T>(
	child: ChildProcess,
	ready: Promise<T>,
	signal: AbortSignal | undefined,
	outputs: string[],
) {
	const task = waitForReady(child, ready, signal, outputs);
	starting.add(task);
	return task.finally(() => starting.delete(task));
}

/** Only cancel the child while waiting for READY. From that point onward the
 * normal stop / interrupted-recording recovery owns the take. */
async function waitForReady<T>(
	child: ChildProcess,
	ready: Promise<T>,
	signal: AbortSignal | undefined,
	outputs: string[],
) {
	if (!signal) return ready;
	let stopped = false;
	let timer: NodeJS.Timeout | undefined;
	let resolveClosed!: () => void;
	const closed = new Promise<void>((resolve) => {
		resolveClosed = resolve;
	});
	const onClose = () => {
		stopped = true;
		clearTimeout(timer);
		resolveClosed();
	};
	child.once("close", onClose);
	try {
		return await duringStartup(ready, signal);
	} catch (error) {
		if (!signal.aborted) throw error;
		const stop = (sig: NodeJS.Signals) => {
			if (stopped || child.exitCode !== null || child.signalCode !== null) return;
			try {
				child.kill(sig);
			} catch {
				/* Keep the reservation until close. */
			}
		};
		timer = setTimeout(() => stop("SIGKILL"), 750);
		timer.unref();
		stop("SIGTERM");
		await closed;
		// Only the explicit paths of this unstarted take, never the last
		// successful recording, its diagnostics or its companion files.
		await Promise.all(
			outputs.map((file) =>
				fs
					.rm(file, { force: true })
					.catch((error) => console.warn("Could not remove incomplete recording", error)),
			),
		);
		throw signal.reason;
	} finally {
		child.removeListener("close", onClose);
		clearTimeout(timer);
	}
}
