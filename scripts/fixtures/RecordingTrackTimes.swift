// Linked only into the native unit probe. Exercise the recorder without starting SCStream.
extension ScreenCaptureRecorder {
    func simulateVideoTicks(_ path: String, crop: Bool, exactEnd: Bool) async throws {
        let width = 320, height = 180
        let writer = try Self.makeVideoWriter(url: URL(fileURLWithPath: path), fileType: .mp4)
        let hint = try CMVideoFormatDescription(
            videoCodecType: CMFormatDescription.MediaSubType(rawValue: crop
                ? kCVPixelFormatType_32BGRA : kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange),
            width: width, height: height
        )
        let input = Self.makeVideoInput(outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: Self.videoCompressionSettings(width: width, height: height, fps: 30),
        ], sourceVideoFormat: hint)
        writer.add(input)
        if !exactEnd {
            let audio = AVAssetWriterInput(mediaType: .audio, outputSettings: Self.audioOutputSettings(bitRate: 192_000))
            audio.expectsMediaDataInRealTime = true
            writer.add(audio)
            inlineAudioInput = audio
        }
        outputURL = writer.outputURL
        if crop {
            windowCropRect = CGRect(x: 0.25, y: 0.25, width: 0.5, height: 0.5)
            videoPixelBufferAdaptor = AVAssetWriterInputPixelBufferAdaptor(
                assetWriterInput: input, sourcePixelBufferAttributes: [
                    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
                    kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height,
                ])
        }
        assetWriter = writer
        videoInput = input
        check(writer.startWriting(), "video writer starts")
        writer.startSession(atSourceTime: .zero)
        sessionStarted = true
        isRecording = true

        // 66666 and 66700 us collapse onto one 600 Hz tick. At 60 kHz they fit,
        // but 66701 still collides, followed by a duplicate and a late callback.
        let now = CMClockGetTime(CMClockGetHostTimeClock())
        let origin = CMTimeConvertScale(now, timescale: 48_000, method: .roundTowardZero) - time(2)
        // In the silent case the last frame starts at tick 170899 and lasts
        // 2000 ticks. The movie must not truncate the end to tick 172800.
        let times = [0, 33333, 66666, 66700, 66701, 66700, 66600, 100000, 133333, 166667,
                     exactEnd ? 2_848_317 : 200000]
        for (index, micros) in times.enumerated() {
            var storage: CVPixelBuffer?
            check(CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &storage) == kCVReturnSuccess, "video buffer")
            let image = storage!
            CVPixelBufferLockBaseAddress(image, [])
            memset(CVPixelBufferGetBaseAddressOfPlane(image, 0)!, Int32(20 + 20 * index),
                   height * CVPixelBufferGetBytesPerRowOfPlane(image, 0))
            memset(CVPixelBufferGetBaseAddressOfPlane(image, 1)!, 128,
                   height * CVPixelBufferGetBytesPerRowOfPlane(image, 1) / 2)
            CVPixelBufferUnlockBaseAddress(image, [])
            let timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: 30),
                presentationTimeStamp: origin + CMTime(value: Int64(micros), timescale: 1_000_000),
                decodeTimeStamp: .invalid)
            let frame = try CMSampleBuffer(imageBuffer: image, formatDescription: CMVideoFormatDescription(imageBuffer: image),
                                           sampleTiming: timing)
            let attachments = CMSampleBufferGetSampleAttachmentsArray(frame, createIfNecessary: true)!
            let info = unsafeBitCast(CFArrayGetValueAtIndex(attachments, 0), to: NSMutableDictionary.self)
            info[SCStreamFrameInfo.status.rawValue] = SCFrameStatus.complete.rawValue
            check(await waitUntilReady(input, of: writer), "video writer ready")
            handleSampleBuffer(frame, of: .screen)
            if index == 0, let audio = inlineAudioInput {
                let pcm = sample(at: origin)
                let start = adjustedPresentationTime(for: pcm, outputType: .audio)!
                check(start == .zero, "audio and video use the same capture origin")
                appendAudioSampleBuffer(pcm, to: audio, of: writer, firstSampleTime: &firstInlineAudioSampleTime,
                    lastPresentationTime: &lastInlineAudioPresentationTime, presentationTime: start)
            }
        }
        check(frameCount == 8, "only distinct increasing video ticks accepted")
        if exactEnd {
            check(lastVideoPresentationTime == CMTime(value: 170_899, timescale: 60_000), "last real frame")
            // Stop partway through that frame. The writer must retain its full duration.
            stopTimelineTime = time(2.875)
            _ = try await finishCapture()
            return
        }
        // The last image has been still for more than a second. Use the actual idle
        // append and stop paths, including the tail frame and AAC silence padding.
        check(await waitUntilReady(input, of: writer), "idle writer ready")
        appendStillFrameIfIdle()
        check(lastVideoPresentationTime > time(1), "still frame appended")
        _ = try await stopCapture()
        check(writer.status == .completed, "MP4 finalized")
    }
}
