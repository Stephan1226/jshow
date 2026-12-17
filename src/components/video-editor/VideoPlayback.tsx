import { forwardRef } from "react";
import { useCaptionFont } from "./useCaptionFont";
import { PlaybackView } from "./videoPlayback/PlaybackView";
import { resolveVideoPlaybackProps } from "./videoPlayback/playbackProps";
import type { VideoPlaybackProps, VideoPlaybackRef } from "./videoPlayback/playbackTypes";
import { usePlaybackCaptions } from "./videoPlayback/usePlaybackCaptions";
import { usePlaybackControls } from "./videoPlayback/usePlaybackControls";
import { usePlaybackCursorSettings } from "./videoPlayback/usePlaybackCursorSettings";
import { usePlaybackLayout } from "./videoPlayback/usePlaybackLayout";
import { usePlaybackLayoutEffects } from "./videoPlayback/usePlaybackLayoutEffects";
import { usePlaybackMediaEffects } from "./videoPlayback/usePlaybackMediaEffects";
import { usePlaybackOptionEffects } from "./videoPlayback/usePlaybackOptionEffects";
import { usePlaybackRenderer } from "./videoPlayback/usePlaybackRenderer";
import { usePlaybackState } from "./videoPlayback/usePlaybackState";
import { usePlaybackTicker } from "./videoPlayback/usePlaybackTicker";
import { usePlaybackTransport } from "./videoPlayback/usePlaybackTransport";
import { usePlaybackWallpaper } from "./videoPlayback/usePlaybackWallpaper";
import { usePlaybackWebcamLayout } from "./videoPlayback/usePlaybackWebcamLayout";
import { usePlaybackWebcamSync } from "./videoPlayback/usePlaybackWebcamSync";

export type { VideoPlaybackRef } from "./videoPlayback/playbackTypes";

type SessionProps = VideoPlaybackProps & { captionFont: ReturnType<typeof useCaptionFont> };

const PlaybackSession = forwardRef<VideoPlaybackRef, SessionProps>((props, ref) => {
	const input = { ...resolveVideoPlaybackProps(props), ref };
	const state = usePlaybackState({ ...input });
	const captions = usePlaybackCaptions({ ...input, ...state }, props.captionFont);
	const webcamLayout = usePlaybackWebcamLayout({ ...input, ...state });
	const layout = usePlaybackLayout({ ...input, ...state, ...webcamLayout });
	const controls = usePlaybackControls({ ...input, ...state, ...layout, ...captions });
	usePlaybackMediaEffects({ ...input, ...state });
	usePlaybackOptionEffects({ ...input, ...state });
	usePlaybackLayoutEffects({ ...input, ...state, ...layout });
	const webcamSync = usePlaybackWebcamSync({
		...input,
		...state,
		...webcamLayout,
		...layout,
	});
	usePlaybackRenderer({ ...input, ...state, ...layout });
	usePlaybackTransport({ ...input, ...state });
	usePlaybackTicker({ ...input, ...state, ...webcamLayout });
	usePlaybackCursorSettings({ ...input, ...state });
	const wallpaper = usePlaybackWallpaper({ ...input, ...state });
	return (
		<PlaybackView
			{...input}
			{...state}
			{...captions}
			{...webcamLayout}
			{...controls}
			{...webcamSync}
			{...wallpaper}
		/>
	);
});
PlaybackSession.displayName = "PlaybackSession";

type Props = VideoPlaybackProps & { sessionKey?: string };

const VideoPlayback = forwardRef<VideoPlaybackRef, Props>(({ sessionKey, ...props }, ref) => {
	// Save can reset the video player. Keep the document's font request
	// (including a queued reconnect) alive across that media reset.
	const captionFont = useCaptionFont(
		props.autoCaptionSettings,
		props.autoCaptions,
		!props.onEditAutoCaption,
	);
	return <PlaybackSession key={sessionKey} {...props} ref={ref} captionFont={captionFont} />;
});
VideoPlayback.displayName = "VideoPlayback";
export default VideoPlayback;
