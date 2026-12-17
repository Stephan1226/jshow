#include <metal_stdlib>
using namespace metal;

struct Frame {
    float4 camera;
    float4 pan;
    float4 rect;
    float4 crop;
    float4 effects;
    float4 pointer;
    float4 atlas;
    float4 rotation;
    float4 motion;
    float4 pointerStyle;
    float4 captionPose;
    float4 captionRect;
    float4 idle;
};

constexpr sampler bilinear(coord::normalized, address::clamp_to_edge, filter::linear);

// Artwork, including CSS colors and the premultiplied cursor atlas, is sRGB.
float3 artwork(float3 srgb, uint use709) {
    if (!use709) return srgb;
    float3 linear = select(pow((srgb+0.055)/1.055,2.4),srgb/12.92,srgb <= 0.04045);
    return select(1.099*pow(linear,0.45)-0.099,4.5*linear,linear < 0.018);
}

// Clamp to valid texel centers on each plane, not merely the texture edge.
// Otherwise magnification blends excluded pixels into the edge of a crop.
float2 cropped(float2 uv, float4 crop, float2 size) {
    float2 lo = ceil(crop.xy*size-0.001) + 0.5;
    float2 hi = floor((crop.xy+crop.zw)*size+0.001) - 0.5;
    float2 mid = (lo + hi) * 0.5;
    return clamp(uv*size,min(lo,mid),max(hi,mid)) / size;
}

// The background is static in screen space. Resample / blur it once per export.
kernel void backdrop(texture2d<float, access::sample> image [[texture(0)]],
                     texture2d<float, access::write> dst [[texture(1)]],
                     constant float4 &color [[buffer(0)]],
                     constant uint &use709 [[buffer(1)]],
                     uint2 gid [[thread_position_in_grid]]) {
#ifdef JSHOW_UNIFORM_GROUPS
    if (gid.x >= dst.get_width() || gid.y >= dst.get_height()) return;
#endif
    float2 outputSize = float2(dst.get_width(), dst.get_height());
    float2 imageSize = float2(image.get_width(), image.get_height());
    float2 fit = (outputSize + 2.0 * color.w) / imageSize;
    float2 uv = ((float2(gid) + 0.5) - 0.5 * outputSize) / (imageSize * max(fit.x,fit.y)) + 0.5;
    float4 pixel = image.sample(bilinear,uv);
    dst.write(float4(artwork(pixel.rgb + (1.0 - pixel.a) * color.rgb,use709), 1.0),gid);
}

// The preview draws exponent-four superellipse corners.
float distance_to_mask(float2 p, float2 halfSize, float radius) {
    float2 d = abs(p) - halfSize + radius;
    float2 q = max(d,0.0);
    float2 q2 = q*q;
    return min(max(d.x,d.y),0.0) + sqrt(sqrt(dot(q2,q2))) - radius;
}

float shadow(float2 p, float2 halfSize, float radius, float strength, float scale) {
    if (strength == 0.0) return 1.0;
    float s = strength * scale;
    float ambient = distance_to_mask(p-float2(0,12.0*s),halfSize,radius)/(28.0*s);
    float contact = distance_to_mask(p-float2(0,2.0*s),halfSize,radius)/(3.0*s);
    // Approximate the two Gaussian edge integrals used by the canvas preview.
    return (1.0-strength*0.24/(1.0+exp(1.7*ambient))) *
           (1.0-strength*0.38/(1.0+exp(1.7*contact)));
}

float3 rgb_to_yuv(float3 rgb) {
    float y = dot(rgb,float3(0.2126,0.7152,0.0722));
    return float3(y,(rgb.b-y)/1.8556,(rgb.r-y)/1.5748);
}

// The whole sprite is rotated about its hotspot, including shadow and bounce.
// Input pixels are premultiplied RGBA, as in the preview.
float4 icon(texture2d<float, access::sample> atlas, constant Frame &f, float2 p) {
    float2 v = p - f.pointer.xy - f.rotation.xy;
    float c = f.rotation.z, s = f.rotation.w;
    float2 pos = (float2(c*v.x+s*v.y,-s*v.x+c*v.y) + f.rotation.xy) / f.pointer.zw;
    if (any(pos < 0.0) || any(pos >= 1.0)) return float4(0);
    float2 uv = (f.atlas.xy + pos*f.atlas.zw) / float2(atlas.get_width(),atlas.get_height());
    return atlas.sample(bilinear,uv);
}

float4 pointerLayer(texture2d<float, access::sample> atlas, constant Frame &f, float2 p) {
    float4 body = icon(atlas,f,p) * f.pointerStyle.x;
    if (f.pointerStyle.y > 0.0) {
        // Approximate the four screen-space passes of the preview using
        // separable binomial weights, sigma 2.4 px for a 3 px shadow.
        float alpha = 0.0;
        float2 base = p - float2(0,f.pointerStyle.z);
        constexpr float weights[5] = { 0.0625, 0.25, 0.375, 0.25, 0.0625 };
        for (int j=0;j<5;j++) for (int i=0;i<5;i++) {
            float2 tap = base + float2(i-2,j-2)*(f.effects.w*0.8);
            alpha += icon(atlas,f,tap).a * weights[i] * weights[j];
        }
        body.a += alpha*f.pointerStyle.y*(1.0-body.a);
    }
    return body;
}

float4 movingPointer(texture2d<float, access::sample> atlas, constant Frame &f, float2 p) {
    // Reject outside the rotated sprite and its finite blur support before
    // sampling the atlas. Only the small pointer neighborhood needs taps.
    float extent = length(f.pointer.zw) + 2.0*f.effects.w + abs(f.pointerStyle.z);
    float2 shifted = p + f.motion.zw;
    if (any(abs(shifted - f.pointer.xy - f.rotation.xy) > extent + 2.5*abs(f.motion.xy)))
        return float4(0);
    int pairs = int(f.pointerStyle.w);
    if (!pairs) return pointerLayer(atlas,f,p);
    float4 sum = 0;
    float weights = 0;
    for (int k=0;k<pairs;k++) {
        float u = (float(k)+0.5)*2.5/float(pairs);
        float w = exp(-0.5*u*u);
        float2 offset = f.motion.xy*u;
        sum += w*(pointerLayer(atlas,f,shifted+offset) + pointerLayer(atlas,f,shifted-offset));
        weights += 2*w;
    }
    return sum/weights;
}

// Idle fade affects only the cursor. Draw the complete premultiplied
// pointer, including its shadow and motion blur, into a small screen tile.
kernel void drawIdlePointer(texture2d<float, access::sample> atlas [[texture(0)]],
                            texture2d<float, access::write> tile [[texture(1)]],
                            constant Frame &f [[buffer(0)]],
                            uint2 gid [[thread_position_in_grid]]) {
#ifdef JSHOW_UNIFORM_GROUPS
    if (gid.x >= uint(f.idle.w) || gid.y >= uint(f.idle.w)) return;
#endif
    float2 p = float2(gid) + f.idle.yz + 0.5;
    tile.write(movingPointer(atlas, f, p), gid);
}

// Two horizontal and two vertical passes, like the editor's quality=2
// five-tap Pixi BlurFilter. The step is half its screen-space strength.
kernel void softenIdlePointer(texture2d<float, access::sample> src [[texture(0)]],
                              texture2d<float, access::write> dst [[texture(1)]],
                              constant Frame &f [[buffer(0)]],
                              constant uint &axis [[buffer(1)]],
                              uint2 gid [[thread_position_in_grid]]) {
#ifdef JSHOW_UNIFORM_GROUPS
    if (gid.x >= uint(f.idle.w) || gid.y >= uint(f.idle.w)) return;
#endif
    float2 step = (axis ? float2(0,1) : float2(1,0)) * (0.5*f.idle.x);
    float2 size = float2(src.get_width(),src.get_height());
    float2 p = float2(gid)+0.5;
    constexpr float weights[5]={0.153388,0.221461,0.250301,0.221461,0.153388};
    float4 sum=0;
    for (int i=0;i<5;i++) {
        // Only a subrect of the reusable texture may be initialized.
        float2 q=clamp(p+step*float(i-2),float2(0.5),float2(f.idle.w-0.5));
        sum+=src.sample(bilinear,q/size)*weights[i];
    }
    dst.write(sum,gid);
}

// Match the editor's rasterized screen-space luma before shutter sampling.
kernel void prepareLuma(texture2d<float, access::sample> luma [[texture(0)]],
                        texture2d<float, access::write> dst [[texture(1)]],
                        constant Frame &f [[buffer(0)]],
                        uint2 gid [[thread_position_in_grid]]) {
#ifdef JSHOW_UNIFORM_GROUPS
    if (gid.x >= dst.get_width() || gid.y >= dst.get_height()) return;
#endif
    float2 uv=f.crop.xy+f.crop.zw*saturate((float2(gid)+0.5-f.rect.xy)/f.rect.zw);
    float2 size(luma.get_width(),luma.get_height());
    dst.write(luma.sample(bilinear,cropped(uv,f.crop,size)),gid);
}

// Return premultiplied video and rounded-mask coverage. Background,
// shadows and the separately animated cursor stay outside camera blur.
template<bool chromaOnly>
float4 sampleClip(texture2d<float, access::sample> luma, texture2d<float, access::sample> chroma,
                  texture2d<float, access::sample> raster, constant Frame &f, float2 point, uint matrix601) {
    float2 halfSize = f.rect.zw*0.5;
    float2 local = point - f.rect.xy;
    float coverage = chromaOnly ? 1.0 : saturate(0.5-distance_to_mask(local-halfSize,halfSize,f.effects.x));
    if (coverage == 0.0) return float4(0);
    float2 uv = f.crop.xy + f.crop.zw * saturate(local / f.rect.zw);
    float2 ySize(luma.get_width(),luma.get_height());
    float2 uvSize(chroma.get_width(),chroma.get_height());
    if (chromaOnly) return float4(0, chroma.sample(bilinear,cropped(uv,f.crop,uvSize)).rg,1);
    float2 size(raster.get_width(),raster.get_height());
    float level = (f.camera.z>0.0001 || f.camera.w>0.0) && all(point>=0.5) && all(point<=size-0.5) ? raster.sample(bilinear,point/size).r : luma.sample(bilinear,cropped(uv,f.crop,ySize)).r;
    float y = (level*255.0-16.0)/219.0;
    float2 cbcr = (chroma.sample(bilinear,cropped(uv,f.crop,uvSize)).rg*255.0-128.0)/224.0;
    float3 yuv = float3(y,cbcr);
    if (matrix601) {
        float3 rgb = y+float3(1.402*cbcr.y,-0.344136*cbcr.x-0.714136*cbcr.y,1.772*cbcr.x);
        yuv=rgb_to_yuv(saturate(rgb));
    }
    return float4(yuv*coverage,coverage);
}

// Same shutter positions and weights as ZoomBlurFilter and MotionBlurFilter.
// Zoom and pan are mutually exclusive for a given frame.
template<bool chromaOnly>
float4 cameraLayer(texture2d<float, access::sample> luma, texture2d<float, access::sample> chroma,
                   texture2d<float, access::sample> raster, constant Frame &f, float2 p, uint matrix601, float2 viewport) {
    float4 sum=0;
    float total=0;
    if (f.camera.z>0.0001) {
        float2 delta=(f.camera.xy-p)*f.camera.z;
        for (int k=0;k<32;k++) {
            float t=(float(k)+0.5)/32.0;
            float weight=1.0/(1.0+3.0*(t-0.5)*(t-0.5));
            // Match the filter's input clamp at connected zooms with an
            // extrapolated focus outside the rendered viewport.
            float2 margin = float2(chromaOnly ? 1.0 : 0.5);
            float2 at = clamp(p+delta*(1.0-t),margin,viewport-margin);
            sum+=sampleClip<chromaOnly>(luma,chroma,raster,f,at,matrix601)*weight;
            total+=weight;
        }
    } else if (f.camera.w>0.0) {
        float2 shifted=p+f.pan.zw;
        for (int k=0;k<int(f.camera.w);k++) {
            float u=(float(k)+0.5)*2.5/f.camera.w;
            float weight=exp(-0.5*u*u);
            float2 step=f.pan.xy*u;
            sum+=(sampleClip<chromaOnly>(luma,chroma,raster,f,shifted+step,matrix601)+
                  sampleClip<chromaOnly>(luma,chroma,raster,f,shifted-step,matrix601))*weight;
            total+=2.0*weight;
        }
    } else {
        return sampleClip<chromaOnly>(luma,chroma,raster,f,p,matrix601);
    }
    return sum/total;
}

// One invocation writes a complete 2x2 NV12 macro-pixel, including the
// averaged chroma. No RGB frame or raw-video pipe crosses a process boundary.
kernel void composite(texture2d<float, access::sample> luma [[texture(0)]],
                      texture2d<float, access::sample> chroma [[texture(1)]],
                      texture2d<float, access::read> background [[texture(2)]],
                      texture2d<float, access::sample> atlas [[texture(3)]],
                      texture2d<float, access::write> outputY [[texture(4)]],
                      texture2d<float, access::write> outputUV [[texture(5)]],
                      texture2d<float, access::sample> raster [[texture(6)]],
                      texture2d<float, access::sample> captions [[texture(7)]],
                      texture2d<float, access::read> softened [[texture(8)]],
                      constant Frame &f [[buffer(0)]],
                      constant uint &matrix601 [[buffer(1)]],
                      constant uint &use709 [[buffer(2)]],
                      uint2 block [[thread_position_in_grid]]) {
#ifdef JSHOW_UNIFORM_GROUPS
    if (block.x >= outputUV.get_width() || block.y >= outputUV.get_height()) return;
#endif
    float2 halfSize = f.rect.zw * 0.5;
    float2 center = f.rect.xy + halfSize;
    float2 viewport(outputY.get_width(),outputY.get_height());
    // Do not upsample and then downsample 4:2:0 chroma on a clean video
    // block. That would blur fine colored text even at original resolution.
    bool clean = !matrix601;
    float2 uvSum = 0;
    float2 captionChroma = 0;
    float captionCoverage = 0;
    for (uint i = 0; i < 4; ++i) {
        uint2 gid = block * 2 + uint2(i & 1, i >> 1);
        float2 p = float2(gid) + 0.5;
        float2 d = p - center;
        float4 clip=cameraLayer<false>(luma,chroma,raster,f,p,matrix601,viewport);
        float3 yuv=clip.xyz;
        // A normalized weighted sum of opaque taps may be one ULP below 1.
        if (clip.a < 0.99999) {
            clean = false;
            float shade = shadow(d,halfSize,f.effects.x,f.effects.y,f.effects.z);
            yuv += rgb_to_yuv(background.read(gid).rgb * shade)*(1.0-clip.a);
        }
        if (f.pointer.z > 0.0) {
            float4 cursor = 0;
            if (f.idle.x > 0.0) {
                float2 local = p - f.idle.yz;
                if (all(local >= 0.0) && all(local < f.idle.w)) {
                    cursor = softened.read(uint2(local));
                }
            } else {
                cursor = movingPointer(atlas,f,p);
            }
            if (cursor.a > 0.0) {
                clean = false;
                float3 straight = saturate(cursor.rgb / max(cursor.a,0.0001));
                yuv = yuv*(1.0-cursor.a) + rgb_to_yuv(artwork(straight,use709))*cursor.a;
            }
        }
        // Captions overlay the cursor in output coordinates. Clamp to the
        // selected sprite's texel centers to avoid bleeding across packed
        // regions. The texture is premultiplied sRGB like the pointer atlas.
        if (f.captionPose.w > 0.0) {
            float2 size = f.captionRect.zw;
            float2 local = (p - f.captionPose.xy) / f.captionPose.z + 0.5 * size;
            if (all(local >= 0.0) && all(local < size)) {
                float2 coord = f.captionRect.xy + clamp(local, float2(0.5), size - 0.5);
                float2 full = float2(captions.get_width(),captions.get_height());
                float4 value = captions.sample(bilinear, coord / full);
                float alpha = value.a * f.captionPose.w;
                if (alpha > 0.0) {
                    float3 straight = saturate(value.rgb / max(value.a,0.0001));
                    float3 tint = rgb_to_yuv(artwork(straight,use709));
                    captionChroma += alpha * tint.yz;
                    captionCoverage += alpha;
                    yuv = mix(yuv, tint, alpha);
                }
            }
        }
        outputY.write(float4((16.0 + 219.0*saturate(yuv.x))/255.0),gid);
        uvSum += yuv.yz;
    }
    float2 outChroma = (128.0 + 224.0*clamp(uvSum*0.25,-0.5,0.5))/255.0;
    if (clean) {
        float2 center = float2(block)*2.0 + 1.0;
        // Follow the same shutter at the chroma sample center. Blurring
        // full-resolution chroma and averaging it a second time would
        // halve the contrast of vertical color bands during a vertical pan.
        outChroma = cameraLayer<true>(luma,chroma,raster,f,center,matrix601,viewport).yz;
        // Even one faint glyph edge must not filter the underlying chroma
        // twice. Composite the premultiplied contribution in NV12 space.
        if (captionCoverage > 0.0) {
            float2 contribution = (128.0*captionCoverage + 224.0*captionChroma) / 255.0;
            outChroma = outChroma * (1.0-0.25*captionCoverage) + 0.25*contribution;
        }
    }
    outputUV.write(float4(outChroma,0,1),block);
}
