use crate::{Model, Options, prepare, remaining_time};
use image::{DynamicImage, RgbImage};
use std::{
    ffi::{c_char, c_void},
    io::Cursor,
    time::Instant,
};

pub(super) fn orientation(
    bytes: &[u8],
    options: &Options<'_>,
    threshold: f32,
) -> Result<i64, String> {
    let osd = Options {
        model: Model {
            language: "osd",
            data: include_bytes!("../assets/osd.traineddata"),
        },
        sublanguages: &[],
        ..*options
    };
    let (engine, _, _, started) = prepare(bytes, &osd)?;
    let handle = engine
        .handle
        .lock()
        .map_err(|_| "OCR engine lock poisoned")?;
    let (mut degrees, mut confidence, mut script_confidence) = (0, 0., 0.);
    let mut script = std::ptr::null();
    // Tesseract borrows the initialized engine and returns its own script name.
    // No host model lookup is used: the OSD model is embedded above.
    let detected = unsafe {
        TessBaseAPIDetectOrientationScript(
            *handle,
            &mut degrees,
            &mut confidence,
            &mut script,
            &mut script_confidence,
        )
    };
    remaining_time(options, started)?;
    Ok(if detected != 0 && confidence >= threshold {
        i64::from(360 - degrees).rem_euclid(360)
    } else {
        0
    })
}

unsafe extern "C-unwind" {
    fn TessBaseAPIDetectOrientationScript(
        handle: *mut c_void,
        degrees: *mut i32,
        confidence: *mut f32,
        script: *mut *const c_char,
        script_confidence: *mut f32,
    ) -> i32;
}

pub(super) fn turn(bytes: &[u8], degrees: i64) -> Result<Vec<u8>, String> {
    let image = image::load_from_memory(bytes).map_err(|e| e.to_string())?;
    encode(match degrees {
        90 => image.rotate90(),
        180 => image.rotate180(),
        270 => image.rotate270(),
        _ => image,
    })
}

fn encode(image: DynamicImage) -> Result<Vec<u8>, String> {
    let mut bytes = Cursor::new(Vec::new());
    image
        .write_to(&mut bytes, image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    Ok(bytes.into_inner())
}

pub(super) fn cleanup(
    bytes: &[u8],
    background: bool,
    clean: bool,
    options: &Options<'_>,
) -> Result<Vec<u8>, String> {
    let started = Instant::now();
    let mut image = image::load_from_memory(bytes)
        .map_err(|e| e.to_string())?
        .to_rgb8();
    if background {
        normalize(&mut image, options, started)?;
    }
    if clean {
        let source = image.clone();
        // Remove isolated dark speckles, retaining connected strokes and punctuation.
        for y in 1..image.height().saturating_sub(1) {
            remaining_time(options, started)?;
            for x in 1..image.width().saturating_sub(1) {
                if source.get_pixel(x, y).0.iter().all(|v| *v >= 128) {
                    continue;
                }
                let mut neighbors = 0;
                let mut white = [255_u8; 3];
                for dy in y - 1..=y + 1 {
                    for dx in x - 1..=x + 1 {
                        if dx == x && dy == y {
                            continue;
                        }
                        let pixel = source.get_pixel(dx, dy);
                        if pixel.0.iter().any(|v| *v < 128) {
                            neighbors += 1;
                        }
                        for c in 0..3 {
                            white[c] = white[c].min(pixel[c]);
                        }
                    }
                }
                if neighbors == 0 {
                    image.put_pixel(x, y, image::Rgb(white));
                }
            }
        }
    }
    remaining_time(options, started)?;
    encode(DynamicImage::ImageRgb8(image))
}

fn normalize(image: &mut RgbImage, options: &Options<'_>, started: Instant) -> Result<(), String> {
    // Estimate paper color per half-inch tile. The 90th percentile ignores ink;
    // bilinear interpolation avoids seams across unevenly illuminated scans.
    let size = (options.dpi.unwrap_or(300) / 2).max(16);
    let columns = image.width().div_ceil(size);
    let rows = image.height().div_ceil(size);
    let mut paper = Vec::with_capacity((columns * rows) as usize);
    for row in 0..rows {
        remaining_time(options, started)?;
        for column in 0..columns {
            let mut histogram = [[0_u32; 256]; 3];
            let mut count = 0;
            for y in row * size..((row + 1) * size).min(image.height()) {
                for x in column * size..((column + 1) * size).min(image.width()) {
                    for (channel, value) in image.get_pixel(x, y).0.into_iter().enumerate() {
                        histogram[channel][value as usize] += 1;
                    }
                    count += 1;
                }
            }
            paper.push(histogram.map(|values| {
                let mut sum = 0;
                values
                    .iter()
                    .position(|v| {
                        sum += v;
                        sum * 10 >= count * 9
                    })
                    .unwrap_or(255)
                    .max(1) as f64
            }));
        }
    }
    for y in 0..image.height() {
        remaining_time(options, started)?;
        for x in 0..image.width() {
            let gx = (f64::from(x) / f64::from(size) - 0.5).clamp(0., f64::from(columns - 1));
            let gy = (f64::from(y) / f64::from(size) - 0.5).clamp(0., f64::from(rows - 1));
            let (cx, cy) = (gx as u32, gy as u32);
            let (fx, fy) = (gx.fract(), gy.fract());
            let pixel = image.get_pixel_mut(x, y);
            for c in 0..3 {
                let sample = |dx: u32, dy: u32| {
                    paper[((cy + dy).min(rows - 1) * columns + (cx + dx).min(columns - 1)) as usize]
                        [c]
                };
                let level = sample(0, 0) * (1. - fx) * (1. - fy)
                    + sample(1, 0) * fx * (1. - fy)
                    + sample(0, 1) * (1. - fx) * fy
                    + sample(1, 1) * fx * fy;
                pixel[c] = (f64::from(pixel[c]) * 255. / level).round().clamp(0., 255.) as u8;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cleanup_removes_paper_tint_and_isolated_noise_without_erasing_strokes() {
        let mut image = RgbImage::from_pixel(64, 32, image::Rgb([190, 200, 180]));
        image.put_pixel(5, 5, image::Rgb([0; 3]));
        for x in 20..30 {
            image.put_pixel(x, 15, image::Rgb([0; 3]));
        }
        let bytes = encode(DynamicImage::ImageRgb8(image)).unwrap();
        let cleaned = cleanup(&bytes, true, true, &Options::default()).unwrap();
        let image = image::load_from_memory(&cleaned).unwrap().to_rgb8();
        assert_eq!(image.get_pixel(5, 5).0, [255; 3]);
        assert_eq!(image.get_pixel(40, 20).0, [255; 3]);
        assert_eq!(image.get_pixel(25, 15).0, [0; 3]);
    }
}
