// Compiled only in the temporary recording smoke-test target.
extension ScreenCaptureRecorder {
    func emitPattern(width: Int, height: Int, fps: Int) {
        var previousResume: CMTime?
        var resumeCount = 0
        let timer = DispatchSource.makeTimerSource(queue: self.queue)
        timer.schedule(deadline: .now(), repeating: 1.0 / Double(fps))
        timer.setEventHandler { [weak self] in
            guard let self, self.isRecording else { timer.cancel(); return }
            // The HUD warms up the writer before countdown and resumes once
            // automatically. The second resume comes from the user's button.
            if let resume = self.lastResumeHostTime, previousResume != resume {
                previousResume = resume
                resumeCount += 1
            }
            var storage: CVPixelBuffer?
            let status = CVPixelBufferCreate(
                nil, width, height, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &storage
            )
            guard status == kCVReturnSuccess, let image = storage else {
                fatalError("Cannot allocate test frame")
            }
            CVPixelBufferLockBaseAddress(image, [])
            let plane = CVPixelBufferGetBaseAddressOfPlane(image, 0)!
            let row = CVPixelBufferGetBytesPerRowOfPlane(image, 0)
            // A moving white bar on dark/light gray. Paused frames are black
            // and must never appear in the resulting recording.
            memset(plane, self.isPaused ? 16 : (resumeCount < 2 ? 48 : 178), row * height)
            let xpos = (self.frameCount * 4) % (width - 48)
            for y in 0..<height { memset(plane.advanced(by: y * row + xpos), 235, 48) }
            memset(CVPixelBufferGetBaseAddressOfPlane(image, 1)!, 128,
                   CVPixelBufferGetBytesPerRowOfPlane(image, 1) * height / 2)
            CVPixelBufferUnlockBaseAddress(image, [])
            var format: CMVideoFormatDescription?
            CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: image, formatDescriptionOut: &format)
            var timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: CMTimeScale(fps)),
                presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()), decodeTimeStamp: .invalid)
            var frame: CMSampleBuffer?
            CMSampleBufferCreateReadyWithImageBuffer(allocator: nil, imageBuffer: image, formatDescription: format!,
                                                     sampleTiming: &timing, sampleBufferOut: &frame)
            guard let frame, let attachments = CMSampleBufferGetSampleAttachmentsArray(frame, createIfNecessary: true)
                else { fatalError("Missing frame attachments") }
            let info = unsafeBitCast(CFArrayGetValueAtIndex(attachments, 0), to: NSMutableDictionary.self)
            info[SCStreamFrameInfo.status.rawValue] = SCFrameStatus.complete.rawValue
            self.handleSampleBuffer(frame, of: .screen)
        }
        timer.resume()
    }
}
