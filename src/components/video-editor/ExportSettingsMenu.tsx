import { Card, Description, Input, Label } from "@heroui/react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { DownloadSimple as Download, FilmSlate as Film, Image } from "@/components/ui/icons";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useScopedT } from "@/contexts/I18nContext";
import type {
	ExportEncodingMode,
	ExportFormat,
	ExportMp4FrameRate,
	ExportPipelineModel,
	ExportQuality,
	GifFrameRate,
	GifSizePreset,
} from "@/lib/exporter";
import { GIF_FRAME_RATES, GIF_SIZE_PRESETS, MP4_FRAME_RATES } from "@/lib/exporter";
import type { GifSizeEstimateState } from "./export/useGifSizeEstimate";
import { isValidCustomExportResolution } from "./exportDimensions";
import { GifOptimizeSizeCheckbox } from "./GifOptimizeSizeCheckbox";
import { ExportChoices } from "./settings/ExportChoices";

interface ExportSettingsMenuProps {
	advancedExportSettings?: boolean;
	onAdvancedExportSettingsChange?: (enabled: boolean) => void;
	customExportResolution?: { width: number; height: number };
	onCustomExportResolutionChange?: (resolution: { width: number; height: number }) => void;
	mp4SizeEstimate?: number | null;
	exportFormat: ExportFormat;
	onExportFormatChange?: (format: ExportFormat) => void;
	exportQuality: ExportQuality;
	onExportQualityChange?: (quality: ExportQuality) => void;
	exportEncodingMode: ExportEncodingMode;
	onExportEncodingModeChange?: (encodingMode: ExportEncodingMode) => void;
	mp4FrameRate: ExportMp4FrameRate;
	onMp4FrameRateChange?: (frameRate: ExportMp4FrameRate) => void;
	exportPipelineModel?: ExportPipelineModel;
	experimentalNvidiaCudaExport?: boolean;
	onExperimentalNvidiaCudaExportChange?: (enabled: boolean) => void;
	nvidiaCudaExportAvailable?: boolean;
	showCaptionSidecarOption?: boolean;
	burnCaptions?: boolean;
	onBurnCaptionsChange?: (enabled: boolean) => void;
	onSaveCaptionFile?: (
		format: "srt" | "vtt",
	) => Promise<{ success: boolean; canceled?: boolean; path?: string }>;
	includeCaptionSidecar?: boolean;
	onIncludeCaptionSidecarChange?: (enabled: boolean) => void;
	mp4OutputDimensions?: Record<ExportQuality, { width: number; height: number }>;
	gifFrameRate: GifFrameRate;
	onGifFrameRateChange?: (rate: GifFrameRate) => void;
	gifSizeEstimate?: GifSizeEstimateState | null;
	gifOptimizeSize?: boolean;
	onGifOptimizeSizeChange?: (enabled: boolean) => void;
	gifLoop: boolean;
	onGifLoopChange?: (loop: boolean) => void;
	gifSizePreset: GifSizePreset;
	onGifSizePresetChange?: (preset: GifSizePreset) => void;
	onExport?: () => void;
	className?: string;
	hideHeading?: boolean;
	hideAction?: boolean;
	linkMode?: boolean;
}

export function ExportSettingsMenu({
	advancedExportSettings = false,
	onAdvancedExportSettingsChange,
	customExportResolution = { width: 1920, height: 1080 },
	onCustomExportResolutionChange,
	exportFormat,
	onExportFormatChange,
	exportQuality,
	onExportQualityChange,
	exportEncodingMode,
	onExportEncodingModeChange,
	mp4FrameRate,
	onMp4FrameRateChange,
	exportPipelineModel = "modern",
	experimentalNvidiaCudaExport = false,
	onExperimentalNvidiaCudaExportChange,
	nvidiaCudaExportAvailable = false,
	showCaptionSidecarOption = false,
	burnCaptions = true,
	onBurnCaptionsChange,
	onSaveCaptionFile,
	includeCaptionSidecar = false,
	onIncludeCaptionSidecarChange,
	mp4OutputDimensions,
	gifFrameRate,
	onGifFrameRateChange,
	gifOptimizeSize = false,
	onGifOptimizeSizeChange,
	gifLoop,
	onGifLoopChange,
	gifSizePreset,
	onGifSizePresetChange,
	onExport,
	className,
	hideHeading = false,
	hideAction = false,
	linkMode = false,
}: ExportSettingsMenuProps) {
	const tSettings = useScopedT("settings");
	const noteId = useId();
	const [saving, setSaving] = useState(false);
	const hasCaptions = showCaptionSidecarOption && !linkMode;
	const saveFile = async (format: "srt" | "vtt") => {
		if (!onSaveCaptionFile || saving) return;
		setSaving(true);
		try {
			const result = await onSaveCaptionFile(format);
			if (result.canceled) return;
			if (!result.success) throw new Error("Cannot save captions");
			toast.success(
				tSettings("export.captionSidecar.saved", undefined, {
					name: result.path?.split(/[\\/]/).pop() ?? format.toUpperCase(),
				}),
			);
		} catch {
			toast.error(tSettings("export.captionSidecar.failure"));
		} finally {
			setSaving(false);
		}
	};
	const isLegacyModel = exportPipelineModel === "legacy";
	const invalidCustom =
		exportFormat === "mp4" &&
		exportQuality === "custom" &&
		!isValidCustomExportResolution(customExportResolution);
	const toggleAdvanced = (enabled: boolean) => {
		if (!enabled && (exportQuality === "source" || exportQuality === "custom"))
			onExportQualityChange?.("medium");
		onAdvancedExportSettingsChange?.(enabled);
	};
	const resizeCustom = (axis: "width" | "height", value: number) => {
		const source = mp4OutputDimensions?.source ?? { width: 1920, height: 1080 };
		const ratio = source.width / source.height;
		const other = axis === "width" ? value / ratio : value * ratio;
		onCustomExportResolutionChange?.({
			...customExportResolution,
			[axis]: value,
			[axis === "width" ? "height" : "width"]: Math.max(0, Math.round(other / 2) * 2),
		});
	};

	const advancedToggle = (
		<Switch checked={advancedExportSettings} onCheckedChange={toggleAdvanced} size="sm">
			<Label>{tSettings("export.advanced", "Advanced")}</Label>
		</Switch>
	);

	return (
		<Card className={className}>
			{!hideHeading && (
				<Card.Header>
					<Card.Title>{tSettings("export.title", "Export")}</Card.Title>
				</Card.Header>
			)}
			<Card.Content className="gap-4">
				{!linkMode && (
					<ExportChoices
						label={tSettings("export.format", "Format")}
						value={exportFormat}
						onChange={onExportFormatChange}
						options={[
							{
								value: "mp4",
								textValue: tSettings("export.mp4"),
								label: (
									<span className="flex items-center gap-2">
										<Film />
										{tSettings("export.mp4")}
									</span>
								),
							},
							{
								value: "gif",
								textValue: tSettings("export.gif"),
								label: (
									<span className="flex items-center gap-2">
										<Image />
										{tSettings("export.gif")}
									</span>
								),
							},
						]}
					/>
				)}
				{exportFormat === "mp4" ? (
					<>
						<ExportChoices
							label={tSettings("export.resolutionTitle", "Resolution")}
							headingAction={advancedToggle}
							columns={2}
							value={exportQuality}
							onChange={onExportQualityChange}
							options={(["hd", "medium", "good", "high"] as const).map((value) => {
								const label = { hd: "HD", medium: "FHD", good: "QHD", high: "4K" }[
									value
								];
								const dimensions = mp4OutputDimensions?.[value];
								const description = dimensions
									? `${dimensions.width} × ${dimensions.height}`
									: { hd: "720p", medium: "1080p", good: "1440p", high: "2160p" }[
											value
										];
								return {
									value,
									label,
									description,
									textValue: `${label}, ${description}`,
								};
							})}
						/>
						<ExportChoices
							label={tSettings("export.fpsTitle", "FPS")}
							value={mp4FrameRate}
							onChange={onMp4FrameRateChange}
							options={MP4_FRAME_RATES.map((value) => ({
								value,
								label: String(value),
							}))}
						/>
						{advancedExportSettings && (
							<>
								<ExportChoices<ExportQuality>
									label={tSettings(
										"export.advancedResolution",
										"Advanced resolution",
									)}
									value={exportQuality}
									onChange={onExportQualityChange}
									options={[
										{
											value: "source",
											label: tSettings("export.quality.original", "Original"),
											description: mp4OutputDimensions?.source
												? `${mp4OutputDimensions.source.width} × ${mp4OutputDimensions.source.height}`
												: undefined,
										},
										{
											value: "custom",
											label: tSettings("export.customResolution", "Custom"),
										},
									]}
								/>
								{exportQuality === "custom" && (
									<div className="flex flex-col gap-2">
										<div className="grid grid-cols-2 gap-2">
											{(["width", "height"] as const).map((axis) => (
												<label
													key={axis}
													className="flex flex-col gap-1 text-sm"
												>
													{tSettings(
														`export.custom${axis === "width" ? "Width" : "Height"}`,
														axis === "width"
															? "Width (px)"
															: "Height (px)",
													)}
													<Input
														type="number"
														min={2}
														max={8192}
														step={2}
														aria-label={tSettings(
															`export.custom${axis === "width" ? "Width" : "Height"}`,
														)}
														value={customExportResolution[axis] || ""}
														onChange={(event) =>
															resizeCustom(
																axis,
																Number(event.target.value),
															)
														}
													/>
												</label>
											))}
										</div>
										<Description>
											{tSettings(
												"export.customResolutionHint",
												"Width and height stay linked to the canvas aspect ratio. Use even dimensions from 2 to 8192 pixels.",
											)}
										</Description>
										{invalidCustom && (
											<p role="alert" className="text-xs text-danger">
												{tSettings(
													"export.invalidCustomResolution",
													"Enter even dimensions between 2 and 8192 pixels.",
												)}
											</p>
										)}
									</div>
								)}
								<ExportChoices
									label={tSettings("export.encodingTitle", "Encoding")}
									value={exportEncodingMode}
									onChange={onExportEncodingModeChange}
									options={(["fast", "balanced", "quality"] as const).map(
										(value) => ({
											value,
											label: tSettings(
												`export.encoding.${value}`,
												{
													fast: "Fast",
													balanced: "Balanced",
													quality: "Quality",
												}[value],
											),
										}),
									)}
								/>
								{!isLegacyModel && nvidiaCudaExportAvailable && (
									<Switch
										disabled={!nvidiaCudaExportAvailable}
										checked={experimentalNvidiaCudaExport}
										onCheckedChange={onExperimentalNvidiaCudaExportChange}
									>
										<Label>
											{tSettings("export.nvidiaCuda.title", "NVIDIA CUDA")}
										</Label>
									</Switch>
								)}
							</>
						)}
					</>
				) : (
					<>
						<ExportChoices
							label={tSettings("export.size", "Size")}
							value={gifSizePreset}
							onChange={onGifSizePresetChange}
							options={Object.entries(GIF_SIZE_PRESETS).map(([key, preset]) => ({
								value: key as GifSizePreset,
								label: Number.isFinite(preset.maxHeight)
									? tSettings("export.upToResolution", "Up to {{height}}p", {
											height: preset.maxHeight,
										})
									: tSettings("export.quality.original", "Original"),
							}))}
						/>
						<ExportChoices
							label={tSettings("export.fpsTitle", "FPS")}
							value={gifFrameRate}
							onChange={onGifFrameRateChange}
							options={GIF_FRAME_RATES.map((rate) => ({
								value: rate.value,
								label: String(rate.value),
							}))}
						/>
						<Switch checked={gifLoop} onCheckedChange={onGifLoopChange}>
							<Label>{tSettings("export.loop")}</Label>
						</Switch>
					</>
				)}
				{exportFormat === "gif" && (
					<div className="space-y-1 border-t border-foreground/10 pt-3">
						<GifOptimizeSizeCheckbox
							selected={gifOptimizeSize}
							onChange={onGifOptimizeSizeChange}
						/>
						{gifOptimizeSize && (
							<Description className="text-xs">
								<span className="block">
									{tSettings(
										"export.optimizeTargetHint",
										"Targets 90% smaller by reducing colors and resolution. Actual size may vary.",
									)}
								</span>
							</Description>
						)}
					</div>
				)}
				{hasCaptions && (
					<div className="space-y-2.5 border-t border-foreground/10 pt-3">
						{exportFormat === "mp4" && (
							<>
								<Switch
									aria-describedby={!hideAction ? noteId : undefined}
									checked={burnCaptions}
									onCheckedChange={onBurnCaptionsChange}
								>
									<Label>{tSettings("export.captionSidecar.burn")}</Label>
								</Switch>
								<div>
									<Switch
										checked={includeCaptionSidecar || !burnCaptions}
										disabled={!burnCaptions}
										onCheckedChange={onIncludeCaptionSidecarChange}
									>
										<Label>{tSettings("export.captionSidecar.title")}</Label>
									</Switch>
									<Description>
										{tSettings("export.captionSidecar.hint")}
									</Description>
								</div>
							</>
						)}
						{onSaveCaptionFile && (
							<div className="flex items-center justify-between gap-2">
								<span className="text-xs font-medium">
									{tSettings("export.captionSidecar.only")}
								</span>
								<div className="flex gap-1.5">
									{(["srt", "vtt"] as const).map((format) => (
										<Button
											key={format}
											type="button"
											size="sm"
											variant="secondary"
											disabled={saving}
											className="h-8 min-w-14 gap-1 px-2 text-xs"
											onClick={() => void saveFile(format)}
										>
											<Download aria-hidden="true" />
											{format.toUpperCase()}
										</Button>
									))}
								</div>
							</div>
						)}
					</div>
				)}
			</Card.Content>
			{!hideAction && (
				<Card.Footer className="export-settings-footer flex-col items-stretch gap-2.5">
					{hasCaptions &&
						(exportFormat === "gif" || burnCaptions ? (
							<p
								role="note"
								id={noteId}
								data-caption-burn-warning
								className="rounded-lg border border-amber-500/25 bg-amber-400/10 px-3 py-2 text-xs leading-relaxed text-amber-900 dark:text-amber-200"
							>
								{tSettings("export.captionSidecar.warning")}
							</p>
						) : (
							<p
								role="note"
								id={noteId}
								className="rounded-lg bg-accent/10 px-3 py-2 text-xs leading-relaxed text-foreground"
							>
								{tSettings("export.captionSidecar.clean")}
							</p>
						))}

					<Button
						size="lg"
						disabled={invalidCustom || saving}
						aria-describedby={hasCaptions ? noteId : undefined}
						onClick={onExport}
						className="w-full"
					>
						<Download />
						{tSettings("export.exportVideo", undefined, {
							format:
								exportFormat === "gif"
									? tSettings("export.gif")
									: tSettings("export.video"),
						})}
					</Button>
				</Card.Footer>
			)}
		</Card>
	);
}
