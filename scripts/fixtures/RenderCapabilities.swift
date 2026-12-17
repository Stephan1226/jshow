// Report the dispatch, texture, blur and hardware encoding capabilities. A device name alone
// doesn't establish that the VM can run this particular export path.
import CoreMedia
import Metal
import MetalPerformanceShaders
import VideoToolbox

let gpu = MTLCreateSystemDefaultDevice()
let mps = gpu.map { MPSSupportsMTLDevice($0) } ?? false
let unified = gpu?.hasUnifiedMemory == true
let apple7 = gpu?.supportsFamily(.apple7) == true
var encoder: VTCompressionSession?
let options = [kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: true] as CFDictionary
let status = VTCompressionSessionCreate(
    allocator: nil, width: 1920, height: 1080, codecType: kCMVideoCodecType_H264,
    encoderSpecification: options, imageBufferAttributes: nil, compressedDataAllocator: nil,
    outputCallback: nil, refcon: nil, compressionSessionOut: &encoder)
if let encoder { VTCompressionSessionInvalidate(encoder) }
print("GPU \(gpu?.name ?? "unavailable") · unified \(unified) · MPS \(mps) · Apple7 \(apple7) · hardware H.264 \(status == noErr) (\(status))")
