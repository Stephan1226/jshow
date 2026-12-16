import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { checkCaptureFiles, duringStartup, takeId } from "./startup";
import { resolveRecordedVideoStoragePath } from "./storagePath";

it("assigns separate, compatible paths to attempts sharing the same clock tick", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jshow-take-"));
	const now = vi.spyOn(Date, "now").mockReturnValue(1234567890000);
	try {
		const files = new Set(
			Array.from({ length: 100 }, () =>
				resolveRecordedVideoStoragePath(dir, "recording-" + takeId() + ".mp4"),
			),
		);
		expect(files.size).toBe(100);
		const [saved, fresh] = files;
		await fs.writeFile(saved, "older take");
		await expect(checkCaptureFiles([saved])).rejects.toThrow("already exists");
		expect(await checkCaptureFiles([fresh, null])).toEqual([fresh]);
		expect(await fs.readFile(saved, "utf8")).toBe("older take");
	} finally {
		now.mockRestore();
		await fs.rm(dir, { recursive: true, force: true });
	}
});

it("releases a pending preflight before an uncancelable operation settles", async () => {
	const controller = new AbortController();
	let reject!: (reason: Error) => void;
	const work = new Promise<void>((_resolve, fail) => {
		reject = fail;
	});
	const pending = duringStartup(work, controller.signal);
	controller.abort();
	await expect(pending).rejects.toBe(controller.signal.reason);
	reject(new Error("A delayed filesystem error"));
});
