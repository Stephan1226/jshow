import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { getFfmpegBinaryPath } from "./binary";

vi.mock("electron", () => ({ app: { isPackaged: false } }));
vi.mock("../register/exportDiagnostics", () => ({ recordAppProcessDiagnostic: vi.fn() }));
it.skipIf(process.platform === "win32")(
	"cancels an owned version probe without poisoning the ordinary FFmpeg cache",
	async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jshow-probe-"));
		const tool = path.join(dir, "fake-ffmpeg");
		const waiting = tool + ".pid";
		const controller = new AbortController();
		try {
			await fs.writeFile(tool, '#!/bin/sh\necho $$ > "$0.pid"\nexec /bin/sleep 15\n', {
				mode: 0o700,
			});
			vi.stubEnv("JSHOW_FFMPEG_PATH", tool);
			const task = getFfmpegBinaryPath(undefined, controller.signal);
			const cancellation = expect(task).rejects.toMatchObject({ name: "AbortError" });
			await vi.waitFor(() => fs.access(waiting), { timeout: 2500 });
			const pid = Number(await fs.readFile(waiting, "utf8"));
			expect(pid).toBeGreaterThan(1);
			controller.abort();
			await cancellation;
			expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
			await fs.writeFile(tool, "#!/bin/sh\nexit 0\n");
			expect(await getFfmpegBinaryPath()).toBe(tool);
		} finally {
			vi.unstubAllEnvs();
			controller.abort();
			await fs.rm(dir, { recursive: true, force: true });
		}
	},
);
