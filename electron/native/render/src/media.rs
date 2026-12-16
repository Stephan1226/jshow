//! Thin, single-threaded safe owners for the AVFoundation / Metal bridge.
use crate::scene::{Frame, Scene};
use std::ffi::{CString, c_char, c_void};
use std::ptr::NonNull;

type Handle = *mut c_void;
unsafe extern "C" {
    fn js_open(
        source: *const c_char,
        destination: *const c_char,
        wallpaper: *const c_char,
        cursor: *const c_char,
        captions: *const u8,
        caption_width: u32,
        caption_height: u32,
        idle_capacity: u32,
        shader: *const c_char,
        width: u32,
        height: u32,
        fps: i32,
        bitrate: u32,
        color: u32,
        blur: f32,
        atlas_size: *mut u32,
        end_ms: *mut f64,
    ) -> Handle;
    fn js_seek(context: Handle, start_ms: f64) -> i32;
    fn js_read(
        context: Handle,
        image: *mut Handle,
        pts: *mut f64,
        duration: *mut f64,
        size: *mut u32,
    ) -> i32;
    fn js_release_pixel(pixel: Handle);
    fn js_submit(context: Handle, image: Handle, frame: *const Frame, bytes: usize) -> Handle;
    fn js_append(context: Handle, pending: Handle, frame: u32) -> i32;
    fn js_finish(context: Handle, count: u32) -> i32;
    fn js_drop(retained: Handle);
}

// Each handle is returned retained by js_open or js_submit. Neither the
// reader nor the command queue can be accessed after the final Rust drop.
struct Retained(NonNull<c_void>);
impl Drop for Retained {
    fn drop(&mut self) {
        unsafe {
            js_drop(self.0.as_ptr());
        }
    }
}

pub struct Media {
    raw: Retained,
    pub end_ms: f64,
}
pub struct Pending {
    raw: Retained,
    index: u32,
}
pub struct Sample {
    pixel: NonNull<c_void>,
    pub pts: f64,
    pub duration: f64,
    pub size: [u32; 2],
}
impl Drop for Sample {
    fn drop(&mut self) {
        unsafe {
            js_release_pixel(self.pixel.as_ptr());
        }
    }
}

impl Media {
    pub fn open(scene: &Scene, paths: &[CString; 5]) -> Result<Self, &'static str> {
        let idle_capacity = scene.idle_capacity()?;
        let mut atlas = [0; 2];
        let mut end_ms = 0.0;
        let shader = CString::new(include_str!("composite.metal")).expect("Invalid Metal source");
        let [source, dest, background, cursor, captions] = paths;
        if scene.caption_track.is_none() != captions.as_bytes().is_empty() {
            return Err("Caption plan and atlas must be supplied together");
        }
        let [caption_width, caption_height] = scene
            .caption_track
            .as_ref()
            .map_or([0, 0], |track| track.dimensions());
        let pixels = scene
            .caption_track
            .as_ref()
            .map(|track| track.load_pixels(captions))
            .transpose()?;
        let caption_data = pixels
            .as_ref()
            .map_or(std::ptr::null(), |bytes| bytes[8..].as_ptr());
        let color = scene.background()?;
        // Strings and pixels live through js_open, which synchronously
        // copies them into native objects. Output buffers match the C ABI.
        let handle = unsafe {
            js_open(
                source.as_ptr(),
                dest.as_ptr(),
                background.as_ptr(),
                cursor.as_ptr(),
                caption_data,
                caption_width,
                caption_height,
                idle_capacity,
                shader.as_ptr(),
                scene.width,
                scene.height,
                scene.frame_rate as i32,
                scene.bitrate,
                color,
                scene.background_blur_px,
                atlas.as_mut_ptr(),
                &mut end_ms,
            )
        };
        let raw = Retained(NonNull::new(handle).ok_or("Cannot initialize native rendering")?);
        scene.validate_atlas(atlas[0], atlas[1])?;
        Ok(Self { raw, end_ms })
    }

    fn handle(&self) -> Handle {
        self.raw.0.as_ptr()
    }

    pub fn seek(&mut self, start_ms: f64) -> Result<(), &'static str> {
        if unsafe { js_seek(self.handle(), start_ms) } == 0 {
            return Err("Cannot seek across removed media");
        }
        Ok(())
    }

    pub fn read(&mut self) -> Result<Option<Sample>, &'static str> {
        let mut image = std::ptr::null_mut();
        let mut pts = 0.0;
        let mut duration = 0.0;
        let mut size = [0; 2];
        let status = unsafe {
            js_read(
                self.handle(),
                &mut image,
                &mut pts,
                &mut duration,
                size.as_mut_ptr(),
            )
        };
        if status == 0 {
            return Ok(None);
        }
        let pixel = NonNull::new(image).ok_or("Video decoding failed")?;
        let sample = Sample {
            pixel,
            pts,
            duration,
            size,
        };
        if !pts.is_finite() || size.iter().any(|n| !(2..=16384).contains(n)) {
            return Err("Invalid decoded video sample");
        }
        Ok(Some(sample))
    }

    pub fn submit(
        &mut self,
        sample: &Sample,
        frame: &Frame,
        index: u32,
    ) -> Result<Pending, &'static str> {
        // js_submit retains its own reference to the source pixel buffer and
        // copies the frame uniforms before it queues asynchronous GPU work.
        let job = unsafe {
            js_submit(
                self.handle(),
                sample.pixel.as_ptr(),
                frame,
                size_of::<Frame>(),
            )
        };
        let raw = Retained(NonNull::new(job).ok_or("Cannot schedule a Metal frame")?);
        Ok(Pending { raw, index })
    }

    pub fn append(&mut self, frame: Pending) -> Result<u32, &'static str> {
        if unsafe { js_append(self.handle(), frame.raw.0.as_ptr(), frame.index) } == 0 {
            return Err("Cannot encode completed Metal frame");
        }
        Ok(frame.index + 1)
    }
    pub fn finish(self, count: u32) -> Result<(), &'static str> {
        if unsafe { js_finish(self.handle(), count) } == 0 {
            return Err("Cannot finalize MP4");
        }
        Ok(())
    }
}
