//! Pure layout and timeline code. Every render time comes from the output
//! frame index, so a variable-rate source never accumulates rounding drift.
use crate::captions::CaptionTrack;
use serde::Deserialize;

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Scene {
    pub width: u32,
    pub height: u32,
    pub frame_rate: u32,
    pub bitrate: u32,
    pub duration_sec: f64,
    content_width: f32,
    content_height: f32,
    offset_x: f32,
    offset_y: f32,
    source_crop_x: Option<f32>,
    source_crop_y: Option<f32>,
    source_crop_width: Option<f32>,
    source_crop_height: Option<f32>,
    background_color: String,
    #[serde(default)]
    pub background_blur_px: f32,
    #[serde(default)]
    border_radius: f32,
    #[serde(default)]
    shadow_intensity: f32,
    #[serde(default)]
    timeline_segments: Vec<Segment>,
    #[serde(default)]
    zoom_telemetry: Vec<Camera>,
    #[serde(default)]
    cursor_telemetry: Vec<Cursor>,
    #[serde(default)]
    cursor_size: f32,
    #[serde(default)]
    cursor_atlas_entries: Vec<Sprite>,
    pub caption_track: Option<CaptionTrack>,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Segment {
    source_start_ms: f64,
    source_end_ms: f64,
    output_start_ms: f64,
    output_end_ms: f64,
    speed: f64,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Camera {
    pan: Option<[f32; 5]>,
    radial: Option<[f32; 3]>,
    time_ms: f64,
    scale: f32,
    x: f32,
    y: f32,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Cursor {
    time_ms: f64,
    cx: f32,
    cy: f32,
    cursor_type_index: Option<u32>,
    visible: Option<bool>,
    bounce_scale: Option<f32>,
    pose: Option<PointerPose>,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct PointerPose {
    height: f32,
    rotation: f32,
    alpha: f32,
    shadow_alpha: f32,
    shadow_y: f32,
    shadow_blur: f32,
    #[serde(default)]
    idle_blur: f32,
    blur: [f32; 5],
}

impl PointerPose {
    fn idle_radius(&self, sprite: &Sprite) -> f32 {
        // Bound all rotated corners relative to the hotspot. Include the
        // separate shadow, directional taps and four bilinear blur passes.
        let [dx, dy, sx, sy, _] = self.blur;
        let ax = sprite.anchor_x.abs().max((1.0 - sprite.anchor_x).abs());
        let ay = sprite.anchor_y.abs().max((1.0 - sprite.anchor_y).abs());
        let extent = (ax * self.height * sprite.aspect_ratio).hypot(ay * self.height)
            + 2.0 * self.shadow_blur
            + self.shadow_y.abs()
            + 2.5 * dx.abs().max(dy.abs())
            + sx.abs().max(sy.abs())
            + 2.0 * self.idle_blur
            + 5.0;
        extent.ceil()
    }

    fn valid(&self) -> bool {
        (0.0..=16384.0).contains(&self.height)
            && (0.0..=1.0).contains(&self.alpha)
            && (0.0..=1.0).contains(&self.shadow_alpha)
            && self.rotation.abs() <= 100.0
            && self.shadow_y.abs() <= 1024.0
            && (0.0..=1024.0).contains(&self.shadow_blur)
            && (0.0..=512.0).contains(&self.idle_blur)
            && self.blur[..4].iter().all(|x| x.abs() <= 16384.0)
            && (0.0..=8.0).contains(&self.blur[4])
            && self.blur[4].fract() == 0.0
    }
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Sprite {
    index: u32,
    x: f32,
    y: f32,
    width: f32,
    height: f32,
    anchor_x: f32,
    anchor_y: f32,
    aspect_ratio: f32,
}

// Matches Frame in composite.metal. Values are copied, never dereferenced
// by Metal in Rust-owned memory.
#[repr(C)]
#[derive(Debug, Default)]
pub struct Frame {
    pub camera: [f32; 4], // center in screen pixels, radial strength, directional sample pairs
    pub pan: [f32; 4],
    pub rect: [f32; 4],
    pub crop: [f32; 4],
    pub effects: [f32; 4], // corner radius, shadow strength, shadow scale, pointer shadow blur
    pub pointer: [f32; 4],
    pub atlas: [f32; 4],
    pub rotation: [f32; 4],      // anchor in pixels, cos and sin
    pub motion: [f32; 4],        // directional blur spread and shift
    pub pointer_style: [f32; 4], // opacity, shadow opacity, shadow offset and sample pairs
    pub caption_pose: [f32; 4],
    pub caption_rect: [f32; 4],
    pub idle: [f32; 4], // screen-space blur, integer texture origin and side
}
const _: () = assert!(size_of::<Frame>() == 208);

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SourceTarget {
    AtMs(f64),
    BeforeEndMs(f64),
}

impl SourceTarget {
    pub fn time_ms(self) -> f64 {
        match self {
            Self::AtMs(ms) | Self::BeforeEndMs(ms) => ms,
        }
    }

    pub fn includes(self, pts_ms: f64) -> bool {
        match self {
            // Normal frame selection uses the same microsecond clock as WebCodecs.
            Self::AtMs(ms) => (pts_ms * 1000.0).round() <= (ms * 1000.0).round(),
            // At physical EOF a final visible sample and the end of an edit
            // list can round to the same microsecond. Compare before rounding.
            Self::BeforeEndMs(end) => pts_ms < end,
        }
    }
}

impl Scene {
    pub fn frame_count(&self) -> u32 {
        let product = self.duration_sec * f64::from(self.frame_rate);
        // Dividing 31 by 30 and multiplying back can yield 31.000000000000004.
        // Snap only within floating-point error; a real partial frame remains.
        let whole = product.round();
        if whole >= 1.0 && (product - whole).abs() <= f64::EPSILON * product * 2.0 {
            whole as u32
        } else {
            product.ceil() as u32
        }
    }

    pub fn background(&self) -> Result<u32, &'static str> {
        let hex = self.background_color.trim_start_matches('#');
        if hex.len() != 6 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err("Expected an RGB background");
        }
        u32::from_str_radix(hex, 16).map_err(|_| "Invalid RGB background")
    }

    pub fn validate(&self) -> Result<(), &'static str> {
        let valid_dim = |n| (2..=8192).contains(&n) && n % 2 == 0;
        if !valid_dim(self.width)
            || !valid_dim(self.height)
            || self.width * self.height > 4096 * 4096
            || !(1..=120).contains(&self.frame_rate)
            || !(10_000..=500_000_000).contains(&self.bitrate)
            || !(0.0 < self.duration_sec && self.duration_sec <= 86_400.0)
            || !(1.0..=self.width as f32 + 1.0).contains(&self.content_width)
            || !(1.0..=self.height as f32 + 1.0).contains(&self.content_height)
            || !(0.0..=8192.0).contains(&self.border_radius)
            || !(0.0..=512.0).contains(&self.background_blur_px)
            || !(0.0..=1.0).contains(&self.shadow_intensity)
            || self.offset_x.abs() > 8192.0
            || self.offset_y.abs() > 8192.0
        {
            return Err("Invalid video dimensions, timing or effects");
        }
        self.background()?;
        if let Some(track) = &self.caption_track {
            track.validate(self.frame_count())?;
        }
        let mut source = 0.0;
        let mut output = 0.0;
        for s in &self.timeline_segments {
            if s.source_start_ms < source - 0.001
                || (s.output_start_ms - output).abs() > 0.001
                || s.output_end_ms <= s.output_start_ms
                || s.source_end_ms <= s.source_start_ms
                || !(0.01..=100.0).contains(&s.speed)
                || ((s.source_end_ms - s.source_start_ms) / s.speed
                    - (s.output_end_ms - s.output_start_ms))
                    .abs()
                    > 0.01
            {
                return Err("Non-contiguous, reordered or invalid timeline");
            }
            source = s.source_end_ms;
            output = s.output_end_ms;
        }
        if output > 0.0
            && ((output - self.duration_sec * 1000.0).abs() > 0.01
                || self.frame_ms(self.frame_count() - 1) >= output
                || self.frame_ms(self.frame_count()) < output - 0.000001)
        {
            return Err("Timeline duration does not match video");
        }
        if !self.zoom_telemetry.is_empty()
            && (self.zoom_telemetry.len() != self.frame_count() as usize
                || self.zoom_telemetry.iter().enumerate().any(|(i, c)| {
                    c.pan.is_some_and(|a| {
                        a[..4].iter().any(|v| v.abs() > 16384.0)
                            || !(0.0..=8.0).contains(&a[4])
                            || a[4].fract() != 0.0
                    }) || c.radial.is_some_and(|a| {
                        a[0].abs() > 1e6 || a[1].abs() > 1e6 || !(0.0..=1.0).contains(&a[2])
                    }) || (c.radial.is_some() && c.pan.is_some())
                        || !(0.01..=100.0).contains(&c.scale)
                        || c.x.abs() > 1e6
                        || c.y.abs() > 1e6
                        || (c.time_ms - self.frame_ms(i as u32)).abs() > 0.1
                }))
        {
            return Err("Expected a camera transform per output frame");
        }
        if !self.cursor_telemetry.is_empty()
            && (!(0.01..=8192.0).contains(&self.cursor_size)
                || self.cursor_atlas_entries.len() > 128
                || !self
                    .cursor_telemetry
                    .is_sorted_by(|a, b| a.time_ms <= b.time_ms)
                || self.cursor_telemetry.iter().any(|p| {
                    p.time_ms < 0.0
                        || p.cx.abs() > 100.0
                        || p.cy.abs() > 100.0
                        || !(0.0..=10.0).contains(&p.bounce_scale.unwrap_or(1.0))
                        || p.pose.as_ref().is_some_and(|pose| !pose.valid())
                        || self.sprite(p).is_none()
                }))
        {
            return Err("Invalid pointer telemetry or missing sprite");
        }
        Ok(())
    }

    pub fn crop(&self, width: u32, height: u32) -> Result<[f32; 4], &'static str> {
        let (w, h) = (width as f32, height as f32);
        match (
            self.source_crop_x,
            self.source_crop_y,
            self.source_crop_width,
            self.source_crop_height,
        ) {
            (None, None, None, None) => Ok([0.0, 0.0, 1.0, 1.0]),
            (Some(x), Some(y), Some(cw), Some(ch))
                if x >= 0.0 && y >= 0.0 && cw > 0.0 && ch > 0.0 && x + cw <= w && y + ch <= h =>
            {
                Ok([x / w, y / h, cw / w, ch / h])
            }
            _ => Err("Crop outside decoded frame"),
        }
    }

    /// Size once before opening any decoder or writer. Discovering a
    /// large late zoom mid-export could otherwise require starting over.
    pub fn idle_capacity(&self) -> Result<u32, &'static str> {
        let mut max_side = 0;
        for sample in &self.cursor_telemetry {
            let Some(pose) = sample
                .pose
                .as_ref()
                .filter(|p| p.idle_blur > 0.0 && p.height > 0.0 && sample.visible.unwrap_or(true))
            else {
                continue;
            };
            let sprite = self.sprite(sample).ok_or("Missing idle pointer sprite")?;
            let side = 2.0 * pose.idle_radius(sprite);
            if !(1.0..=2048.0).contains(&side) {
                return Err("Idle pointer texture exceeds 2048 pixels");
            }
            max_side = max_side.max(side as u32);
        }
        Ok(max_side)
    }

    pub fn validate_atlas(&self, width: u32, height: u32) -> Result<(), &'static str> {
        if self.cursor_telemetry.is_empty() {
            return Ok(());
        }
        if self.cursor_atlas_entries.iter().any(|a| {
            a.x < 0.0
                || a.y < 0.0
                || a.width <= 0.0
                || a.height <= 0.0
                || a.width + a.x > width as f32
                || a.height + a.y > height as f32
                || !(0.01..=64.0).contains(&a.aspect_ratio)
                || a.anchor_x.abs() > 10.0
                || a.anchor_y.abs() > 10.0
        }) {
            return Err("Invalid sprite atlas dimensions");
        }
        Ok(())
    }

    fn sprite(&self, cursor: &Cursor) -> Option<&Sprite> {
        self.cursor_atlas_entries
            .iter()
            .find(|a| a.index == cursor.cursor_type_index.unwrap_or(0))
    }

    fn frame_ms(&self, index: u32) -> f64 {
        f64::from(index) * 1000.0 / f64::from(self.frame_rate)
    }

    pub fn source_end_ms(&self) -> f64 {
        self.timeline_segments
            .last()
            .map_or(self.duration_sec * 1000.0, |s| s.source_end_ms)
    }

    /// Keep the output clock shared with captions and WebCodecs, which holds
    /// the last displayed source frame through the end of the editor clip.
    pub fn last_source_target(&self, media_end_ms: f64) -> Result<SourceTarget, &'static str> {
        let outside = "Timeline exceeds source video";
        // Check even a short segment whose only output frame starts in range.
        if self.source_end_ms() > media_end_ms + 1.0 {
            return Err(outside);
        }
        let last = self.source_ms(self.frame_count() - 1);
        if last < media_end_ms {
            return Ok(SourceTarget::AtMs(last));
        }
        // The editor rounds a full clip to milliseconds. For example, a
        // 2866.600 ms recording gets a 2867 ms clip and its 30 fps output
        // includes 2866.667 ms. Only that last sample can cross the EOF.
        let [clip] = self.timeline_segments.as_slice() else {
            return Err(outside);
        };
        if clip.source_start_ms != 0.0
            || clip.output_start_ms != 0.0
            || clip.speed != 1.0
            || clip.source_end_ms != clip.output_end_ms
            || clip.source_end_ms != media_end_ms.round()
        {
            return Err(outside);
        }
        Ok(SourceTarget::BeforeEndMs(media_end_ms))
    }

    pub fn source_ms(&self, index: u32) -> f64 {
        self.source_us(index) / 1000.0
    }

    fn source_us(&self, index: u32) -> f64 {
        // Match clipSourceClock.ts even at a half-microsecond tie for a
        // custom speed saved in the project.
        let micros = |ms: f64| {
            let us = ms * 1000.0;
            (us + f64::EPSILON * us * 2.0).round()
        };
        let time = self.frame_ms(index);
        if self.timeline_segments.is_empty() {
            return micros(time);
        }
        // Output and source ranges are half-open. Validation ensures every
        // requested frame has a segment, including the final fractional frame.
        let segment = self
            .timeline_segments
            .partition_point(|s| s.output_end_ms <= time);
        let s = &self.timeline_segments[segment];
        // Compare on the same integer microsecond grid as WebCodecs.
        // PTS 66,667 us must be selected for output frame 2 at 30 fps.
        let position = s.source_start_ms + (time - s.output_start_ms).max(0.0) * s.speed;
        micros(position).min(micros(s.source_end_ms) - 1.0)
    }

    pub fn frame(&self, index: u32, crop: [f32; 4]) -> Frame {
        let (scale, dx, dy) = self
            .zoom_telemetry
            .get(index as usize)
            .map_or((1.0, 0.0, 0.0), |c| (c.scale, c.x, c.y));
        let [x, y, w, h] = [
            self.offset_x * scale + dx,
            self.offset_y * scale + dy,
            self.content_width * scale,
            self.content_height * scale,
        ];
        let radius = (self.border_radius * scale).min(w.min(h) * 0.5);
        let mut frame = Frame {
            rect: [x, y, w, h],
            crop,
            effects: [
                radius,
                self.shadow_intensity * 2.0,
                self.width as f32 * scale / 640.0,
                0.0,
            ],
            ..Frame::default()
        };
        if let Some(camera) = self.zoom_telemetry.get(index as usize) {
            if let Some([x, y, strength]) = camera.radial {
                frame.camera = [x, y, strength, 0.0];
            }
            if let Some([dx, dy, sx, sy, pairs]) = camera.pan {
                frame.pan = [dx, dy, sx, sy];
                frame.camera[3] = pairs;
            }
        }
        if let Some((pose, rect)) = self
            .caption_track
            .as_ref()
            .and_then(|track| track.layer(index))
        {
            frame.caption_pose = pose;
            frame.caption_rect = rect;
        }
        if self.cursor_telemetry.is_empty() {
            return frame;
        }
        let time = self.frame_ms(index);
        let next = self
            .cursor_telemetry
            .partition_point(|p| p.time_ms <= time + 1e-7);
        let a = &self.cursor_telemetry[next.saturating_sub(1)];
        let b = self.cursor_telemetry.get(next).unwrap_or(a);
        let Some(sprite) = self.sprite(a).filter(|_| a.visible.unwrap_or(true)) else {
            return frame;
        };
        let t = if b.time_ms <= a.time_ms {
            0.0
        } else {
            ((time - a.time_ms) / (b.time_ms - a.time_ms)).clamp(0.0, 1.0) as f32
        };
        let lerp = |a: f32, b: f32| a + (b - a) * t;
        let ph = if let Some(pose) = &a.pose {
            let [dx, dy, sx, sy, pairs] = pose.blur;
            frame.effects[3] = pose.shadow_blur;
            frame.motion = [dx, dy, sx, sy];
            frame.pointer_style = [pose.alpha, pose.shadow_alpha, pose.shadow_y, pairs];
            pose.height
        } else {
            frame.pointer_style[0] = 1.0;
            self.cursor_size * lerp(a.bounce_scale.unwrap_or(1.0), b.bounce_scale.unwrap_or(1.0))
        };
        let pw = ph * sprite.aspect_ratio;
        frame.pointer = [
            x + w * lerp(a.cx, b.cx) - pw * sprite.anchor_x,
            y + h * lerp(a.cy, b.cy) - ph * sprite.anchor_y,
            pw,
            ph,
        ];
        let (sin, cos) = a.pose.as_ref().map_or(0.0, |pose| pose.rotation).sin_cos();
        frame.rotation = [pw * sprite.anchor_x, ph * sprite.anchor_y, cos, sin];
        frame.atlas = [sprite.x, sprite.y, sprite.width, sprite.height];
        if let Some(pose) = a
            .pose
            .as_ref()
            .filter(|pose| pose.idle_blur > 0.0 && ph > 0.0)
        {
            let radius = pose.idle_radius(sprite);
            frame.idle = [
                pose.idle_blur,
                (frame.pointer[0] + frame.rotation[0]).floor() - radius,
                (frame.pointer[1] + frame.rotation[1]).floor() - radius,
                2.0 * radius,
            ];
        }
        frame
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn request() -> Value {
        json!({
            "width": 640, "height": 360, "contentWidth": 600, "contentHeight": 320,
            "offsetX": 20, "offsetY": 20, "frameRate": 30, "durationSec": 1.0,
            "bitrate": 3_000_000, "backgroundColor": "#126E73"
        })
    }

    fn scene(overrides: Value) -> Scene {
        let mut base = request();
        base.as_object_mut()
            .unwrap()
            .extend(overrides.as_object().unwrap().clone());
        serde_json::from_value(base).unwrap()
    }

    #[test]
    fn follows_monotonic_trims_at_exact_boundaries_and_maps_speed() {
        let s = scene(json!({"timelineSegments": [
            {"sourceStartMs":100,"sourceEndMs":350,"speed":0.5,"outputStartMs":0,"outputEndMs":500},
            {"sourceStartMs":1000,"sourceEndMs":2000,"speed":2,"outputStartMs":500,"outputEndMs":1000}
        ]}));
        s.validate().unwrap();
        assert_eq!(s.source_ms(0), 100.0);
        assert_eq!(s.source_ms(12), 300.0);
        assert_eq!(s.source_ms(15), 1000.0);
        assert_eq!(s.source_ms(18), 1200.0);
        assert_eq!(s.frame_count(), 30);
    }

    #[test]
    fn rejects_gaps_reverse_edits_and_inconsistent_timing() {
        let mut timeline = json!([
            {"sourceStartMs":500,"sourceEndMs":1000,"speed":1,"outputStartMs":0,"outputEndMs":500},
            {"sourceStartMs":0,"sourceEndMs":500,"speed":1,"outputStartMs":500,"outputEndMs":1000}
        ]);
        assert!(
            scene(json!({"timelineSegments":timeline}))
                .validate()
                .is_err()
        );
        timeline[1]["sourceStartMs"] = json!(1000);
        timeline[1]["sourceEndMs"] = json!(1500);
        timeline[1]["outputStartMs"] = json!(550);
        assert!(
            scene(json!({"timelineSegments":timeline}))
                .validate()
                .is_err()
        );
        timeline[1]["outputStartMs"] = json!(500);
        timeline[1]["speed"] = json!(3);
        assert!(
            scene(json!({"timelineSegments":timeline}))
                .validate()
                .is_err()
        );
    }

    #[test]
    fn never_samples_the_excluded_frame_at_a_cut() {
        let mut s = scene(json!({"timelineSegments":[
            {"sourceStartMs":0,"sourceEndMs":1000,"speed":1,"outputStartMs":0,"outputEndMs":1000}
        ]}));
        s.validate().unwrap();
        assert!(s.source_ms(s.frame_count() - 1) < s.source_end_ms());
        s.duration_sec = 1.0001;
        assert!(s.validate().is_err());
    }

    #[test]
    fn rounds_pts_to_microseconds_but_keeps_cut_exclusive() {
        let s = scene(json!({}));
        assert_eq!(s.source_ms(2), 66.667);
        let cut = scene(json!({"durationSec":0.066667,"timelineSegments":[
            {"sourceStartMs":0,"sourceEndMs":66.667,"outputStartMs":0,"outputEndMs":66.667,"speed":1}
        ]}));
        cut.validate().unwrap();
        assert_eq!(cut.source_ms(2), 66.666);
    }

    #[test]
    fn last_sample_of_a_rounded_full_clip_stays_inside_the_track() {
        for (fps, track_ms) in [(24, 2916.6_f64), (30, 2866.6), (60, 2866.5), (120, 2866.65)] {
            let clip_ms = track_ms.round();
            let s = scene(
                json!({"frameRate":fps,"durationSec":clip_ms/1000.0,"timelineSegments":[
                    {"sourceStartMs":0,"sourceEndMs":clip_ms,"outputStartMs":0,"outputEndMs":clip_ms,"speed":1}
                ]}),
            );
            s.validate().unwrap();
            let last = s.frame_count() - 1;
            assert!(s.source_ms(last) >= track_ms);
            let target = s.last_source_target(track_ms).unwrap();
            assert_eq!(target, SourceTarget::BeforeEndMs(track_ms));
            assert!(target.time_ms() > s.source_ms(last - 1));
            assert!(target.includes(track_ms - 0.0004));
            assert!(!target.includes(track_ms));
            assert!(!target.includes(track_ms + 0.0004));
            assert_eq!(
                s.last_source_target(clip_ms).unwrap(),
                SourceTarget::AtMs(s.source_ms(last))
            );
            assert!(s.last_source_target(clip_ms - 0.51).is_err());
        }
    }

    #[test]
    fn only_physical_eof_compares_before_microsecond_rounding() {
        let end = SourceTarget::BeforeEndMs(2866.6004);
        assert!(end.includes(2866.6));
        assert!(!end.includes(2866.6004));
        let regular = SourceTarget::AtMs(2866.6);
        assert!(regular.includes(2866.6004));
        assert!(!regular.includes(2866.6006));
    }

    #[test]
    fn rounded_end_does_not_allow_overruns_on_edits_or_unmapped_requests() {
        let unmapped = scene(json!({"durationSec":2.867}));
        assert!(unmapped.last_source_target(2866.6).is_err());
        for segments in [
            json!([{"sourceStartMs":0.05,"sourceEndMs":2867,"outputStartMs":0,"outputEndMs":2866.95,"speed":1}]),
            json!([{"sourceStartMs":0,"sourceEndMs":2867,"outputStartMs":0,"outputEndMs":1433.5,"speed":2}]),
            json!([
                {"sourceStartMs":0,"sourceEndMs":1000,"outputStartMs":0,"outputEndMs":1000,"speed":1},
                {"sourceStartMs":1000,"sourceEndMs":2867,"outputStartMs":1000,"outputEndMs":2867,"speed":1}
            ]),
        ] {
            let duration = segments.as_array().unwrap().last().unwrap()["outputEndMs"]
                .as_f64()
                .unwrap()
                / 1000.0;
            let s = scene(json!({"durationSec":duration,"timelineSegments":segments}));
            s.validate().unwrap();
            assert!(s.source_ms(s.frame_count() - 1) >= 2866.6);
            assert!(s.last_source_target(2866.6).is_err());
        }
    }

    #[test]
    fn check_the_entire_requested_range_even_when_every_sample_is_in_bounds() {
        let short = scene(json!({"durationSec":0.010}));
        short.validate().unwrap();
        assert_eq!(short.frame_count(), 1);
        assert_eq!(
            short.last_source_target(9.0).unwrap(),
            SourceTarget::AtMs(0.0)
        );
        assert!(short.last_source_target(8.5).is_err());
    }

    #[test]
    fn saved_speeds_resolve_ties_like_the_caption_clock() {
        for (speed, frame, expected) in [
            (0.319995, 3, 32.0),
            (2.0849925, 2, 139.0),
            (0.31999499, 3, 31.999),
        ] {
            let s = scene(json!({"timelineSegments":[
                {"sourceStartMs":0,"sourceEndMs":1000.0*speed,"outputStartMs":0,"outputEndMs":1000,"speed":speed}
            ]}));
            s.validate().unwrap();
            assert_eq!(s.source_ms(frame), expected);
        }
    }

    #[test]
    fn exact_frame_count_survives_fractional_seconds() {
        let exact = scene(json!({"durationSec": 31.0 / 30.0}));
        assert_eq!(exact.frame_count(), 31);
        assert_eq!(
            scene(json!({"durationSec":31.0/30.0+0.000001})).frame_count(),
            32
        );
    }

    #[test]
    fn fractional_end_and_long_projects_do_not_drift() {
        let s = scene(json!({"durationSec":3600.001, "frameRate":60}));
        assert_eq!(s.frame_count(), 216001);
        assert_eq!(s.source_ms(s.frame_count() - 1), 3_600_000.0);
    }

    #[test]
    fn validates_geometry_crop_and_color() {
        let s = scene(
            json!({"sourceCropX":64,"sourceCropY":0,"sourceCropWidth":256,"sourceCropHeight":180}),
        );
        s.validate().unwrap();
        assert_eq!(s.background().unwrap(), 0x126e73);
        assert_eq!(s.crop(640, 360).unwrap(), [0.1, 0.0, 0.4, 0.5]);
        assert!(s.crop(256, 180).is_err());
        for data in [
            json!({"width":641}),
            json!({"width":0}),
            json!({"backgroundColor":"oops"}),
            json!({"frameRate":0}),
            json!({"durationSec":0}),
            json!({"bitrate":0}),
            json!({"backgroundBlurPx":10000}),
        ] {
            assert!(scene(data).validate().is_err());
        }
    }

    #[test]
    fn isolates_camera_blur_modes_and_bounds_gpu_work() {
        let mut s = scene(json!({
            "frameRate":2,
            "zoomTelemetry":[
                {"timeMs":0,"x":0,"y":0,"scale":1,"radial":[300,200,0.1]},
                {"timeMs":500,"x":-130,"y":-60,"scale":2,"pan":[-12.0,0.5,-0.5,0.05,7]}
            ]
        }));
        s.validate().unwrap();
        let crop = s.crop(800, 600).unwrap();
        assert_eq!(s.frame(0, crop).camera, [300.0, 200.0, 0.1, 0.0]);
        assert_eq!(s.frame(1, crop).camera, [0.0, 0.0, 0.0, 7.0]);
        assert_eq!(s.frame(1, crop).pan, [-12.0, 0.5, -0.5, 0.05]);
        s.zoom_telemetry[0].pan = s.zoom_telemetry[1].pan;
        assert!(s.validate().is_err());
        s.zoom_telemetry[0].pan = None;
        s.zoom_telemetry[0].radial = Some([0.0, 0.0, 1.5]);
        assert!(s.validate().is_err());
        s.zoom_telemetry[0].radial = None;
        for pairs in [-1.0, 2.5, 9.0] {
            s.zoom_telemetry[1].pan = Some([0.0, 0.0, 0.0, 0.0, pairs]);
            assert!(s.validate().is_err());
        }
    }

    #[test]
    fn camera_moves_pointer_anchor_and_video_together() {
        let s = scene(json!({
            "frameRate":2,
            "zoomTelemetry":[{"timeMs":0,"x":0,"y":0,"scale":1},{"timeMs":500,"x":-130,"y":-60,"scale":2}],
            "cursorTelemetry":[{"timeMs":0,"cx":0.0,"cy":0.5},{"timeMs":1000,"cx":1.0,"cy":0.5}],
            "cursorSize":30,
            "cursorAtlasEntries":[{"index":0,"x":10,"y":10,"width":100,"height":50,"anchorX":0.5,"anchorY":0.5,"aspectRatio":2}]
        }));
        s.validate().unwrap();
        s.validate_atlas(128, 64).unwrap();
        assert!(s.validate_atlas(64, 64).is_err());
        let f = s.frame(1, s.crop(800, 600).unwrap());
        assert_eq!(f.rect, [-90.0, -20.0, 1200.0, 640.0]);
        assert_eq!(f.pointer, [480.0, 285.0, 60.0, 30.0]);
        assert_eq!(f.atlas, [10.0, 10.0, 100.0, 50.0]);
    }

    #[test]
    fn pointer_motion_uses_display_pixels_and_validates_sample_counts() {
        let mut s = scene(json!({
            "cursorTelemetry":[{"timeMs":0,"cx":0.5,"cy":0.5,"pose":{
                "height":64.0,"rotation":0.5,"alpha":0.95,"shadowAlpha":0.35,
                "shadowY":2.0,"shadowBlur":3.0,"blur":[4.0,2.0,-1.0,-0.5,5.0]
            }},{"timeMs":500,"cx":0.5,"cy":0.5,"visible":false}],
            "cursorSize":30,
            "cursorAtlasEntries":[{"index":0,"x":0,"y":0,"width":256,"height":256,"anchorX":0.5,"anchorY":0.25,"aspectRatio":1}]
        }));
        s.validate().unwrap();
        let f = s.frame(0, [0.0, 0.0, 1.0, 1.0]);
        assert_eq!(f.pointer, [288.0, 164.0, 64.0, 64.0]);
        assert_eq!(f.motion, [4.0, 2.0, -1.0, -0.5]);
        assert_eq!(f.rotation, [32.0, 16.0, 0.5_f32.cos(), 0.5_f32.sin()]);
        assert_eq!(s.frame(15, [0.0, 0.0, 1.0, 1.0]).pointer, [0.0; 4]);
        assert_eq!(f.idle, [0.0; 4]);
        assert_eq!(s.idle_capacity(), Ok(0));
        s.cursor_telemetry[0].pose.as_mut().unwrap().idle_blur = 5.0;
        s.validate().unwrap();
        let blurred = s.frame(0, [0.0, 0.0, 1.0, 1.0]);
        let [strength, left, top, side] = blurred.idle;
        assert_eq!(strength, 5.0);
        assert!(side > 128.0 && side < 256.0);
        assert_eq!(s.idle_capacity(), Ok(side as u32));
        assert_eq!(left + side * 0.5, 320.0);
        assert_eq!(top + side * 0.5, 180.0);
        assert_eq!(s.frame(15, [0.0, 0.0, 1.0, 1.0]).idle, [0.0; 4]);
        s.cursor_telemetry[0].pose.as_mut().unwrap().idle_blur = -1.0;
        assert!(s.validate().is_err());
        s.cursor_telemetry[0].pose.as_mut().unwrap().idle_blur = 0.0;
        s.cursor_telemetry[0].pose.as_mut().unwrap().blur[4] = 256.0;
        assert!(s.validate().is_err());
    }

    #[test]
    fn preflights_large_late_fades_and_reuses_the_maximum_tile() {
        let mut s = scene(json!({
            "cursorTelemetry":[{"timeMs":0,"cx":0.5,"cy":0.5},{"timeMs":966.666,"cx":0.5,"cy":0.5,"pose":{
                "height":2800.0,"rotation":0.5,"alpha":0.5,"shadowAlpha":0.0,"idleBlur":40.0,
                "shadowY":0.0,"shadowBlur":0.0,"blur":[0.0,0.0,0.0,0.0,0.0]
            }}],"cursorSize":30,
            "cursorAtlasEntries":[{"index":0,"x":0,"y":0,"width":256,"height":256,"anchorX":0.5,"anchorY":0.25,"aspectRatio":1}]
        }));
        s.validate().unwrap();
        assert_eq!(s.frame(0, [0.0, 0.0, 1.0, 1.0]).idle, [0.0; 4]);
        assert_eq!(
            s.idle_capacity(),
            Err("Idle pointer texture exceeds 2048 pixels")
        );
        s.cursor_telemetry[1].pose.as_mut().unwrap().height = 80.0;
        let last = s.frame(29, [0.0, 0.0, 1.0, 1.0]);
        assert!(last.idle[3] > 0.0);
        assert_eq!(s.idle_capacity(), Ok(last.idle[3] as u32));
    }

    #[test]
    fn unsupported_layers_are_explicit_errors() {
        let mut r = request();
        r["webcam"] = json!(true);
        assert!(serde_json::from_value::<Scene>(r).is_err());
        for missing in [
            json!({"cursorTelemetry":[{"timeMs":0,"cx":0.1,"cy":0.1}]}),
            json!({"zoomTelemetry":[{"timeMs":0,"scale":1,"x":0,"y":0}]}),
        ] {
            assert!(scene(missing).validate().is_err());
        }
    }
}
