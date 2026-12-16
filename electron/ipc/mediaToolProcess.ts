import { type ChildProcess, execFile, spawn } from "node:child_process";
import path from "node:path";
import { setTimeout as setTimeoutAsync } from "node:timers/promises";

/** Only abandon a read-only lookup. Transcribers, file writes and subprocesses
 * need to finish cleanup before their caller can release the temporary files. */
export async function cancellableLookup<T>(
	signal: AbortSignal | undefined,
	read: () => Promise<T>,
) {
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

/** A configured tool may be a launcher. Own its POSIX group / Windows tree
 * so that a descendant holding a pipe or PCM file cannot stall shutdown. */
async function stopRuntime(child: ChildProcess) {
	const pid = child.pid;
	if (!pid || pid <= 1) return;
	if (process.platform === "win32") {
		if (child.exitCode !== null || child.signalCode) return;
		if (process.env.SystemRoot) {
			const stopped = await new Promise<boolean>((resolve) => {
				execFile(
					path.join(process.env.SystemRoot!, "System32", "taskkill.exe"),
					["/PID", String(pid), "/T", "/F"],
					{ windowsHide: true, timeout: 1500 },
					(error) => resolve(!error),
				);
			});
			if (stopped) return;
		}
		if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
		return;
	}
	const group = (signal: 0 | NodeJS.Signals) => {
		try {
			process.kill(-pid, signal);
			return true;
		} catch (error) {
			const { code } = error as NodeJS.ErrnoException;
			if (code === "ESRCH") return false;
			// Darwin can transiently reject a probe during group teardown.
			if (signal === 0 && code === "EPERM") return true;
			throw error;
		}
	};
	if (!group("SIGTERM")) return;
	for (let i = 0; i < 20; i++) {
		await setTimeoutAsync(25);
		if (!group(0)) return;
	}
	group("SIGKILL");
	for (let i = 0; i < 20 && group(0); i++) await setTimeoutAsync(25);
}

/** Wait for close before releasing the job's private scratch directory.
 * execFile's AbortSignal can reject before the subprocess has exited. */
export function runMediaTool(
	file: string,
	args: string[],
	options: { timeout: number; maxBuffer: number; signal?: AbortSignal; captureOutput?: boolean },
): Promise<{ stderr: string; stdout?: string }> {
	const { signal, maxBuffer, timeout } = options;
	return new Promise((resolve, reject) => {
		signal?.throwIfAborted();
		const child = spawn(file, args, {
			detached: process.platform !== "win32",
			windowsHide: true,
			stdio: ["ignore", options.captureOutput ? "pipe" : "ignore", "pipe"],
		});
		const chunks: Buffer[] = [];
		const output: Buffer[] = [];
		let error: unknown;
		let stopping: Promise<void> | undefined;
		const terminate = (reason: unknown) => {
			if (stopping) return;
			error = reason;
			stopping = stopRuntime(child)
				.catch((cause) => {
					error = cause;
					if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
				})
				.finally(() => {
					// A shim that escaped the tree might have inherited stderr.
					// The managed runtime has already been signaled.
					child.stdout?.destroy();
					child.stderr?.destroy();
				});
		};
		const cancel = () => terminate(signal?.reason);
		const deadline = setTimeout(
			() => terminate(Object.assign(new Error("Caption tool timed out"), { killed: true })),
			timeout,
		);
		signal?.addEventListener("abort", cancel, { once: true });
		function collect(target: Buffer[]) {
			let size = 0;
			return (chunk: Buffer) => {
				if (stopping) return;
				size += chunk.length;
				if (size > maxBuffer) {
					terminate(
						Object.assign(new Error("Caption diagnostic output exceeded its limit"), {
							code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
						}),
					);
					return;
				}
				target.push(chunk);
			};
		}
		child.stdout?.on("data", collect(output));
		child.stdout?.on("error", terminate);
		child.stderr?.on("data", collect(chunks));
		child.stderr?.on("error", terminate);
		child.once("error", (cause) => {
			error ??= cause;
		});
		child.once("close", (code) => {
			clearTimeout(deadline);
			signal?.removeEventListener("abort", cancel);
			const finish = () => {
				if (signal?.aborted) return reject(signal.reason);
				if (error) return reject(error);
				const stderr = Buffer.concat(chunks).toString("utf8");
				if (code !== 0)
					return reject(
						Object.assign(new Error(stderr.trim() || "Caption tool failed"), {
							code,
							stderr,
						}),
					);
				resolve(
					options.captureOutput
						? { stderr, stdout: Buffer.concat(output).toString("utf8") }
						: { stderr },
				);
			};
			if (stopping) void stopping.then(finish, reject);
			else finish();
		});
	});
}
