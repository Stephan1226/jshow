import { app, dialog, ipcMain, shell } from "electron";
import { gt, valid } from "semver";
import { nativeT } from "./nativeI18n";

const REPOSITORY = "Stephan1226/jshow";
const INSTALL_COMMAND = "brew upgrade --cask stephan1226/tap/jshow";

export function newerRelease(value: unknown, current: string): string | null {
	if (!value || typeof value !== "object") throw new Error("Invalid release");
	const { tag_name: tag, draft, prerelease } = value as Record<string, unknown>;
	if (draft || prerelease) return null;
	if (typeof tag !== "string" || !/^v\d+\.\d+\.\d+$/.test(tag) || !valid(tag))
		throw new Error("Invalid release version");
	return gt(tag, current) ? tag : null;
}

let inFlight: Promise<string | null> | undefined;
async function latestRelease() {
	const response = await fetch(`https://api.github.com/repos/${REPOSITORY}/releases/latest`, {
		headers: {
			Accept: "application/vnd.github+json",
			"User-Agent": `jshow/${app.getVersion()}`,
		},
		signal: AbortSignal.timeout(10000),
		redirect: "error",
	});
	if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
	return newerRelease(await response.json(), app.getVersion());
}

export async function checkForUpdates(manual: boolean) {
	try {
		inFlight ??= latestRelease().finally(() => {
			inFlight = undefined;
		});
		const tag = await inFlight;
		if (!tag) {
			if (manual)
				await dialog.showMessageBox({
					message: nativeT("upToDate", { version: app.getVersion() }),
				});
			return;
		}
		const result = await dialog.showMessageBox({
			type: "info",
			message: `${nativeT("updateAvailable")} · jshow ${tag}`,
			detail: `${nativeT("jshowUpdateHint")}\n\n${INSTALL_COMMAND}`,
			buttons: [nativeT("jshowReleasePage"), nativeT("cancel")],
			cancelId: 1,
			defaultId: 1,
		});
		if (result.response === 0)
			await shell.openExternal(`https://github.com/${REPOSITORY}/releases/tag/${tag}`);
	} catch {
		if (manual)
			await dialog.showMessageBox({ type: "warning", message: nativeT("jshowUpdateError") });
	}
}
export function registerUpdateHandlers() {
	ipcMain.handle("check-for-app-updates", () => checkForUpdates(true));
}
