use super::super::y4m::{Frame, bt601};

pub(super) fn apply(raw: &str, frame: &mut Frame, limit: usize) -> Result<(), String> {
    let mut saturation = 1.;
    let (mut degrees, mut radians) = (false, false);
    for (position, option) in raw.split(':').enumerate() {
        if raw.is_empty() {
            break;
        }
        let (key, value) = option.split_once('=').unwrap_or((
            match position {
                0 => "h",
                1 => "s",
                2 => "H",
                3 => "b",
                _ => "unsupported",
            },
            option,
        ));
        let value = value
            .trim()
            .trim_matches('\'')
            .parse::<f64>()
            .ok()
            .filter(|v| v.is_finite())
            .ok_or_else(|| format!("hue: invalid {key}"))?;
        match key.trim() {
            "s" if value == 0. || value == 1. => saturation = value,
            "h" if value == 0. => degrees = true,
            "H" if value == 0. => radians = true,
            "b" if value == 0. => {}
            _ => return Err(format!("hue: unsupported option {key}={value}")),
        }
    }
    if degrees && radians {
        return Err("hue: H and h options are incompatible".into());
    }
    if frame.bytes() > limit {
        return Err("hue: image exceeds memory budget".into());
    }
    match frame {
        Frame::Yuv420 {
            width,
            height,
            planes,
            ..
        } => {
            if saturation == 0. {
                planes[*width * *height..].fill(128);
            }
        }
        Frame::Rgb(image) => {
            if image.gray {
                return Ok(());
            }
            for pixel in &mut image.pixels {
                let [r, g, b, _] = pixel.map(i32::from);
                // RGB negotiates limited-range YUV444. swscale rounds through
                // six fractional bits before the 8-bit plane; neutral chroma
                // then expands that rounded luma back to full-range RGB.
                let y = (8414 * r + 16519 * g + 3208 * b + (33 << 14) + 256) >> 15;
                let (u, v) = if saturation == 0. {
                    (128, 128)
                } else {
                    (
                        (-4865 * r - 9528 * g + 14392 * b + (257 << 14) + 256) >> 15,
                        (14392 * r - 12061 * g - 2332 * b + (257 << 14) + 256) >> 15,
                    )
                };
                pixel[..3].copy_from_slice(&bt601(y - 16, u - 128, v - 128)[..3]);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desaturation_preserves_luma_and_retained_yuv_format() {
        // FFmpeg 7.0.2: every U/V sample becomes 128, including odd dimensions.
        for raw in ["", "s=1", "s=0"] {
            let frame = Frame::Yuv420 {
                width: 3,
                height: 1,
                planes: vec![0, 235, 255, 0, 255, 17, 239],
                truncate_rgb: true,
            };
            let frame = super::super::Filter::new("hue", raw)
                .apply_frame(frame, 7)
                .unwrap();
            let Frame::Yuv420 {
                planes,
                truncate_rgb,
                ..
            } = frame
            else {
                panic!("lost YUV planes")
            };
            assert_eq!(&planes[..3], &[0, 235, 255]);
            assert_eq!(
                &planes[3..],
                if raw == "s=0" {
                    &[128; 4]
                } else {
                    &[0, 255, 17, 239]
                }
            );
            assert!(truncate_rgb);
        }
    }

    #[test]
    fn desaturation_checks_memory_before_mutating_planes() {
        let mut frame = Frame::Yuv420 {
            width: 2,
            height: 2,
            planes: vec![16; 6],
            truncate_rgb: false,
        };
        assert!(
            apply("s=0", &mut frame, 5)
                .unwrap_err()
                .contains("memory budget")
        );
        let Frame::Yuv420 { planes, .. } = frame else {
            unreachable!()
        };
        assert_eq!(planes, [16; 6]);
    }
}
