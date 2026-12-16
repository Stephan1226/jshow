import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/contexts/I18nContext";
import { loadAppSetting, saveAppSetting } from "@/lib/appSettings";
import { SettingsRow } from "../SettingsRow";

export function AppUpdateSettings() {
	const { t } = useI18n();
	const [version, setVersion] = useState("");
	const [checking, setChecking] = useState(false);
	const [automatic, setAutomatic] = useState(
		() => loadAppSetting("jshow.checkUpdates") !== false,
	);
	useEffect(() => {
		void window.electronAPI
			?.getAppVersion?.()
			.then(setVersion)
			.catch(() => {});
	}, []);
	const label = t("ui.checkOnLaunch");
	return (
		<div className="settings-group">
			<SettingsRow title={label} description="GitHub · Stephan1226/jshow">
				<Switch
					aria-label={label}
					checked={automatic}
					onCheckedChange={(enabled) => {
						if (saveAppSetting("jshow.checkUpdates", enabled)) setAutomatic(enabled);
					}}
				/>
			</SettingsRow>
			<SettingsRow
				title={`jshow ${version}`}
				description="brew upgrade --cask stephan1226/tap/jshow"
			>
				<Button
					size="sm"
					variant="secondary"
					disabled={checking}
					onClick={async () => {
						setChecking(true);
						try {
							await window.electronAPI.checkForAppUpdates();
						} finally {
							setChecking(false);
						}
					}}
				>
					{t("native.checkUpdates", "Check for updates")}
				</Button>
			</SettingsRow>
		</div>
	);
}
