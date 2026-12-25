use super::super::y4m::{Frame, bt601};

pub(super) fn apply(raw: &str, frame: &mut Frame, limit: usize) -> Result<(), String> {
    let mut brightness = 0_f32;
    for (position, option) in raw.split(':').enumerate() {
        if raw.is_empty() {
            break;
        }
        let (key, value) = option.split_once('=').unwrap_or((
            match position {
                0 => "contrast",
                1 => "brightness",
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
            .ok_or_else(|| format!("eq: invalid {key}"))?;
        match key.trim() {
            "brightness" => brightness = value.clamp(-1., 1.) as f32,
            "contrast" if value == 1. => {}
            _ => return Err(format!("eq: unsupported option {key}")),
        }
    }
    if frame.bytes() > limit {
        return Err("eq: image exceeds memory budget".into());
    }
    // vf_eq's gamma=contrast=1 path truncates twice when forming the luma bias.
    // Zero brightness bypasses processing, preserving the identity plane.
    let bias = if brightness == 0. {
        0
    } else {
        ((100. * f64::from(brightness) + 100.) as i32 * 511) / 200 - 256
    };
    let adjust = |y: u8| (i32::from(y) + bias).clamp(0, 255) as u8;
    match frame {
        Frame::Yuv420 {
            width,
            height,
            planes,
            ..
        } => {
            for y in &mut planes[..*width * *height] {
                *y = adjust(*y);
            }
        }
        Frame::Rgb(image) => {
            for pixel in &mut image.pixels {
                if image.gray {
                    let y = adjust(pixel[0]);
                    *pixel = [y, y, y, 255];
                } else {
                    let [r, g, b, _] = pixel.map(i32::from);
                    // RGB negotiates limited-range YUV444 for eq. swscale
                    // rounds via six fractional bits before the 8-bit plane.
                    let y = (8414 * r + 16519 * g + 3208 * b + (33 << 14) + 256) >> 15;
                    let u = (-4865 * r - 9528 * g + 14392 * b + (257 << 14) + 256) >> 15;
                    let v = (14392 * r - 12061 * g - 2332 * b + (257 << 14) + 256) >> 15;
                    *pixel = bt601(i32::from(adjust(y as u8)) - 16, u - 128, v - 128);
                }
            }
            image.alpha = false;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn brightness_preserves_planar_chroma_and_clips_luma() {
        // Recorded FFmpeg luma; chroma must survive byte-for-byte.
        for (options, luma) in [
            ("brightness=0.2", [57, 80, 103, 126, 149, 172, 195, 218]),
            ("1:0.2", [57, 80, 103, 126, 149, 172, 195, 218]),
            ("brightness=-0.25", [0, 0, 0, 11, 34, 57, 80, 103]),
            ("brightness=0.01", [6, 29, 52, 75, 98, 121, 144, 167]),
            ("brightness=-0.01", [3, 26, 49, 72, 95, 118, 141, 164]),
            ("brightness=2", [255; 8]),
            ("brightness=1e99", [255; 8]),
            ("brightness=-2", [0; 8]),
            ("", [7, 30, 53, 76, 99, 122, 145, 168]),
        ] {
            let frame = Frame::Yuv420 {
                width: 4,
                height: 2,
                planes: vec![7, 30, 53, 76, 99, 122, 145, 168, 0, 255, 17, 239],
                truncate_rgb: true,
            };
            let frame = super::super::Filter::new("eq", options)
                .apply_frame(frame, 12)
                .unwrap();
            let Frame::Yuv420 {
                planes,
                truncate_rgb,
                ..
            } = frame
            else {
                panic!("lost YUV planes")
            };
            assert_eq!(
                planes,
                [luma.as_slice(), &[0, 255, 17, 239]].concat(),
                "{options}"
            );
            assert!(truncate_rgb);
        }
    }

    #[test]
    fn brightness_respects_frame_memory_limit() {
        let mut frame = Frame::Yuv420 {
            width: 2,
            height: 2,
            planes: vec![128; 6],
            truncate_rgb: false,
        };
        assert!(
            apply("brightness=0.2", &mut frame, 5)
                .unwrap_err()
                .contains("memory budget")
        );
        let Frame::Yuv420 { planes, .. } = frame else {
            unreachable!()
        };
        assert_eq!(planes, [128; 6]);
    }
}
