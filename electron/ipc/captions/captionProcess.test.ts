import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { captionLookup, runCaptionTool } from "./captionProcess";

it("does not launch a canceled tool or read", async () => {
	const controller = new AbortController();
	controller.abort();
	const lookup = vi.fn();
	await expect(captionLookup(controller.signal, lookup)).rejects.toMatchObject({
		name: "AbortError",
	});
	expect(lookup).not.toHaveBeenCalled();
	await expect(
		runCaptionTool("never-start", [], {
			timeout: 1000,
			maxBuffer: 1024,
			signal: controller.signal,
		}),
	).rejects.toMatchObject({ name: "AbortError" });
});

it("reports a failed spawn without blocking the close barrier", async () => {
	await expect(
		runCaptionTool("nonexistent-jshow-tool-fixture", [], { timeout: 1500, maxBuffer: 4096 }),
	).rejects.toMatchObject({ code: "ENOENT" });
});

it.skipIf(process.platform === "win32")(
	"reaps a real runtime that handles SIGTERM before releasing its scratch files",
	async () => {
		const controller = new AbortController();
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jshow-tool-"));
		const ready = path.join(dir, "pid");
		const stopping = path.join(dir, "term");
		const code = `
		const fs=require("node:fs");
		process.on("SIGTERM",()=>fs.writeFileSync(process.argv[2],"stopping"));
		fs.writeFileSync(process.argv[1],String(process.pid));
		setInterval(()=>{},100);
	`;
		const task = runCaptionTool(process.execPath, ["-e", code, ready, stopping], {
			signal: controller.signal,
			timeout: 6000,
			maxBuffer: 4096,
		});
		const rejected = expect(task).rejects.toMatchObject({ name: "AbortError" });
		try {
			await vi.waitFor(() => fs.access(ready), { timeout: 4000, interval: 20 });
			const pid = Number(await fs.readFile(ready, "utf8"));
			expect(pid).toBeGreaterThan(1);
			controller.abort();
			await rejected;
			expect(await fs.readFile(stopping, "utf8")).toBe("stopping");
			expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
		} finally {
			controller.abort();
			await task.catch(() => undefined);
			await fs.rm(dir, { recursive: true, force: true });
		}
	},
	10000,
);
