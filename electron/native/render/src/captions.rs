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
