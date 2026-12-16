import { useCallback, useEffect, useRef, useState } from "react";
import { loadAppSetting, saveAppSetting } from "@/lib/appSettings";
import { hasRequiredRecordingPermissions } from "@/lib/recordingPermissions";
import { RecordingPermissionsDialog } from "./RecordingPermissionsDialog";

function useFinishStartup() {
	const finishing = useRef(false);
	return useCallback(async () => {
		if (finishing.current) return false;
		finishing.current = true;
		const pendingKey = "jshow.onboarding.permissionsRequested";
		const permissionsRequested = loadAppSetting<boolean>(pendingKey) === true;
		if (permissionsRequested) saveAppSetting(pendingKey, false);
		try {
			if (await window.electronAPI.resolveStartupOnboarding("continue")) return true;
		} catch (error) {
			console.error("[onboarding] Could not open the recording HUD.", error);
		}
		if (permissionsRequested) saveAppSetting(pendingKey, true);
		finishing.current = false;
		return false;
	}, []);
}

function StartupPermissions() {
	const finishStartup = useFinishStartup();
	const [showPermissions, setShowPermissions] = useState(false);

	useEffect(() => {
		if (showPermissions) return;
		let cancelled = false;
		void hasRequiredRecordingPermissions()
			.catch(() => false)
			.then(async (granted) => {
				if (cancelled) return;
				if (granted && (await finishStartup())) return;
				if (!cancelled) setShowPermissions(true);
			});
		return () => {
			cancelled = true;
		};
	}, [showPermissions, finishStartup]);

	useEffect(() => {
		if (showPermissions) void window.electronAPI.resolveStartupOnboarding("show");
	}, [showPermissions]);

	if (!showPermissions) return null;
	return (
		<RecordingPermissionsDialog
			open
			standalone
			persistRequest={false}
			onClose={() => void window.electronAPI.closeOnboardingWindow()}
			onFinish={() => void finishStartup()}
		/>
	);
}

export default function OnboardingWindow() {
	const query = new URLSearchParams(window.location.search);
	const startup = query.get("startup") === "1";
	const close = () => void window.electronAPI.closeOnboardingWindow();
	return (
		<div className="relative h-screen w-screen overflow-hidden bg-editor-bg text-foreground">
			{startup ? (
				<StartupPermissions />
			) : (
				<RecordingPermissionsDialog
					open
					standalone
					persistRequest={false}
					onClose={close}
					onFinish={close}
				/>
			)}
		</div>
	);
}
