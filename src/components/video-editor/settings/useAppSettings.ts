import { useMemo } from "react";
import {
	CURSOR_MOTION_PRESETS,
	type CursorMotionPresetId,
	getMatchingCursorMotionPresetId,
} from "@/components/video-editor/cursorMotionPresets";
import { useShortcuts } from "@/contexts/ShortcutsContext";
import { useTheme } from "@/contexts/ThemeContext";

import type { ResolvedSettingsPanelProps } from "./settingsPanelDefaults";

export const appSettingsKeys = [
	"zoomInDurationMs",
	"onZoomInDurationMsChange",
	"zoomOutDurationMs",
	"onZoomOutDurationMsChange",
	"cursorSize",
	"onCursorSizeChange",
	"cursorSmoothing",
	"onCursorSmoothingChange",
	"cursorSpringStiffnessMultiplier",
	"onCursorSpringStiffnessMultiplierChange",
	"cursorSpringDampingMultiplier",
	"onCursorSpringDampingMultiplierChange",
	"cursorSpringMassMultiplier",
	"onCursorSpringMassMultiplierChange",
	"cursorClickBounce",
	"onCursorClickBounceChange",
	"cursorClickBounceDuration",
	"onCursorClickBounceDurationChange",
] as const;
export function useAppSettings(
	props: Pick<ResolvedSettingsPanelProps, (typeof appSettingsKeys)[number]>,
) {
	const {
		zoomInDurationMs,
		onZoomInDurationMsChange,
		zoomOutDurationMs,
		onZoomOutDurationMsChange,
		cursorSize,
		onCursorSizeChange,
		cursorSmoothing,
		onCursorSmoothingChange,
		cursorSpringStiffnessMultiplier,
		onCursorSpringStiffnessMultiplierChange,
		cursorSpringDampingMultiplier,
		onCursorSpringDampingMultiplierChange,
		cursorSpringMassMultiplier,
		onCursorSpringMassMultiplierChange,
		cursorClickBounce,
		onCursorClickBounceChange,
		cursorClickBounceDuration,
		onCursorClickBounceDurationChange,
	} = props;
	const { preference: themePreference, setPreference: setThemePreference } = useTheme();
	const { openConfig: openShortcutsConfig } = useShortcuts();
	const activeMotionPresetId = useMemo(() => {
		return getMatchingCursorMotionPresetId({
			zoomInDurationMs,
			zoomOutDurationMs,
			cursorSize,
			cursorSmoothing,
			cursorSpringStiffnessMultiplier,
			cursorSpringDampingMultiplier,
			cursorSpringMassMultiplier,
			cursorClickBounce,
			cursorClickBounceDuration,
		});
	}, [
		cursorClickBounce,
		cursorClickBounceDuration,
		cursorSize,
		cursorSmoothing,
		cursorSpringDampingMultiplier,
		cursorSpringMassMultiplier,
		cursorSpringStiffnessMultiplier,
		zoomInDurationMs,
		zoomOutDurationMs,
	]);

	const applyMotionPreset = (presetId: CursorMotionPresetId) => {
		const preset = CURSOR_MOTION_PRESETS[presetId];
		onZoomInDurationMsChange?.(preset.zoomInDurationMs);
		onZoomOutDurationMsChange?.(preset.zoomOutDurationMs);
		onCursorSizeChange?.(preset.cursorSize);
		onCursorSmoothingChange?.(preset.cursorSmoothing);
		onCursorSpringStiffnessMultiplierChange?.(preset.cursorSpringStiffnessMultiplier);
		onCursorSpringDampingMultiplierChange?.(preset.cursorSpringDampingMultiplier);
		onCursorSpringMassMultiplierChange?.(preset.cursorSpringMassMultiplier);
		onCursorClickBounceChange?.(preset.cursorClickBounce);
		onCursorClickBounceDurationChange?.(preset.cursorClickBounceDuration);
	};

	return {
		activeMotionPresetId,
		applyMotionPreset,
		openShortcutsConfig,
		themePreference,
		setThemePreference,
	};
}
