import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AspectRatio } from "@/utils/aspectRatioUtils";
import type { loadEditorPreferences } from "../editorPreferences";
import type { TimelineEditorHandle } from "../timeline/TimelineEditor";
import type { CaptureSourceKind, CropRegion, EditorEffectSection } from "../types";
import type { VideoPlaybackRef } from "../VideoPlayback";
import { editorPreviewKey } from "../videoPlayback/previewReadiness";

type SessionPresentation = {
	hideOverlayCursorByDefault?: boolean;
	captureSourceKind?: CaptureSourceKind;
	nativeCaptureUnavailable?: boolean;
};

export function useEditorUiState(
	initialPreferences: ReturnType<typeof loadEditorPreferences>,
	cropRegion: CropRegion,
	setCropRegion: (region: CropRegion) => void,
	videoPath: string | null,
) {
	const [appPlatform, setAppPlatform] = useState(
		typeof navigator !== "undefined" && /Mac/i.test(navigator.platform) ? "darwin" : "",
	);
	const [isPlaying, setIsPlaying] = useState(false);
	const [currentTime, setCurrentTime] = useState(0);
	const [duration, setDuration] = useState(0);
	const [sessionShowCursorOverride, setSessionShowCursorOverride] = useState<boolean | null>(
		null,
	);
	const [sessionNativeCaptureUnavailable, setSessionNativeCaptureUnavailable] = useState(false);
	const [sessionCaptureSourceKind, setSessionCaptureSourceKind] =
		useState<CaptureSourceKind | null>(null);
	const [nativeCaptureUnavailableModalOpen, setNativeCaptureUnavailableModalOpen] =
		useState(false);
	const [whisperExecutablePath, setWhisperExecutablePath] = useState<string | null>(
		initialPreferences.whisperExecutablePath,
	);
	const [whisperModelPath, setWhisperModelPath] = useState<string | null>(
		initialPreferences.whisperModelPath,
	);
	const [downloadedWhisperModelPath, setDownloadedWhisperModelPath] = useState<string | null>(
		null,
	);
	const [whisperModelDownloadStatus, setWhisperModelDownloadStatus] = useState<
		"idle" | "downloading" | "downloaded" | "error"
	>(initialPreferences.whisperModelPath ? "downloaded" : "idle");
	const [whisperModelDownloadProgress, setWhisperModelDownloadProgress] = useState(0);
	const [isGeneratingCaptions, setIsGeneratingCaptions] = useState(false);
	const [previewVolume, setPreviewVolume] = useState(1);
	const [aspectRatio, setAspectRatio] = useState<AspectRatio>(initialPreferences.aspectRatio);
	const [activeEffectSection, setActiveEffectSection] = useState<EditorEffectSection>("scene");
	const [showCropModal, setShowCropModal] = useState(false);
	const [previewVersion, setPreviewVersion] = useState(0);
	// A different source or a remount must be unready on its first render,
	// before passive cleanup from the previous transport runs.
	const session = editorPreviewKey(videoPath, previewVersion);
	const [readySession, setReadySession] = useState<string | null>(null);
	const isPreviewReady = !!videoPath && readySession === session;
	const setIsPreviewReady = useCallback(
		(ready: boolean) => {
			setReadySession((current) => {
				if (ready) return session;
				return current === session ? null : current;
			});
		},
		[session],
	);

	const videoPlaybackRef = useRef<VideoPlaybackRef>(null);
	const projectBrowserTriggerRef = useRef<HTMLButtonElement | null>(null);
	const projectBrowserFallbackTriggerRef = useRef<HTMLButtonElement | null>(null);
	const projectNameInputRef = useRef<HTMLInputElement | null>(null);
	const projectSaveDialogInputRef = useRef<HTMLInputElement | null>(null);
	const nextZoomIdRef = useRef(1);
	const nextClipIdRef = useRef(1);
	const clipInitializedRef = useRef(false);
	const autoFullTrackClipIdRef = useRef<string | null>(null);
	const autoFullTrackClipEndMsRef = useRef<number | null>(null);
	const nextAudioIdRef = useRef(1);
	const nextAnnotationIdRef = useRef(1);
	const nextAnnotationZIndexRef = useRef(1);
	const cropSnapshotRef = useRef<CropRegion | null>(null);
	const timelineRef = useRef<TimelineEditorHandle>(null);

	useEffect(() => {
		void window.electronAPI?.getPlatform?.()?.then(setAppPlatform);
	}, []);
	useEffect(() => {
		if (activeEffectSection === "frame" || activeEffectSection === "crop")
			setActiveEffectSection("scene");
	}, [activeEffectSection]);

	const applySessionPresentation = useCallback(
		(session: SessionPresentation | null | undefined) => {
			setSessionShowCursorOverride(session?.hideOverlayCursorByDefault ? false : null);
			setSessionCaptureSourceKind(session?.captureSourceKind ?? null);
			setSessionNativeCaptureUnavailable(Boolean(session?.nativeCaptureUnavailable));
			setNativeCaptureUnavailableModalOpen(Boolean(session?.nativeCaptureUnavailable));
		},
		[],
	);
	const handleOpenCropEditor = useCallback(() => {
		cropSnapshotRef.current = { ...cropRegion };
		setShowCropModal(true);
	}, [cropRegion]);
	const handleCloseCropEditor = useCallback(() => setShowCropModal(false), []);
	const handleCancelCropEditor = useCallback(() => {
		if (cropSnapshotRef.current) setCropRegion(cropSnapshotRef.current);
		setShowCropModal(false);
	}, [setCropRegion]);
	const isCropped = useMemo(() => {
		const top = Math.round(cropRegion.y * 100);
		const left = Math.round(cropRegion.x * 100);
		const bottom = Math.round((1 - cropRegion.y - cropRegion.height) * 100);
		const right = Math.round((1 - cropRegion.x - cropRegion.width) * 100);
		return top > 0 || left > 0 || bottom > 0 || right > 0;
	}, [cropRegion]);

	return {
		appPlatform,
		isPlaying,
		setIsPlaying,
		currentTime,
		setCurrentTime,
		duration,
		setDuration,
		sessionShowCursorOverride,
		setSessionShowCursorOverride,
		sessionNativeCaptureUnavailable,
		sessionCaptureSourceKind,
		nativeCaptureUnavailableModalOpen,
		setNativeCaptureUnavailableModalOpen,
		whisperExecutablePath,
		setWhisperExecutablePath,
		whisperModelPath,
		setWhisperModelPath,
		downloadedWhisperModelPath,
		setDownloadedWhisperModelPath,
		whisperModelDownloadStatus,
		setWhisperModelDownloadStatus,
		whisperModelDownloadProgress,
		setWhisperModelDownloadProgress,
		isGeneratingCaptions,
		setIsGeneratingCaptions,
		previewVolume,
		setPreviewVolume,
		aspectRatio,
		setAspectRatio,
		activeEffectSection,
		setActiveEffectSection,
		showCropModal,
		previewVersion,
		setPreviewVersion,
		isPreviewReady,
		setIsPreviewReady,
		videoPlaybackRef,
		projectBrowserTriggerRef,
		projectBrowserFallbackTriggerRef,
		projectNameInputRef,
		projectSaveDialogInputRef,
		nextZoomIdRef,
		nextClipIdRef,
		clipInitializedRef,
		autoFullTrackClipIdRef,
		autoFullTrackClipEndMsRef,
		nextAudioIdRef,
		nextAnnotationIdRef,
		nextAnnotationZIndexRef,
		timelineRef,
		applySessionPresentation,
		handleOpenCropEditor,
		handleCloseCropEditor,
		handleCancelCropEditor,
		isCropped,
	};
}
