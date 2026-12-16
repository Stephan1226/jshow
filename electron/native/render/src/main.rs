//! Local macOS video renderer. File paths come from the main process, separate
//! from the declarative JSON scene. Only frame counts are printed to stdout.
mod captions;
#[cfg(target_os = "macos")]
mod media;
mod scene;

#[cfg(target_os = "macos")]
fn render() -> Result<(), Box<dyn std::error::Error>> {
    use media::Media;
    use scene::Scene;
    use std::{
        collections::VecDeque,
        ffi::CString,
        io::Read,
        time::{Duration, Instant},
    };

    let mut args = std::env::args()
        .skip(1)
        .map(CString::new)
        .collect::<Result<Vec<_>, _>>()?;
    // The original four-argument invocation remains valid without captions.
    if args.len() == 4 {
        args.push(CString::default());
    }
    let paths: [CString; 5] = args.try_into().map_err(
        |_| "Expected input, output, background, cursor and optional caption atlas paths",
    )?;
    let mut input = Vec::new();
    const MAX_BYTES: u64 = 128 * 1024 * 1024;
    std::io::stdin()
        .take(MAX_BYTES + 1)
        .read_to_end(&mut input)?;
    if input.len() as u64 > MAX_BYTES {
        return Err("Render plan is too large".into());
    }
    let scene: Scene = serde_json::from_slice(&input)?;
    drop(input);
    scene.validate()?;
    let count = scene.frame_count();
    let mut media = Media::open(&scene, &paths)?;
    // UI times are rounded to milliseconds. Check the entire requested
    // source range, even when a very short segment has only one output frame.
    if scene.source_end_ms() > media.end_ms + 1.0 || scene.source_ms(count - 1) >= media.end_ms {
        return Err("Timeline exceeds source video".into());
    }
    let mut current = media.read()?.ok_or("Video contains no frames")?;
    if current.pts.abs() > 50.0 {
        return Err("Non-zero source offset".into());
    }
    let size = current.size;
    let crop = scene.crop(size[0], size[1])?;
    let mut next = media.read()?;
    // Bound retained surfaces and overlap decode/Metal/VideoToolbox. A single
    // frame of lookahead selects the source by PTS, even for sparse VFR files.
    const CAPACITY: usize = 3;
    let mut pending = VecDeque::with_capacity(CAPACITY);
    let mut last_report = Instant::now();
    for index in 0..count {
        let time = scene.source_ms(index);
        // Skip long removed intervals instead of decoding each discarded
        // frame. Keep preroll for variable-rate presentation timestamps.
        if next.as_ref().is_some_and(|s| time - s.pts > 1500.0) {
            media.seek(time - 250.0)?;
            let sample = media.read()?.ok_or("No sample after seek")?;
            if (sample.pts * 1000.0).round() > (time * 1000.0).round() || sample.size != size {
                return Err("Source could not seek precisely".into());
            }
            current = sample;
            next = media.read()?;
        }
        while next
            .as_ref()
            .is_some_and(|s| (s.pts * 1000.0).round() <= (time * 1000.0).round())
        {
            let sample = next.take().unwrap();
            if sample.pts < current.pts || sample.size != size {
                return Err("Source resolution or timestamp order changed".into());
            }
            current = sample;
            next = media.read()?;
        }
        if next.is_none() && time > current.pts + current.duration.max(0.0) + 80.0 {
            return Err("Video ended before the requested frame".into());
        }
        pending.push_back(media.submit(&current, &scene.frame(index, crop), index)?);
        if pending.len() == CAPACITY {
            let written = media.append(pending.pop_front().unwrap())?;
            if written == 1 || last_report.elapsed() >= Duration::from_millis(125) {
                println!("{written}");
                last_report = Instant::now();
            }
        }
    }
    for frame in pending {
        media.append(frame)?;
    }
    media.finish(count)?;
    println!("{count}");
    Ok(())
}

#[cfg(target_os = "macos")]
fn main() -> std::process::ExitCode {
    if let Err(error) = render() {
        eprintln!("jshow-render: {error}");
        return std::process::ExitCode::FAILURE;
    }
    std::process::ExitCode::SUCCESS
}

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("jshow-render requires an Apple Silicon Mac");
    std::process::exit(1);
}
