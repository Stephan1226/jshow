// Compiled only in the temporary recording smoke-test target.
extension ScreenCaptureRecorder {
    func emitPattern(width: Int, height: Int, fps: Int) {
        var previousResume: CMTime?
        var resumeCount = 0
        // The test helper has no live SCStream to keep its background timer
        // responsive. Request prompt delivery without changing system settings.
        let activity = ProcessInfo.processInfo.beginActivity(
            options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical],
            reason: "Provide real-time frames for the jshow recording test"
        )
        var generated = 0
        var accepted = 0
        var pausedInput = 0
        var pausedAccepted = 0
        let timer = DispatchSource.makeTimerSource(flags: .strict, queue: self.queue)
        timer.setCancelHandler { ProcessInfo.processInfo.endActivity(activity) }
        timer.schedule(deadline: .now(), repeating: .nanoseconds(1_000_000_000 / fps),
                       leeway: .nanoseconds(0))
        timer.setEventHandler { [weak self] in
            guard let self, self.isRecording else { timer.cancel(); return }
            // The HUD warms up the writer before countdown and resumes once
            // automatically. The second resume comes from the user's button.
            if let resume = self.lastResumeHostTime, previousResume != resume {
                previousResume = resume
                resumeCount += 1
                if resumeCount == 2 {
                    print("Fixture pause generated=\(pausedInput) accepted=\(pausedAccepted)")
                    fflush(stdout)
                }
                generated = 0
                accepted = 0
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
            let before = self.frameCount
            self.handleSampleBuffer(frame, of: .screen)
            if self.isPaused && resumeCount == 1 {
                pausedInput += 1
                if self.frameCount > before { pausedAccepted += 1 }
            } else if !self.isPaused {
                generated += 1
                if self.frameCount > before { accepted += 1 }
                if generated == 1 || generated % 15 == 0 {
                    print("Fixture frames generated=\(generated) accepted=\(accepted) resumes=\(resumeCount)")
                    fflush(stdout)
                }
            }
        }
        timer.resume()
    }
}
