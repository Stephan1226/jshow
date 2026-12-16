import type { computePaddedLayout } from "@/components/video-editor/videoPlayback/layoutUtils";
import { createExportPointer } from "./exportPointer";
import { sourceClock } from "./metalTimeline";
import type { VideoExporterConfig } from "./modernVideoExporterConfig";
import type { NativeStaticLayoutTimelineSegment } from "./nativeExportTimeline";
import type { NativeStaticLayoutZoomSample } from "./nativeStaticLayoutOverlays";

/** The same cursor springs, cinematic smoothing, icon selection, bounce and
 * tilt are sampled as the preview. Only compact pose data crosses IPC. */
export async function sampleMetalPointer(
	config: VideoExporterConfig,
	layout: ReturnType<typeof computePaddedLayout>,
	totalFrames: number,
	segments: NativeStaticLayoutTimelineSegment[] | undefined,
	camera: NativeStaticLayoutZoomSample[] | undefined,
	throwIfCancelled: () => void,
) {
	const pointer = createExportPointer(config);
	const telemetry = config.cursorTelemetry ?? [];
	const toSource = sourceClock(segments ?? []);
	const viewport = {
		x: layout.centerOffsetX,
		y: layout.centerOffsetY,
		width: layout.croppedDisplayWidth,
		height: layout.croppedDisplayHeight,
		sourceCrop: config.cropRegion,
	};
	const samples = [];
	let start = performance.now();
	try {
		for (let frame = 0; frame < totalFrames; frame++) {
			if (frame % 32 === 0 && performance.now() - start > 12) {
				await new Promise<void>((resolve) => setTimeout(resolve, 0));
				throwIfCancelled();
				start = performance.now();
			}
			const timeMs = (frame * 1000) / config.frameRate;
			pointer.setCameraScale(camera?.[frame]?.scale ?? 1);
			pointer.update(telemetry, toSource(timeMs), viewport, true, false);
			const sample = pointer.exportPose();
			samples.push(
				sample
					? {
							timeMs,
							cx: (sample.x - viewport.x) / viewport.width,
							cy: (sample.y - viewport.y) / viewport.height,
							cursorTypeIndex: sample.cursorTypeIndex,
							pose: sample.pose,
						}
					: { timeMs, cx: 0, cy: 0, visible: false },
			);
		}
		return samples;
	} finally {
		pointer.destroy();
	}
}
