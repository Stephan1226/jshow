//! The editor owns shaping, wrapping, font selection and animated word styles.
//! Only the rasterized result and a sparse list of spans cross into Metal.
//! Captions are fixed to the output viewport, independent of the camera.
use serde::Deserialize;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CaptionTrack {
    width: u32,
    height: u32,
    spans: Vec<Span>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Span {
    // Frame indices are output positions, first inclusive and end exclusive.
    first_frame: u32,
    end_frame: u32,
    rect: [u32; 4],
    center_x: f32,
    center_y: f32,
    scale: f32,
    opacity: f32,
}

impl CaptionTrack {
    pub fn dimensions(&self) -> [u32; 2] {
        [self.width, self.height]
    }

    // An atlas is a zlib stream over (width, height) as two big-endian u32s
    // and exactly width*height unpremultiplied RGBA8 pixels in canvas order.
    // The stream checksum covers the dimensions too. Never let a tolerant
    // image decoder silently rotate or partially reconstruct the glyphs.
    #[cfg(target_os = "macos")]
    pub fn load_pixels(&self, path: &std::ffi::CStr) -> Result<Vec<u8>, &'static str> {
        use std::{
            ffi::{c_int, c_ulong},
            fs,
            io::Read,
        };
        #[link(name = "z")]
        unsafe extern "C" {
            fn uncompress2(
                dst: *mut u8,
                dst_len: *mut c_ulong,
                src: *const u8,
                src_len: *mut c_ulong,
            ) -> c_int;
        }
        const MAX_PACKED: u64 = 32 * 1024 * 1024;
        let filename = path.to_str().map_err(|_| "Invalid caption texture path")?;
        let file = fs::File::open(filename).map_err(|_| "Cannot open caption texture")?;
        let mut packed = Vec::new();
        file.take(MAX_PACKED + 1)
            .read_to_end(&mut packed)
            .map_err(|_| "Cannot read caption texture")?;
        if packed.is_empty() || packed.len() as u64 > MAX_PACKED {
            return Err("Invalid compressed caption size");
        }
        // Allocate from dimensions already bounded by validate(), not any
        // size advertised by the compressed file.
        let mut decoded = vec![0u8; 8 + self.width as usize * self.height as usize * 4];
        let mut src_len = packed.len() as c_ulong;
        let mut dst_len = decoded.len() as c_ulong;
        // SAFETY: the source and destination are different live allocations.
        // Their exact available lengths are passed to this synchronous call.
        let status = unsafe {
            uncompress2(
                decoded.as_mut_ptr(),
                &mut dst_len,
                packed.as_ptr(),
                &mut src_len,
            )
        };
        if status != 0
            || dst_len as usize != decoded.len()
            || src_len as usize != packed.len()
            || decoded[..4] != self.width.to_be_bytes()
            || decoded[4..8] != self.height.to_be_bytes()
        {
            return Err("Corrupt or mismatched caption texture");
        }
        // Interpolate premultiplied colors at glyph edges in Metal.
        for pixel in decoded[8..].chunks_exact_mut(4) {
            let alpha = u16::from(pixel[3]);
            if alpha != 255 {
                for channel in &mut pixel[..3] {
                    *channel = ((u16::from(*channel) * alpha + 127) / 255) as u8;
                }
            }
        }
        Ok(decoded)
    }

    pub fn validate(&self, frames: u32) -> Result<(), &'static str> {
        if !(1..=8192).contains(&self.width)
            || !(1..=8192).contains(&self.height)
            || self.width * self.height > 32 * 1024 * 1024
            || self.spans.is_empty()
            || self.spans.len() > 240_000
        {
            return Err("Invalid caption atlas or span count");
        }
        let mut previous_end = 0;
        for span in &self.spans {
            let [x, y, w, h] = span.rect;
            if span.first_frame < previous_end
                || span.first_frame >= span.end_frame
                || span.end_frame > frames
                || w == 0
                || h == 0
                || x.checked_add(w).is_none_or(|v| v > self.width)
                || y.checked_add(h).is_none_or(|v| v > self.height)
                || !(-16384.0..=16384.0).contains(&span.center_x)
                || !(-16384.0..=16384.0).contains(&span.center_y)
                || !(0.01..=8.0).contains(&span.scale)
                || !(0.0..=1.0).contains(&span.opacity)
            {
                return Err("Invalid caption position, timing or atlas rectangle");
            }
            previous_end = span.end_frame;
        }
        Ok(())
    }

    pub fn layer(&self, frame: u32) -> Option<([f32; 4], [f32; 4])> {
        let i = self.spans.partition_point(|span| span.end_frame <= frame);
        let span = self.spans.get(i)?;
        (span.first_frame <= frame).then(|| {
            (
                [span.center_x, span.center_y, span.scale, span.opacity],
                span.rect.map(|n| n as f32),
            )
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn example() -> Value {
        json!({"width":64, "height":32, "spans":[
            {"firstFrame":1,"endFrame":3,"rect":[0,0,32,32],"centerX":101.5,"centerY":22,"opacity":0.5,"scale":1.25},
            {"firstFrame":3,"endFrame":5,"rect":[32,0,32,32],"centerX":50,"centerY":40,"opacity":1,"scale":1},
            {"firstFrame":8,"endFrame":9,"rect":[0,0,32,32],"centerX":48,"centerY":40,"opacity":1,"scale":1}
        ]})
    }

    #[test]
    fn switches_at_cut_and_leaves_gaps_clear() {
        let track: CaptionTrack = serde_json::from_value(example()).unwrap();
        track.validate(9).unwrap();
        assert_eq!(track.dimensions(), [64, 32]);
        for frame in [0, 5, 6, 7, 9, 10] {
            assert!(track.layer(frame).is_none());
        }
        for frame in [1, 2] {
            assert_eq!(
                track.layer(frame),
                Some(([101.5, 22.0, 1.25, 0.5], [0.0, 0.0, 32.0, 32.0]))
            );
        }
        assert_eq!(track.layer(3).unwrap().1[0], 32.0);
        assert_eq!(track.layer(8).unwrap().1[0], 0.0);
    }

    #[test]
    fn rejects_overlapping_or_out_of_range_spans_and_oversized_textures() {
        for (name, val) in [
            ("firstFrame", json!(2)),
            ("firstFrame", json!(5)),
            ("endFrame", json!(10)),
            ("rect", json!([32, 0, 33, 32])),
            ("rect", json!([0, 1, 64, 32])),
            ("rect", json!([0, 0, 1, 0])),
            ("rect", json!([u32::MAX, 0, 32, 32])),
            ("opacity", json!(1.1)),
            ("scale", json!(0)),
            ("centerX", json!(1e6)),
        ] {
            let mut input = example();
            input["spans"][1][name] = val;
            let track: CaptionTrack = serde_json::from_value(input).unwrap();
            assert!(track.validate(9).is_err(), "{name}");
        }
        for (w, h) in [(8192, 8192), (u32::MAX, 1), (0, 128), (128, 8193)] {
            let mut input = example();
            input["width"] = json!(w);
            input["height"] = json!(h);
            let track: CaptionTrack = serde_json::from_value(input).unwrap();
            assert!(track.validate(9).is_err());
        }
    }

    #[test]
    fn cannot_specify_a_file_or_raw_text_in_a_caption_plan() {
        for key in ["path", "captionPath", "text"] {
            let mut input = example();
            input["spans"][0][key] = json!("forbidden");
            assert!(serde_json::from_value::<CaptionTrack>(input).is_err());
        }
    }
}
