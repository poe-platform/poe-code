use super::super::y4m::Frame;

pub(super) fn apply(raw: &str, frame: &mut Frame, limit: usize) -> Result<(), String> {
    let mut radii = [2i32, -1, -1];
    let mut powers = [2i32, -1, -1];
    for (position, option) in raw.split(':').filter(|_| !raw.is_empty()).enumerate() {
        let (slot, value) = if let Some((key, value)) = option.split_once('=') {
            let slot = match key.trim() {
                "lr" | "luma_radius" => 0,
                "lp" | "luma_power" => 1,
                "cr" | "chroma_radius" => 2,
                "cp" | "chroma_power" => 3,
                "ar" | "alpha_radius" => 4,
                "ap" | "alpha_power" => 5,
                _ => return Err(format!("boxblur: unsupported option {key}")),
            };
            (slot, value)
        } else {
            (position, option)
        };
        let value = value
            .trim()
            .parse::<i32>()
            .map_err(|_| "boxblur: invalid radius or power")?;
        if slot >= 6 || value < if slot == 3 || slot == 5 { -1 } else { 0 } {
            return Err("boxblur: invalid radius or power".into());
        }
        if slot % 2 == 0 {
            radii[slot / 2] = value;
        } else {
            powers[slot / 2] = value;
        }
    }
    for i in 1..3 {
        if radii[i] == -1 {
            radii[i] = radii[0];
        }
        if powers[i] == -1 {
            powers[i] = powers[0];
        }
    }
    let (width, height, channels, chroma_width, chroma_height) = match frame {
        Frame::Rgb(im) => (
            im.width,
            im.height,
            if im.alpha { 4 } else { 3 },
            im.width,
            im.height,
        ),
        Frame::Yuv420 { width, height, .. } => {
            (*width, *height, 3, width.div_ceil(2), height.div_ceil(2))
        }
    };
    let gray = matches!(frame, Frame::Rgb(im) if im.gray);
    let mut work = 0usize;
    for (slot, (&radius, &power)) in radii.iter().zip(&powers).enumerate() {
        if slot == 2 && channels < 4 || slot == 1 && gray {
            continue;
        }
        let (w, h) = if slot == 1 {
            (chroma_width, chroma_height)
        } else {
            (width, height)
        };
        if radius as usize > w.min(h) / 2 {
            return Err("boxblur: invalid radius".into());
        }
        if radius != 0 && power != 0 {
            // Two directions and up to two chroma planes; charge line copies
            // and the initial sliding sums as well as every repeated pass.
            work = work.saturating_add(
                w.saturating_mul(h)
                    .saturating_mul(power as usize + 1)
                    .saturating_mul(if slot == 1 || gray { 12 } else { 4 }),
            );
        }
    }
    if work > limit.saturating_mul(32) {
        return Err("boxblur: pixel work limit exceeded".into());
    }
    if work == 0 {
        return Ok(());
    }
    let length = width.max(height);
    if length.saturating_mul(2).saturating_add(frame.bytes()) > limit {
        return Err("boxblur: image exceeds memory budget".into());
    }
    let mut input = vec![0u8; length];
    let mut output = vec![0u8; length];
    let mut offset = 0;
    for channel in 0..channels {
        // FFmpeg's planar RGB order is G, B, R, A. Its luma options apply
        // to G, and its chroma options apply independently to B and R.
        let (slot, w, h) = match frame {
            Frame::Rgb(_) => (
                if channel == 3 {
                    2
                } else if gray || channel == 1 {
                    0
                } else {
                    1
                },
                width,
                height,
            ),
            Frame::Yuv420 { .. } => {
                if channel == 0 {
                    (0, width, height)
                } else {
                    (1, chroma_width, chroma_height)
                }
            }
        };
        let radius = radii[slot] as usize;
        let power = powers[slot];
        if radius != 0 && power != 0 {
            let divisor = radius * 2 + 1;
            let reciprocal = (65536 + divisor / 2) / divisor;
            // Complete all horizontal passes before beginning vertical passes.
            for vertical in [false, true] {
                let (length, lines, step) = if vertical { (h, w, w) } else { (w, h, 1) };
                for line in 0..lines {
                    let base = if vertical { line } else { line * w };
                    for (position, value) in input[..length].iter_mut().enumerate() {
                        let index = base + position * step;
                        *value = match frame {
                            Frame::Rgb(im) => im.pixels[index][channel],
                            Frame::Yuv420 { planes, .. } => planes[offset + index],
                        };
                    }
                    for _ in 0..power {
                        let sample = |position: isize| -> u64 {
                            let index = if position < 0 {
                                -position - 1
                            } else if position >= length as isize {
                                2 * length as isize - position - 1
                            } else {
                                position
                            };
                            u64::from(input[index as usize])
                        };
                        let r = radius as isize;
                        let mut sum: u64 = (-r..=r).map(sample).sum();
                        for (position, value) in output[..length].iter_mut().enumerate() {
                            *value = ((sum * reciprocal as u64 + 32768) >> 16) as u8;
                            sum = sum + sample(position as isize + r + 1)
                                - sample(position as isize - r);
                        }
                        std::mem::swap(&mut input, &mut output);
                    }
                    for (position, &value) in input[..length].iter().enumerate() {
                        let index = base + position * step;
                        match frame {
                            Frame::Rgb(im) => im.pixels[index][channel] = value,
                            Frame::Yuv420 { planes, .. } => planes[offset + index] = value,
                        }
                    }
                }
            }
        }
        offset += w * h;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_boxblur_uses_alpha_options_for_gray_alpha() {
        let mut image = super::super::Raster {
            width: 4,
            height: 4,
            alpha: true,
            gray: true,
            pixels: vec![[100, 100, 100, 0]; 16],
            page: Default::default(),
            properties: Default::default(),
            density: 72,
            orientation: None,
            quantum: None,
            resolution: Default::default(),
        };
        image.pixels[0][3] = 255;
        let mut frame = Frame::Rgb(image);
        apply("lr=0:ar=1:ap=1", &mut frame, 1024).unwrap();
        let Frame::Rgb(image) = frame else {
            panic!("lost RGB frame")
        };
        assert!(image.pixels.iter().all(|p| p[..3] == [100; 3]));
        assert_eq!(
            image.pixels.iter().map(|p| p[3]).collect::<Vec<_>>(),
            [113, 57, 0, 0, 57, 28, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
        );
    }

    #[test]
    fn video_boxblur_preserves_yuv420_planes() {
        let mut data = Vec::new();
        for (channel, width) in [(0, 8), (1, 4), (2, 4)] {
            data.extend((0..width).flat_map(|y| {
                (0..width).map(move |x| ((17 * x + 33 * y + 61 * channel) % 256) as u8)
            }));
        }
        // Exact native FFmpeg 6.1.1 output for these YUV420 planes. Saturated
        // samples would be lost if filtering round-tripped through clipped RGB.
        for (options, hex) in [
            (
                "1:1",
                "111c2d3e4f60717c2732435465768792485364758697a8b369748596a7b8c9d48a95a6b7c8bdb1a0abb6c7bcb0887d6bccbbaf877c544837e2b48c483c31424d4e596a75646f808b8590a1ac9ba6b7c28b96a7b2a1acbdc8c2cdc2b0d8e3bb8e",
            ),
            (
                "1:2:0:0",
                "1c2534455667767f2f384758697a89924c5564758697a6af6d768596a4afb4b78e97a3aeafada6a2acafaeac9d8f7b71c3b9a28d72635652cfb88f6d4e4642453d4e5f705e6f80917f90a1b2a0b1c2d37a8b9cad9bacbdcebccddeefddeeff10",
            ),
        ] {
            let expected = (0..hex.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
                .collect::<Vec<_>>();
            let mut frame = Frame::Yuv420 {
                width: 8,
                height: 8,
                planes: data.clone(),
                truncate_rgb: false,
            };
            apply(options, &mut frame, 1 << 20).unwrap();
            let Frame::Yuv420 { planes, .. } = frame else {
                panic!("lost YUV planes")
            };
            assert_eq!(planes, expected, "{options}");
        }
    }
}
