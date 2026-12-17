import { getLocalMediaServerPath } from "@/lib/localMediaUrl";
import { isPreviewLoadId, PREVIEW_LOAD_QUERY } from "@/shared/previewDiagnostics";

/** Match the exact request that supplied both the live decoder and the drawn frame. */
export function createHoverSourceMatcher(expected: string) {
	// createPreviewLoad adds a per-load ID to local /video URLs. Rebuild that
	// exact URL, including its capability token, once per load rather than
	// comparing paths or removing arbitrary query parameters on every frame.
	const local = getLocalMediaServerPath(expected) ? new URL(expected) : null;
	return (source: string, video: Pick<HTMLVideoElement, "src" | "currentSrc"> | null) => {
		if (!video || !source || source !== video.src || source !== video.currentSrc) return false;
		if (source === expected) return true;
		if (!local) return false;
		if (local.href !== source) {
			if (!URL.canParse(source)) return false;
			const id = new URL(source).searchParams.get(PREVIEW_LOAD_QUERY);
			if (!isPreviewLoadId(id)) return false;
			local.searchParams.set(PREVIEW_LOAD_QUERY, id);
		}
		return source === local.href;
	};
}

export type HoverCompositionStatus = {
	prerequisitesReady: boolean;
	/** The last composition still represents this source and viewport. */
	canRetain: boolean;
	/** Decoders have settled, so a newly composed frame may be revealed. */
	frameValid: boolean;
	key: string;
	revision: number;
};

/** Reveal only a composition produced after all loading inputs became usable. */
export function createHoverCompositionGate({
	read,
	requestComposition,
	onVisibilityChange,
}: {
	read: () => HoverCompositionStatus;
	requestComposition: () => void;
	onVisibilityChange: (visible: boolean) => void;
}) {
	let disposed = false;
	let visible = false;
	let key: string | null = null;
	let requiredRevision = 0;
	const show = (next: boolean) => {
		if (visible === next) return;
		visible = next;
		onVisibilityChange(next);
	};
	const check = (rendered: boolean) => {
		if (disposed) return;
		const status = read();
		if (!status.prerequisitesReady) {
			key = null;
			show(false);
			return;
		}
		if (key !== status.key || (visible && !status.canRetain)) {
			show(false);
			key = status.key;
			requiredRevision = status.revision + 1;
			requestComposition();
			return;
		}
		if (visible || status.revision < requiredRevision) return;
		if (!rendered) {
			// A decoder can settle after the last paused composition. Ask for a new
			// draw rather than exposing pixels from before that resource was ready.
			if (status.canRetain && status.frameValid) {
				requiredRevision = status.revision + 1;
				requestComposition();
			}
			return;
		}
		if (status.canRetain && status.frameValid) {
			show(true);
		} else if (!status.canRetain) {
			// Layout can resize a cleared canvas before the compositor applies its pose.
			requiredRevision = status.revision + 1;
			requestComposition();
		}
	};
	onVisibilityChange(false);
	return {
		refresh: () => check(false),
		postrender: () => check(true),
		dispose() {
			disposed = true;
			show(false);
		},
	};
}
