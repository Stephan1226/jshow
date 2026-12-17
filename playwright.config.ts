import { defineConfig } from "@playwright/test";

import { requireDesktopAccess } from "./scripts/fixtures/desktop-access.mjs";

if (
	process.env.PWDEBUG ||
	process.argv.some((arg) => /^--(headed|debug|ui|ui-host|ui-port)(=|$)/.test(arg))
) {
	requireDesktopAccess();
}

const port = Number(process.env.JSHOW_UI_PORT ?? "5179");
if (!Number.isInteger(port) || port < 1 || port > 65535)
	throw new Error("JSHOW_UI_PORT must be an integer between 1 and 65535.");
const baseURL = `http://127.0.0.1:${port}`;
function rendererServer(port: number, production: boolean) {
	return {
		env: {
			NODE_ENV: production ? "production" : "development",
			JSHOW_RENDERER_ONLY: "1",
			JSHOW_UI_TEST_RUN: "1",
			JSHOW_VITE_CACHE_DIR: `node_modules/.vite-ui-${port}`,
		},
		command: `npx vite --host 127.0.0.1 --port ${port} --strictPort`,
		url: `http://127.0.0.1:${port}`,
		reuseExistingServer: false,
	};
}

export default defineConfig({
	testDir: "./tests/ui",
	outputDir: `test-results-ui-${port}`,
	timeout: 30000,
	use: {
		baseURL,
		viewport: { width: 1440, height: 1000 },
		trace: "retain-on-failure",
	},
	webServer: [rendererServer(port, false), rendererServer(port + 1, true)],
});
