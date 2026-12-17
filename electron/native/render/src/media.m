// Framework interop only. Rust owns the render plan, samples, frame deadlines,
// bounded queue and error policy. Every exported +1 object is paired with drop.
#import <AVFoundation/AVFoundation.h>
#import <CoreVideo/CoreVideo.h>
#import <ImageIO/ImageIO.h>
#import <Metal/Metal.h>
#import <MetalPerformanceShaders/MetalPerformanceShaders.h>
#import <VideoToolbox/VideoToolbox.h>

@interface Media : NSObject {
  @public
    AVURLAsset *asset;
    AVAssetTrack *video;
    AVAssetReader *reader;
    AVAssetReaderTrackOutput *track;
    AVAssetWriter *writer;
    AVAssetWriterInput *input;
    AVAssetWriterInputPixelBufferAdaptor *adaptor;
    id<MTLDevice> device;
    BOOL uniformGroups;
    id<MTLCommandQueue> queue;
    id<MTLComputePipelineState> composite, prepareLuma, drawIdle, softenIdle;
    id<MTLTexture> idleA, idleB;
    id<MTLTexture> screenLuma;
    id<MTLTexture> background, atlas, captions;
    CVMetalTextureCacheRef cache;
    NSString *transfer;
    int32_t fps;
    uint32_t width, height, idleCapacity;
}
@end

@implementation Media
- (void)dealloc {
    if (reader.status == AVAssetReaderStatusReading)
        [reader cancelReading];
    if (writer.status == AVAssetWriterStatusWriting)
        [writer cancelWriting];
    if (cache)
        CFRelease(cache);
}
@end

@interface Pending : NSObject {
  @public
    CVPixelBufferRef source, output;
    CVMetalTextureRef textures[4];
    id<MTLCommandBuffer> commands;
}
@end
@implementation Pending
- (void)dealloc {
    if (commands.status == MTLCommandBufferStatusCommitted ||
        commands.status == MTLCommandBufferStatusScheduled)
        [commands waitUntilCompleted];
    for (int i = 0; i < 4; ++i)
        if (textures[i])
            CFRelease(textures[i]);
    if (source)
        CVPixelBufferRelease(source);
    if (output)
        CVPixelBufferRelease(output);
}
@end

static void report(NSString *description, NSError *error) {
    fprintf(stderr, "%s%s%s\n", description.UTF8String, error ? ": " : "",
            error ? error.localizedDescription.UTF8String : "");
}

static id<MTLTexture> imageTexture(id<MTLDevice> device, const char *path, BOOL exact) {
    CGImageRef image = NULL;
    size_t width = 1, height = 1;
    if (*path) {
        NSURL *url = [NSURL fileURLWithPath:@(path)];
        CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)url, NULL);
        if (!src)
            return nil;
        NSDictionary *props = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(src, 0, NULL));
        size_t w = [props[(__bridge id)kCGImagePropertyPixelWidth] unsignedIntegerValue];
        size_t h = [props[(__bridge id)kCGImagePropertyPixelHeight] unsignedIntegerValue];
        if (w && h && w <= 32768 && h <= 32768 && w * h <= 100000000) {
            NSDictionary *options = @{
                (__bridge id)kCGImageSourceCreateThumbnailFromImageAlways : @YES,
                (__bridge id)kCGImageSourceCreateThumbnailWithTransform : @YES,
                (__bridge id)kCGImageSourceThumbnailMaxPixelSize : @(MIN(8192, MAX(w, h)))
            };
            image = CGImageSourceCreateThumbnailAtIndex(src, 0, (__bridge CFDictionaryRef)options);
        }
        CFRelease(src);
        if (!image)
            return nil;
        width = CGImageGetWidth(image);
        height = CGImageGetHeight(image);
        if (exact && (w != width || h != height)) {
            CGImageRelease(image);
            return nil;
        }
    }

    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef ctx = CGBitmapContextCreate(NULL, width, height, 8, width * 4, space,
                                             kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
    CGColorSpaceRelease(space);
    if (!ctx) {
        if (image)
            CGImageRelease(image);
        return nil;
    }
    CGContextClearRect(ctx, CGRectMake(0, 0, width, height));
    if (image) {
        CGContextDrawImage(ctx, CGRectMake(0, 0, width, height), image);
        CGImageRelease(image);
    }
    MTLTextureDescriptor *desc =
        [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                           width:width
                                                          height:height
                                                       mipmapped:NO];
    desc.usage = MTLTextureUsageShaderRead;
    desc.storageMode = device.hasUnifiedMemory ? MTLStorageModeShared : MTLStorageModeManaged;
    id<MTLTexture> texture = [device newTextureWithDescriptor:desc];
    [texture replaceRegion:MTLRegionMake2D(0, 0, width, height)
               mipmapLevel:0
                 withBytes:CGBitmapContextGetData(ctx)
               bytesPerRow:width * 4];
    CGContextRelease(ctx);
    return texture;
}

static id<MTLTexture> captionTexture(id<MTLDevice> device, const uint8_t *pixels, uint32_t width,
                                      uint32_t height) {
    MTLTextureDescriptor *desc =
        [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                           width:width
                                                          height:height
                                                       mipmapped:NO];
    desc.usage = MTLTextureUsageShaderRead;
    desc.storageMode = device.hasUnifiedMemory ? MTLStorageModeShared : MTLStorageModeManaged;
    id<MTLTexture> texture = [device newTextureWithDescriptor:desc];
    [texture replaceRegion:MTLRegionMake2D(0, 0, width, height)
               mipmapLevel:0
                 withBytes:pixels
               bytesPerRow:width * 4];
    return texture;
}

static void dispatchGrid(Media *m, id<MTLComputeCommandEncoder> encoder, id<MTLComputePipelineState> pipeline,
                         NSUInteger width, NSUInteger height) {
    NSUInteger columns = pipeline.threadExecutionWidth;
    NSUInteger rows = MIN(8, pipeline.maxTotalThreadsPerThreadgroup / columns);
    MTLSize group = MTLSizeMake(columns, rows, 1);
    if (m->uniformGroups) {
        // Guest GPUs can require full groups. The shader discards the
        // extra threads in the last column and row before touching memory.
        MTLSize groups = MTLSizeMake((width + columns - 1) / columns, (height + rows - 1) / rows, 1);
        [encoder dispatchThreadgroups:groups threadsPerThreadgroup:group];
    } else {
        [encoder dispatchThreads:MTLSizeMake(width, height, 1) threadsPerThreadgroup:group];
    }
    [encoder endEncoding];
}

static BOOL prepareGraphics(Media *m, const char *metal, const char *wallpaper, const char *cursor,
                            const uint8_t *captions, uint32_t captionWidth, uint32_t captionHeight,
                            uint32_t color, float blur) {
    m->device = MTLCreateSystemDefaultDevice();
    if (!m->device)
        return NO;
    m->uniformGroups = ![m->device supportsFamily:MTLGPUFamilyApple7];
    MTLCompileOptions *options = nil;
    if (m->uniformGroups) {
#if defined(__arm64__)
        // The paravirtual GPU on an Apple Silicon Mac does not advertise
        // Apple7. Keep the same kernels, textures and hardware codec.
        options = [MTLCompileOptions new];
        options.preprocessorMacros = @{@"JSHOW_UNIFORM_GROUPS" : @1};
#else
        return NO;
#endif
    }
    m->queue = [m->device newCommandQueue];
    if (!m->queue || CVMetalTextureCacheCreate(NULL, NULL, m->device, NULL, &m->cache) != kCVReturnSuccess)
        return NO;
    NSError *error = nil;
    id<MTLLibrary> lib = [m->device newLibraryWithSource:@(metal) options:options error:&error];
    if (!lib) {
        report(@"Metal library", error);
        return NO;
    }
    m->composite = [m->device newComputePipelineStateWithFunction:[lib newFunctionWithName:@"composite"]
                                                            error:&error];
    m->prepareLuma =
        [m->device newComputePipelineStateWithFunction:[lib newFunctionWithName:@"prepareLuma"]
                                                 error:&error];
    m->drawIdle =
        [m->device newComputePipelineStateWithFunction:[lib newFunctionWithName:@"drawIdlePointer"]
                                                 error:&error];
    m->softenIdle =
        [m->device newComputePipelineStateWithFunction:[lib newFunctionWithName:@"softenIdlePointer"]
                                                 error:&error];
    if (!m->composite || !m->prepareLuma || !m->drawIdle || !m->softenIdle) {
        report(@"Metal compositor", error);
        return NO;
    }
    id<MTLComputePipelineState> prepare =
        [m->device newComputePipelineStateWithFunction:[lib newFunctionWithName:@"backdrop"] error:&error];
    if (!prepare) {
        report(@"Metal background", error);
        return NO;
    }

    id<MTLTexture> image = imageTexture(m->device, wallpaper, NO);
    m->atlas = imageTexture(m->device, cursor, YES);
    m->captions = captions ? captionTexture(m->device, captions, captionWidth, captionHeight) : m->atlas;
    MTLTextureDescriptor *desc =
        [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                           width:m->width
                                                          height:m->height
                                                       mipmapped:NO];
    desc.storageMode = MTLStorageModePrivate;
    desc.usage = MTLTextureUsageShaderWrite | MTLTextureUsageShaderRead;
    m->background = [m->device newTextureWithDescriptor:desc];
    if (!image || !m->atlas || !m->captions || !m->background)
        return NO;

    id<MTLCommandBuffer> commands = [m->queue commandBuffer];
    id<MTLComputeCommandEncoder> encoder = [commands computeCommandEncoder];
    if (!encoder)
        return NO;
    [encoder setComputePipelineState:prepare];
    [encoder setTexture:image atIndex:0];
    [encoder setTexture:m->background atIndex:1];
    float rgb[4] = {((color >> 16) & 255) / 255.f, ((color >> 8) & 255) / 255.f, (color & 255) / 255.f,
                    ceilf(blur * 2)};
    [encoder setBytes:rgb length:sizeof(rgb) atIndex:0];
    uint32_t use709 = [m->transfer isEqualToString:AVVideoTransferFunction_ITU_R_709_2];
    [encoder setBytes:&use709 length:sizeof(use709) atIndex:1];
    dispatchGrid(m, encoder, prepare, m->width, m->height);
    if (*wallpaper && blur > 0.01f) {
        if (!MPSSupportsMTLDevice(m->device)) {
            report(@"Metal device does not support MPS wallpaper blur", nil);
            return NO;
        }
        MPSImageGaussianBlur *filter = [[MPSImageGaussianBlur alloc] initWithDevice:m->device sigma:blur];
        filter.edgeMode = MPSImageEdgeModeClamp;
        id<MTLTexture> blurred = [m->device newTextureWithDescriptor:desc];
        if (!blurred || !filter)
            return NO;
        [filter encodeToCommandBuffer:commands sourceTexture:m->background destinationTexture:blurred];
        m->background = blurred;
    }
    [commands commit];
    [commands waitUntilCompleted];
    return commands.status == MTLCommandBufferStatusCompleted;
}

static NSDictionary *pixelFormat(void) {
    return @{
        (__bridge id)kCVPixelBufferPixelFormatTypeKey : @(kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange),
        (__bridge id)kCVPixelBufferMetalCompatibilityKey : @YES,
        (__bridge id)kCVPixelBufferIOSurfacePropertiesKey : @{}
    };
}

static BOOL startReader(Media *m, double startMs) {
    NSError *error = nil;
    if (m->reader.status == AVAssetReaderStatusReading)
        [m->reader cancelReading];
    m->reader = [AVAssetReader assetReaderWithAsset:m->asset error:&error];
    if (!m->reader) {
        report(@"AVAssetReader", error);
        return NO;
    }
    m->track = [AVAssetReaderTrackOutput assetReaderTrackOutputWithTrack:m->video
                                                          outputSettings:pixelFormat()];
    m->track.alwaysCopiesSampleData = NO;
    if (![m->reader canAddOutput:m->track])
        return NO;
    [m->reader addOutput:m->track];
    if (startMs > 0) {
        CMTime start = CMTimeMakeWithSeconds(startMs / 1000.0, 1000000);
        m->reader.timeRange = CMTimeRangeFromTimeToTime(start, CMTimeRangeGetEnd(m->video.timeRange));
    }
    if (![m->reader startReading]) {
        report(@"Start decoding", m->reader.error);
        return NO;
    }
    return YES;
}

static BOOL prepareReader(Media *m, const char *source, double *endMs) {
    AVURLAsset *asset = [AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:@(source)]
                                            options:@{
                                                AVURLAssetPreferPreciseDurationAndTimingKey : @YES
                                            }];
    NSArray<AVAssetTrack *> *tracks = [asset tracksWithMediaType:AVMediaTypeVideo];
    AVAssetTrack *video = tracks.firstObject;
    if (tracks.count != 1 || !CGAffineTransformIsIdentity(video.preferredTransform) ||
        [video hasMediaCharacteristic:AVMediaCharacteristicContainsHDRVideo] ||
        [video hasMediaCharacteristic:AVMediaCharacteristicContainsAlphaChannel] ||
        fabs(CMTimeGetSeconds(video.timeRange.start)) > 0.05) {
        report(@"Unsupported track count, transform, dynamic range or start time", nil);
        return NO;
    }
    // The macOS recorder uses sRGB on macOS 15+. Preserve its transfer
    // function. Never relabel a wide-gamut, HDR or anamorphic source.
    m->transfer = AVVideoTransferFunction_ITU_R_709_2;
    if (video.formatDescriptions.count != 1)
        return NO;
    CMFormatDescriptionRef format = (__bridge CMFormatDescriptionRef)video.formatDescriptions.firstObject;
    FourCharCode codec = CMFormatDescriptionGetMediaSubType(format);
    if (codec != kCMVideoCodecType_H264 && codec != kCMVideoCodecType_HEVC)
        return NO;
    CFTypeRef primaries =
        CMFormatDescriptionGetExtension(format, kCMFormatDescriptionExtension_ColorPrimaries);
    CFTypeRef transfer =
        CMFormatDescriptionGetExtension(format, kCMFormatDescriptionExtension_TransferFunction);
    if (primaries && !CFEqual(primaries, kCVImageBufferColorPrimaries_ITU_R_709_2))
        return NO;
    if (transfer && CFEqual(transfer, kCVImageBufferTransferFunction_sRGB)) {
        if (@available(macOS 15, *)) {
            m->transfer = AVVideoTransferFunction_IEC_sRGB;
        } else {
            return NO;
        }
    } else if (transfer && !CFEqual(transfer, kCVImageBufferTransferFunction_ITU_R_709_2)) {
        return NO;
    }
    CMVideoDimensions encoded = CMVideoFormatDescriptionGetDimensions(format);
    CGSize display = CMVideoFormatDescriptionGetPresentationDimensions(format, true, true);
    if (fabs(display.width - encoded.width) > 0.01 || fabs(display.height - encoded.height) > 0.01)
        return NO;
    *endMs = CMTimeGetSeconds(CMTimeRangeGetEnd(video.timeRange)) * 1000.0;
    if (!isfinite(*endMs) || *endMs <= 0)
        return NO;
    m->asset = asset;
    m->video = video;
    return startReader(m, 0);
}

int js_seek(void *context, double startMs) {
    @autoreleasepool {
        return startReader((__bridge Media *)context, startMs) ? 1 : 0;
    }
}

static BOOL prepareWriter(Media *m, const char *destination, uint32_t bitrate) {
    NSError *error = nil;
    m->writer = [AVAssetWriter assetWriterWithURL:[NSURL fileURLWithPath:@(destination)]
                                         fileType:AVFileTypeMPEG4
                                            error:&error];
    if (!m->writer) {
        report(@"Create MP4", error);
        return NO;
    }
    m->writer.shouldOptimizeForNetworkUse = YES;
    NSDictionary *settings = @{
        AVVideoCodecKey : AVVideoCodecTypeH264,
        AVVideoWidthKey : @(m->width),
        AVVideoHeightKey : @(m->height),
        AVVideoColorPropertiesKey : @{
            AVVideoColorPrimariesKey : AVVideoColorPrimaries_ITU_R_709_2,
            AVVideoTransferFunctionKey : m->transfer,
            AVVideoYCbCrMatrixKey : AVVideoYCbCrMatrix_ITU_R_709_2
        },
        AVVideoEncoderSpecificationKey :
            @{(__bridge id)kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder : @YES},
        AVVideoCompressionPropertiesKey : @{
            AVVideoAverageBitRateKey : @(bitrate),
            AVVideoExpectedSourceFrameRateKey : @(m->fps),
            AVVideoMaxKeyFrameIntervalKey : @(m->fps * 2),
            AVVideoProfileLevelKey : AVVideoProfileLevelH264HighAutoLevel
        }
    };
    if (![m->writer canApplyOutputSettings:settings forMediaType:AVMediaTypeVideo])
        return NO;
    m->input = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:settings];
    m->input.expectsMediaDataInRealTime = NO;
    NSMutableDictionary *attributes = [pixelFormat() mutableCopy];
    attributes[(__bridge id)kCVPixelBufferWidthKey] = @(m->width);
    attributes[(__bridge id)kCVPixelBufferHeightKey] = @(m->height);
    m->adaptor = [AVAssetWriterInputPixelBufferAdaptor
        assetWriterInputPixelBufferAdaptorWithAssetWriterInput:m->input
                                   sourcePixelBufferAttributes:attributes];
    if (!m->adaptor || ![m->writer canAddInput:m->input])
        return NO;
    [m->writer addInput:m->input];
    if (![m->writer startWriting]) {
        report(@"Start VideoToolbox", m->writer.error);
        return NO;
    }
    [m->writer startSessionAtSourceTime:kCMTimeZero];
    return m->adaptor.pixelBufferPool != NULL;
}

void *js_open(const char *source, const char *destination, const char *wallpaper, const char *cursor,
              const uint8_t *captions, uint32_t captionWidth, uint32_t captionHeight,
              uint32_t idleCapacity, const char *metal, uint32_t width, uint32_t height, int32_t fps,
              uint32_t bitrate, uint32_t color, float blur, uint32_t *atlasSize, double *endMs) {
    @autoreleasepool {
        Media *m = [Media new];
        m->idleCapacity = idleCapacity;
        m->width = width;
        m->height = height;
        m->fps = fps;
        if (!prepareReader(m, source, endMs) ||
            !prepareGraphics(m, metal, wallpaper, cursor, captions, captionWidth, captionHeight, color,
                             blur) ||
            !prepareWriter(m, destination, bitrate))
            return NULL;
        atlasSize[0] = (uint32_t)m->atlas.width;
        atlasSize[1] = (uint32_t)m->atlas.height;
        return (__bridge_retained void *)m;
    }
}

// Return codes distinguish real EOF from corrupt or undecodable input.
int js_read(void *context, void **out, double *pts, double *duration, uint32_t *size) {
    @autoreleasepool {
        Media *m = (__bridge Media *)context;
        CMSampleBufferRef sample = [m->track copyNextSampleBuffer];
        if (!sample) {
            if (m->reader.status == AVAssetReaderStatusCompleted)
                return 0;
            report(@"Decode frame", m->reader.error);
            return -1;
        }
        CVPixelBufferRef pixel = CMSampleBufferGetImageBuffer(sample);
        if (!pixel ||
            CVPixelBufferGetPixelFormatType(pixel) != kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange) {
            CFRelease(sample);
            return -1;
        }
        size[0] = (uint32_t)CVPixelBufferGetWidth(pixel);
        size[1] = (uint32_t)CVPixelBufferGetHeight(pixel);
        *pts = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sample)) * 1000.0;
        *duration = CMTimeGetSeconds(CMSampleBufferGetDuration(sample)) * 1000.0;
        *out = CVPixelBufferRetain(pixel);
        CFRelease(sample);
        return 1;
    }
}

void js_release_pixel(void *pixel) { CVPixelBufferRelease((CVPixelBufferRef)pixel); }

static BOOL mapPlane(Media *m, Pending *job, int plane, BOOL output) {
    CVPixelBufferRef pixel = output ? job->output : job->source;
    NSDictionary *attrs = @{
        (__bridge id)
        kCVMetalTextureUsage : @(output ? MTLTextureUsageShaderWrite : MTLTextureUsageShaderRead)
    };
    CVMetalTextureRef *texture = &job->textures[plane + (output ? 2 : 0)];
    CVReturn result = CVMetalTextureCacheCreateTextureFromImage(
        NULL, m->cache, pixel, (__bridge CFDictionaryRef)attrs,
        plane ? MTLPixelFormatRG8Unorm : MTLPixelFormatR8Unorm,
        CVPixelBufferGetWidthOfPlane(pixel, plane), CVPixelBufferGetHeightOfPlane(pixel, plane), plane,
        texture);
    if (result != kCVReturnSuccess || !*texture)
        return NO;
    return CVMetalTextureGetTexture(*texture) != nil;
}

static const NSUInteger frameBytes = 52 * sizeof(float);

// The same command queue tracks all uses of these private scratch textures.
// They are allocated only on a partial fade, at most 2 x 2048 x 2048 x 4 B.
static BOOL rasterizeIdlePointer(Media *m, Pending *job, const float *params) {
    // Frame.idle stores strength, tile origin x and y, then the tile side.
    if (!(params[51] > 0 && params[51] <= m->idleCapacity && m->idleCapacity <= 2048))
        return NO;
    NSUInteger side = (NSUInteger)params[51];
    if (!m->idleA) {
        // Keep one pair even when up to three command buffers are in flight.
        NSUInteger capacity = m->idleCapacity;
        MTLTextureDescriptor *desc =
            [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                               width:capacity
                                                              height:capacity
                                                           mipmapped:NO];
        desc.storageMode = MTLStorageModePrivate;
        desc.usage = MTLTextureUsageShaderWrite | MTLTextureUsageShaderRead;
        m->idleA = [m->device newTextureWithDescriptor:desc];
        m->idleB = [m->device newTextureWithDescriptor:desc];
        if (!m->idleA || !m->idleB)
            return NO;
    }
    id<MTLComputeCommandEncoder> encoder = [job->commands computeCommandEncoder];
    if (!encoder)
        return NO;
    [encoder setComputePipelineState:m->drawIdle];
    [encoder setTexture:m->atlas atIndex:0];
    [encoder setTexture:m->idleA atIndex:1];
    [encoder setBytes:params length:frameBytes atIndex:0];
    dispatchGrid(m, encoder, m->drawIdle, side, side);
    for (uint32_t pass = 0; pass < 4; pass++) {
        uint32_t axis = pass / 2;
        encoder = [job->commands computeCommandEncoder];
        if (!encoder)
            return NO;
        [encoder setComputePipelineState:m->softenIdle];
        [encoder setTexture:pass % 2 ? m->idleB : m->idleA atIndex:0];
        [encoder setTexture:pass % 2 ? m->idleA : m->idleB atIndex:1];
        [encoder setBytes:params length:frameBytes atIndex:0];
        [encoder setBytes:&axis length:sizeof(axis) atIndex:1];
        dispatchGrid(m, encoder, m->softenIdle, side, side);
    }
    return YES;
}

// One private R8 surface per export. Tracked hazards on the same command queue
// order reads and writes even with several frames pending at the encoder.
static BOOL rasterizeLuma(Media *m, Pending *job, const float *params) {
    if (!m->screenLuma) {
        MTLTextureDescriptor *desc =
            [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatR8Unorm
                                                               width:m->width
                                                              height:m->height
                                                           mipmapped:NO];
        desc.storageMode = MTLStorageModePrivate;
        desc.usage = MTLTextureUsageShaderWrite | MTLTextureUsageShaderRead;
        m->screenLuma = [m->device newTextureWithDescriptor:desc];
        if (!m->screenLuma)
            return NO;
    }
    id<MTLComputeCommandEncoder> encoder = [job->commands computeCommandEncoder];
    if (!encoder)
        return NO;
    [encoder setComputePipelineState:m->prepareLuma];
    [encoder setTexture:CVMetalTextureGetTexture(job->textures[0]) atIndex:0];
    [encoder setTexture:m->screenLuma atIndex:1];
    [encoder setBytes:params length:frameBytes atIndex:0];
    dispatchGrid(m, encoder, m->prepareLuma, m->width, m->height);
    return YES;
}

void *js_submit(void *context, void *pixel, const float *params, size_t suppliedBytes) {
    if (suppliedBytes != frameBytes)
        return NULL;
    @autoreleasepool {
        Media *m = (__bridge Media *)context;
        Pending *job = [Pending new];
        job->source = CVPixelBufferRetain((CVPixelBufferRef)pixel);
        CFTypeRef matrix = CVBufferCopyAttachment(job->source, kCVImageBufferYCbCrMatrixKey, NULL);
        uint32_t matrix601 = matrix && CFEqual(matrix, kCVImageBufferYCbCrMatrix_ITU_R_601_4);
        BOOL known = !matrix || matrix601 || CFEqual(matrix, kCVImageBufferYCbCrMatrix_ITU_R_709_2);
        if (matrix)
            CFRelease(matrix);
        if (!known) {
            report(@"Unsupported input color space", nil);
            return NULL;
        }
        if (CVPixelBufferPoolCreatePixelBuffer(NULL, m->adaptor.pixelBufferPool, &job->output) !=
            kCVReturnSuccess)
            return NULL;
        job->commands = [m->queue commandBuffer];
        if (!mapPlane(m, job, 0, NO) || !mapPlane(m, job, 1, NO) || !mapPlane(m, job, 0, YES) ||
            !mapPlane(m, job, 1, YES)) {
            report(@"Cannot map video planes to Metal", nil);
            return NULL;
        }
        BOOL fading = params[48] > 0;
        if (fading && !rasterizeIdlePointer(m, job, params)) {
            report(@"Cannot prepare idle pointer texture", nil);
            return NULL;
        }
        // Frame.camera.zw contains the radial strength and pan pair count.
        BOOL moving = params[2] > 0.0001f || params[3] > 0;
        if (moving && !rasterizeLuma(m, job, params)) {
            report(@"Cannot prepare camera texture", nil);
            return NULL;
        }
        id<MTLComputeCommandEncoder> encoder = [job->commands computeCommandEncoder];
        if (!encoder)
            return NULL;
        [encoder setComputePipelineState:m->composite];
        [encoder setTexture:CVMetalTextureGetTexture(job->textures[0]) atIndex:0];
        [encoder setTexture:CVMetalTextureGetTexture(job->textures[1]) atIndex:1];
        [encoder setTexture:CVMetalTextureGetTexture(job->textures[2]) atIndex:4];
        [encoder setTexture:CVMetalTextureGetTexture(job->textures[3]) atIndex:5];
        [encoder setTexture:moving ? m->screenLuma : m->background atIndex:6];
        [encoder setTexture:m->background atIndex:2];
        [encoder setTexture:m->atlas atIndex:3];
        [encoder setTexture:m->captions atIndex:7];
        [encoder setTexture:fading ? m->idleA : m->background atIndex:8];
        [encoder setBytes:params length:frameBytes atIndex:0];
        [encoder setBytes:&matrix601 length:sizeof(matrix601) atIndex:1];
        uint32_t use709 = [m->transfer isEqualToString:AVVideoTransferFunction_ITU_R_709_2];
        [encoder setBytes:&use709 length:sizeof(use709) atIndex:2];
        dispatchGrid(m, encoder, m->composite, m->width / 2, m->height / 2);
        [job->commands commit];
        return (__bridge_retained void *)job;
    }
}

int js_append(void *context, void *pending, uint32_t frame) {
    @autoreleasepool {
        Media *m = (__bridge Media *)context;
        Pending *job = (__bridge Pending *)pending;
        [job->commands waitUntilCompleted];
        if (job->commands.status != MTLCommandBufferStatusCompleted) {
            report(@"Metal frame", job->commands.error);
            return 0;
        }
        CFTimeInterval start = NSProcessInfo.processInfo.systemUptime;
        while (!m->input.readyForMoreMediaData) {
            if (m->writer.status != AVAssetWriterStatusWriting ||
                NSProcessInfo.processInfo.systemUptime - start > 30) {
                report(@"VideoToolbox backpressure", m->writer.error);
                return 0;
            }
            [NSThread sleepForTimeInterval:0.0005];
        }
        if (![m->adaptor appendPixelBuffer:job->output withPresentationTime:CMTimeMake(frame, m->fps)]) {
            report(@"VideoToolbox append", m->writer.error);
            return 0;
        }
        return 1;
    }
}

int js_finish(void *context, uint32_t count) {
    @autoreleasepool {
        Media *m = (__bridge Media *)context;
        [m->writer endSessionAtSourceTime:CMTimeMake(count, m->fps)];
        [m->input markAsFinished];
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        [m->writer finishWritingWithCompletionHandler:^{
            dispatch_semaphore_signal(done);
        }];
        if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC)) != 0 ||
            m->writer.status != AVAssetWriterStatusCompleted) {
            report(@"Finish MP4", m->writer.error);
            return 0;
        }
        return 1;
    }
}

void js_drop(void *retained) {
    @autoreleasepool {
        (void)CFBridgingRelease(retained);
    }
}
