import { useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { DEFAULT_EDITOR_PREFERENCES } from "../editorPreferences";
import { DEFAULT_CROP_REGION } from "../types";
import { useEditorUiState } from "./useEditorUiState";

it.each([
	"new source",
	"same source",
])("never inherits a composed frame on the first render of a replacement (%s)", (mode) => {
	const ready: boolean[] = [];
	let disposeFirst!: () => void;
	// Server rendering runs no effects. The very first replacement render
	// must be unready even if the previous transport has yet to clean up.
	function Capture() {
		const [step, setStep] = useState(0);
		const path = step >= 2 && mode === "new source" ? "second.mp4" : "first.mp4";
		const ui = useEditorUiState(DEFAULT_EDITOR_PREFERENCES, DEFAULT_CROP_REGION, vi.fn(), path);
		ready.push(ui.isPreviewReady);
		if (step === 0 || step === 2) ui.setIsPreviewReady(true);
		if (step === 1) {
			disposeFirst = () => ui.setIsPreviewReady(false);
			if (mode === "same source") ui.setPreviewVersion((version) => version + 1);
		}
		if (step === 3) disposeFirst();
		if (step < 4) setStep(step + 1);
		return null;
	}
	renderToStaticMarkup(<Capture />);
	expect(ready).toEqual([false, true, false, true, true]);
});
