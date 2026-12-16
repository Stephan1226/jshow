import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { cancellableLookup, runMediaTool } from "./mediaToolProcess";

it("does not launch a canceled tool or read", async () => {
	const controller = new AbortController();
	controller.abort();
	const lookup = vi.fn();
	await expect(cancellableLookup(controller.signal, lookup)).rejects.toMatchObject({
		name: "AbortError",
	});
	expect(lookup).not.toHaveBeenCalled();
	await expect(
		runMediaTool("never-start", [], {
			timeout: 1000,
			maxBuffer: 1024,
			signal: controller.signal,
		}),
	).rejects.toMatchObject({ name: "AbortError" });
});

it("reports a failed spawn without blocking the close barrier", async () => {
	await expect(
		runMediaTool("nonexistent-jshow-tool-fixture", [], { timeout: 1500, maxBuffer: 4096 }),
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
		const task = runMediaTool(process.execPath, ["-e", code, ready, stopping], {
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

it.skipIf(process.platform === "win32")(
	"also stops a decoder when its launcher exits first",
	async () => {
		const controller = new AbortController();
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jshow-wrapper-"));
		const ready = path.join(dir, "worker");
		const worker = `
		process.on("SIGTERM",()=>undefined);
		require("node:fs").writeFileSync(process.argv[1],String(process.pid));
		setTimeout(()=>process.exit(0),7000);
	`;
		const launcher = `
		require("node:child_process").spawn(process.execPath,["-e",process.argv[1],process.argv[2]],{stdio:"inherit"});
	`;
		const task = runMediaTool(process.execPath, ["-e", launcher, worker, ready], {
			timeout: 8000,
			maxBuffer: 4096,
			signal: controller.signal,
		});
		const aborted = expect(task).rejects.toMatchObject({ name: "AbortError" });
		try {
			await vi.waitFor(() => fs.access(ready), { timeout: 4000, interval: 20 });
			const pid = Number(await fs.readFile(ready, "utf8"));
			expect(pid).toBeGreaterThan(1);
			const start = Date.now();
			controller.abort();
			await aborted;
			expect(Date.now() - start).toBeLessThan(3500);
			await vi.waitFor(
				() =>
					expect(() => process.kill(pid, 0)).toThrow(
						expect.objectContaining({ code: "ESRCH" }),
					),
				{ timeout: 1500 },
			);
		} finally {
			controller.abort();
			await task.catch(() => undefined);
			await fs.rm(dir, { recursive: true, force: true });
		}
	},
	12000,
);

it("preserves CLI diagnostics and caps error output", async () => {
	const run = (code: string, maxBuffer = 4096) =>
		runMediaTool(process.execPath, ["-e", code], { timeout: 4000, maxBuffer });
	await expect(run('process.stderr.write("silence_start: 1.2")')).resolves.toEqual({
		stderr: "silence_start: 1.2",
	});
	await expect(
		run('process.stderr.write("unknown argument -ojf");process.exitCode = 1'),
	).rejects.toMatchObject({
		code: 1,
		stderr: "unknown argument -ojf",
		message: "unknown argument -ojf",
	});
	await expect(run('process.stderr.write("abc".repeat(100))', 10)).rejects.toMatchObject({
		code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
	});
});

it("releases a probe's pipes even if the launcher passes stdout outside its group", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jshow-probe-pipe-"));
	const ready = path.join(dir, "started");
	const stop = path.join(dir, "release");
	const done = path.join(dir, "finished");
	const controller = new AbortController();
	// Simulate a different process holding the pipe. It ends on a
	// test-owned signal file, with an independent fail-safe deadline.
	const worker = `
		const fs=require("node:fs");
		fs.writeFileSync(process.argv[1],"ready");
		const end=Date.now()+5000;
		setInterval(()=>{
			if(fs.existsSync(process.argv[2])||Date.now()>=end){
				fs.writeFileSync(process.argv[3],"done");process.exit(0);
			}
		},20);
	`;
	const launcher = `
		require("node:child_process").spawn(process.execPath,["-e",...process.argv.slice(1)],{detached:true,stdio:["ignore","inherit","ignore"]}).unref();
	`;
	const task = runMediaTool(process.execPath, ["-e", launcher, worker, ready, stop, done], {
		timeout: 7000,
		maxBuffer: 1024,
		signal: controller.signal,
		captureOutput: true,
	});
	const aborted = expect(task).rejects.toMatchObject({ name: "AbortError" });
	try {
		await vi.waitFor(() => fs.access(ready), { timeout: 3500 });
		controller.abort();
		await aborted;
		await expect(fs.access(done)).rejects.toMatchObject({ code: "ENOENT" });
	} finally {
		controller.abort();
		await fs.writeFile(stop, "stop");
		await task.catch(() => undefined);
		try {
			await vi.waitFor(() => fs.access(done), { timeout: 3000 });
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	}
}, 12000);
