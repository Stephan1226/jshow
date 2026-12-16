import { describe, expect, it } from "vitest";
import { CaptionJob } from "./captionJob";

describe("caption work at application shutdown", () => {
	it("aborts once and waits for the active native callback and cleanup", async () => {
		const job = new CaptionJob();
		const steps: string[] = [];
		let endNative!: () => void;
		const native = new Promise<void>((resolve) => {
			endNative = resolve;
		});
		const active = job.run(async (signal) => {
			signal.addEventListener("abort", () => steps.push("cancel"));
			try {
				await native;
				steps.push("delivered");
				signal.throwIfAborted();
				steps.push("next window");
			} finally {
				await Promise.resolve();
				steps.push("clean");
			}
		});
		expect(job.busy).toBe(true);
		const finished = job.shutdown();
		expect(job.shutdown()).toBe(finished);
		expect(() => job.resume()).toThrow("cleanup");
		const closed = finished!.then(() => steps.push("quit"));
		await expect(job.run(async () => 1)).rejects.toThrow("unavailable");
		expect(steps).toEqual(["cancel"]);
		endNative();
		await expect(active).rejects.toMatchObject({ name: "AbortError" });
		await closed;
		expect(steps).toEqual(["cancel", "delivered", "clean", "quit"]);
		expect(job.busy).toBe(true);
		expect(job.shutdown()).toBeUndefined();
		job.resume();
		await expect(job.run(async (signal) => signal.aborted)).resolves.toBe(false);
	});

	it("releases normal and failed jobs and never overlaps two windows", async () => {
		const job = new CaptionJob();
		await expect(
			job.run(async () => {
				await expect(job.run(async () => 2)).rejects.toThrow("unavailable");
				return 1;
			}),
		).resolves.toBe(1);
		expect(job.busy).toBe(false);
		await expect(
			job.run(async () => {
				throw new Error("decode failed");
			}),
		).rejects.toThrow("decode failed");
		expect(job.busy).toBe(false);
		await expect(job.run(async () => 3)).resolves.toBe(3);
		expect(job.shutdown()).toBeUndefined();
		await expect(job.run(async () => 4)).rejects.toThrow("unavailable");
	});
});
