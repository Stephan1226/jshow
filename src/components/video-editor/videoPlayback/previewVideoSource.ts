import { detectVideoAlphaMode, VideoSource } from "pixi.js";

/** Own the GPU source for the lifetime of React's persistent video element. */
export class PreviewVideoSource {
	private video: HTMLVideoElement | null = null;
	private source: VideoSource | null = null;

	setVideo(video: HTMLVideoElement | null): void {
		if (video === this.video) return;

		if (this.source) {
			this.source.autoUpdate = false;
			this.source.destroy();
			this.source = null;
		}
		this.video = video;
	}

	getSource(): VideoSource {
		if (!this.video) throw new Error("Preview video element is not attached");
		if (!this.source) {
			// React already loaded the video. Pixi's VideoSource.load() awaits the
			// shared alpha probe and then reads a resource that may have been
			// destroyed in a project switch. Only apply the probe to a live source.
			const source = new VideoSource({
				resource: this.video,
				autoPlay: false,
				autoLoad: false,
			});
			this.source = source;
			void detectVideoAlphaMode().then(
				(mode) => {
					if (!source.destroyed) source.alphaMode = mode;
				},
				(error) => {
					if (!source.destroyed) {
						console.warn(
							"[PreviewVideoSource] Using the default video alpha mode",
							error,
						);
					}
				},
			);
		}
		this.source.autoUpdate = true;
		// React can load another media URL into the same element.
		this.source.update();
		return this.source;
	}

	suspend(): void {
		if (!this.source) return;
		this.source.autoUpdate = false;
		this.source.unload();
	}
}
