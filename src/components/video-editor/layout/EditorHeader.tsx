import { Separator } from "@heroui/react";
import { type FormEvent, type RefObject, useId, useLayoutEffect, useRef } from "react";
import { useFocusRing } from "react-aria";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { fromFileUrl } from "../projectMediaPaths";
import { FolderOpen, House, ArrowCounterClockwise as Undo2 } from "@/components/ui/icons";
import { SlidingHighlight } from "@/components/ui/sliding-highlight";
import type { useI18n } from "@/contexts/I18nContext";
import { useI18n as useUiLocale } from "@/contexts/I18nContext";
import type { useExportDimensions } from "../export/useExportDimensions";
import type { useExportSession } from "../export/useExportSession";
import type { useExportSettings } from "../export/useExportSettings";
import type { useExportStatusViewModel } from "../export/useExportStatusViewModel";
import type { useProjectState } from "../state/useProjectState";
import type { VideoPlaybackRef } from "../VideoPlayback";
import { AppFrameHeader } from "./AppFrameHeader";
import { EditorExportMenu } from "./EditorExportMenu";

type Props = {
	t: ReturnType<typeof useI18n>["t"];
	headerLeftControlsPaddingClass: string;
	project: ReturnType<typeof useProjectState>;
	projectBrowserTriggerRef: RefObject<HTMLButtonElement | null>;
	projectNameInputRef: RefObject<HTMLInputElement | null>;
	projectDisplayName: string;
	videoPlaybackRef: RefObject<VideoPlaybackRef | null>;
	hasUnsavedChanges: boolean;
	canUndo: boolean;
	canRedo: boolean;
	handleOpenProjectBrowser: () => void;
	handleOpenRecordingHud: () => Promise<void>;
	handleUndo: () => void;
	handleRedo: () => void;
	handleProjectNameSubmit: (event?: FormEvent<HTMLFormElement>) => void;
	closeProjectNameEditor: () => void;
	exportSettings: ReturnType<typeof useExportSettings>;
	exportSession: ReturnType<typeof useExportSession>;
	exportDimensions: ReturnType<typeof useExportDimensions>;
	exportStatus: ReturnType<typeof useExportStatusViewModel>;
	hasCaptionsForSidecar: boolean;
	nvidiaCudaExportAvailable: boolean;
	experimentalNvidiaCudaExport: boolean;
	setExperimentalNvidiaCudaExport: (enabled: boolean) => void;
	handleOpenExportDropdown: () => void;
	handleExportDropdownClose: () => void;
	handleCancelExport: () => void;
	handleRetrySaveExport: () => void;
	handleStartExportFromDropdown: () => void;
	revealExportedFile: () => void;
};

export function EditorHeader(props: Props) {
	const { t: uiText } = useUiLocale();
	const {
		t,
		headerLeftControlsPaddingClass,
		project,
		projectBrowserTriggerRef,
		projectNameInputRef,
		projectDisplayName,
		canUndo,
		canRedo,
		handleOpenProjectBrowser,
		handleOpenRecordingHud,
		handleUndo,
		handleRedo,
		handleProjectNameSubmit,
		closeProjectNameEditor,
		exportSettings,
		exportSession,
		exportDimensions,
		exportStatus,
		hasCaptionsForSidecar,
		nvidiaCudaExportAvailable,
		experimentalNvidiaCudaExport,
		setExperimentalNvidiaCudaExport,
		handleOpenExportDropdown,
		handleExportDropdownClose,
		handleCancelExport,
		handleRetrySaveExport,
		handleStartExportFromDropdown,
		revealExportedFile,
	} = props;
	const {
		isEditingProjectName,
		setIsEditingProjectName,
		projectNameDraft,
		setProjectNameDraft,
		isSavingProjectName,
	} = project;
	const { isFocusVisible, focusProps } = useFocusRing({ isTextInput: true });
	const projectTitleId = useId();
	const renameButtonRef = useRef<HTMLButtonElement>(null);
	const restoreRenameFocus = useRef(false);
	useLayoutEffect(() => {
		if (!isEditingProjectName && restoreRenameFocus.current) {
			restoreRenameFocus.current = false;
			renameButtonRef.current?.focus();
		}
	}, [isEditingProjectName]);
	const source = fromFileUrl(project.videoSourcePath || project.videoPath || "");
	const canReveal = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(source);
	const revealSource = async () => {
		try {
			if ((await window.electronAPI.revealSourceRecording(source)).success) return;
		} catch {
			// The recorded file may have moved or its volume may be offline.
		}
		toast.error(uiText("ui.revealSourceFailed"));
	};
	const recordingUnavailable =
		exportSession.isExporting ||
		exportSession.isOptimizingGif ||
		exportSession.hasPendingExportSave;

	return (
		<AppFrameHeader className="editor-header">
			<div
				className={`editor-header-start sliding-highlight-group flex min-w-0 items-center gap-1 ${headerLeftControlsPaddingClass}`}
			>
				<SlidingHighlight items=".button--ghost" />
				<span className="contents" title={uiText("ui.home")}>
					<Button
						ref={projectBrowserTriggerRef}
						type="button"
						variant="ghost"
						size="sm"
						onClick={handleOpenProjectBrowser}
						className="editor-header-icon-button h-9 shrink-0 gap-2 px-3"
						aria-label={uiText("ui.home")}
					>
						<House weight="fill" className="h-4 w-4" />
						<span className="editor-header-button-label">{uiText("ui.home")}</span>
					</Button>
				</span>
				<span
					aria-hidden="true"
					className="mx-2 shrink-0 text-xl font-light text-muted-foreground/60"
				>
					/
				</span>

				<div
					className="editor-header-title flex min-w-0 items-center"
					title={isEditingProjectName ? undefined : projectDisplayName}
				>
					{isEditingProjectName ? (
						<form
							onSubmit={(event) => void handleProjectNameSubmit(event)}
							className="flex w-full min-w-0 items-center gap-1.5 px-2"
						>
							<input
								{...focusProps}
								ref={projectNameInputRef}
								type="text"
								value={projectNameDraft}
								onChange={(event) => setProjectNameDraft(event.target.value)}
								onBlur={(event) => {
									focusProps.onBlur?.(event);
									if (
										!isSavingProjectName &&
										projectNameDraft.trim() !== projectDisplayName
									)
										void handleProjectNameSubmit();
									else if (!isSavingProjectName) closeProjectNameEditor();
								}}
								onKeyDown={(event) => {
									if (event.key === "Escape") {
										event.preventDefault();
										restoreRenameFocus.current = true;
										closeProjectNameEditor();
									}
								}}
								disabled={isSavingProjectName}
								className="inline-project-name h-9 min-w-0 max-w-full text-sm font-semibold tracking-tight text-foreground/90 disabled:cursor-wait"
								data-focus-visible={isFocusVisible || undefined}
								aria-label={t("editor.project.renameInput", "Project name")}
							/>
						</form>
					) : (
						<Button
							ref={renameButtonRef}
							variant="ghost"
							type="button"
							onClick={() => setIsEditingProjectName(true)}
							className="inline-flex h-9 min-w-0 max-w-full cursor-text items-center gap-1.5 rounded-lg px-2 hover:bg-transparent"
							aria-label={t("editor.project.renameTitle", "Rename project")}
							aria-describedby={projectTitleId}
						>
							<span
								id={projectTitleId}
								className="truncate text-sm font-semibold tracking-tight text-foreground/90"
							>
								{projectDisplayName}
							</span>
						</Button>
					)}
				</div>
			</div>

			<div className="editor-header-end sliding-highlight-group flex min-w-0 items-center justify-self-end gap-3">
				<SlidingHighlight items=".button--ghost" />
				<div className="flex items-center gap-1">
					{canReveal && (
						<Button
							type="button"
							variant="ghost"
							className="editor-header-icon-button inline-flex h-9 min-w-9 shrink-0 items-center justify-center gap-2 px-2.5"
							title={uiText("ui.revealSourceHint")}
							aria-label={uiText("ui.revealSource")}
							onClick={() => void revealSource()}
						>
							<FolderOpen className="size-4" aria-hidden="true" />
							<span className="editor-header-button-label">
								{uiText("ui.revealSource")}
							</span>
						</Button>
					)}
					<Button
						type="button"
						variant="ghost"
						onClick={handleUndo}
						disabled={!canUndo}
						className="inline-flex h-9 w-9 min-w-9 items-center justify-center p-0 disabled:cursor-not-allowed"
						title={t("common.actions.undo", "Undo")}
						aria-label={t("common.actions.undo", "Undo")}
					>
						<Undo2 className="h-4 w-4" />
					</Button>
					<Button
						type="button"
						variant="ghost"
						onClick={handleRedo}
						disabled={!canRedo}
						className="inline-flex h-9 w-9 min-w-9 items-center justify-center p-0 disabled:cursor-not-allowed"
						title={t("common.actions.redo", "Redo")}
						aria-label={t("common.actions.redo", "Redo")}
					>
						<Undo2 mirrored className="h-4 w-4" />
					</Button>
				</div>
				<Separator orientation="vertical" className="h-5 shrink-0 self-center" />
				<EditorExportMenu
					projectTitle={projectDisplayName}
					t={t}
					videoPlaybackRef={props.videoPlaybackRef}
					exportSettings={exportSettings}
					exportSession={exportSession}
					exportDimensions={exportDimensions}
					exportStatus={exportStatus}
					hasCaptionsForSidecar={hasCaptionsForSidecar}
					nvidiaCudaExportAvailable={nvidiaCudaExportAvailable}
					experimentalNvidiaCudaExport={experimentalNvidiaCudaExport}
					setExperimentalNvidiaCudaExport={setExperimentalNvidiaCudaExport}
					handleOpenExportDropdown={handleOpenExportDropdown}
					handleExportDropdownClose={handleExportDropdownClose}
					handleCancelExport={handleCancelExport}
					handleRetrySaveExport={handleRetrySaveExport}
					handleStartExportFromDropdown={handleStartExportFromDropdown}
					revealExportedFile={revealExportedFile}
					onRecordNew={
						project.projectBrowserOpen || recordingUnavailable
							? undefined
							: () => void handleOpenRecordingHud()
					}
					exportShortcutEnabled={!project.projectBrowserOpen}
				/>
			</div>
		</AppFrameHeader>
	);
}
