use super::super::y4m::Frame;

fn coefficients(sigma: f32, steps: i32) -> (f32, f32, f32) {
    let lambda = f64::from(sigma * sigma) / (2. * f64::from(steps));
    let nu = (1. + 2. * lambda - (1. + 4. * lambda).sqrt()) / (2. * lambda);
    let normal = |value: f32, fallback| if value.is_normal() { value } else { fallback };
    (
        normal(nu as f32, 0.),
        normal((1. / (1. - nu)) as f32, 1.),
        normal((nu / lambda).powi(steps) as f32, 1.),
    )
}

pub(super) fn apply(raw: &str, frame: &mut Frame, limit: usize) -> Result<(), String> {
    let mut options = [0.5, 1., 15., -1.];
    for (position, option) in raw
        .trim_end_matches(':')
        .split(':')
        .filter(|_| !raw.is_empty())
        .enumerate()
    {
        let (slot, value) = if let Some((key, value)) = option.split_once('=') {
            let slot = match key.trim() {
                "sigma" => 0,
                "steps" => 1,
                "planes" => 2,
                "sigmaV" => 3,
                _ => return Err(format!("gblur: unsupported option {key}")),
            };
            (slot, value)
        } else {
            (position, option)
        };
        let value = value
            .trim()
            .parse::<f64>()
            .map_err(|_| "gblur: invalid option value")?;
        let (min, max) = match slot {
            0 => (0., 1024.),
            1 => (1., 6.),
            2 => (0., 15.),
            3 => (-1., 1024.),
            _ => return Err("gblur: too many options".into()),
        };
        if !value.is_finite() || !(min..=max).contains(&value) {
            return Err("gblur: option out of range".into());
        }
        options[slot] = if slot == 1 || slot == 2 {
            value.round_ties_even() as f32
        } else {
            value as f32
        };
    }
    let [sigma, steps, planes, sigma_v] = options;
    let steps = steps as i32;
    let planes = planes as u8;
    let horizontal = coefficients(sigma, steps);
    let vertical = coefficients(if sigma_v < 0. { sigma } else { sigma_v }, steps);
    if planes == 0 || horizontal.0 == 0. && vertical.0 == 0. {
        return Ok(());
    }
    let (width, height, channels) = match frame {
        Frame::Rgb(im) => (
            im.width,
            im.height,
            if im.gray {
                1
            } else if im.alpha {
                4
            } else {
                3
            },
        ),
        Frame::Yuv420 { width, height, .. } => (*width, *height, 3),
    };
    let count = width
        .checked_mul(height)
        .ok_or("gblur: image exceeds memory budget")?;
    if count == 0 {
        return Ok(());
    }
    if count
        .saturating_mul(size_of::<f32>())
        .saturating_add(frame.bytes())
        > limit
    {
        return Err("gblur: image exceeds memory budget".into());
    }
    // A single plane is reused, independent of sigma. Steps are bounded above
    // so a large blur radius cannot multiply the work or allocation size.
    let mut buffer = vec![0f32; count];
    let scale = horizontal.2 * vertical.2;
    let mut offset = 0;
    for plane in 0..channels {
        let (w, h) = match frame {
            Frame::Yuv420 { .. } if plane > 0 => (width.div_ceil(2), height.div_ceil(2)),
            _ => (width, height),
        };
        let count = w * h;
        // Planar RGB order is G, B, R, A; YUV planes stay in their native domain.
        let channel = [1, 2, 0, 3][plane];
        if planes & (1 << plane) != 0 {
            for (i, value) in buffer[..count].iter_mut().enumerate() {
                *value = f32::from(match frame {
                    Frame::Rgb(im) => im.pixels[i][channel],
                    Frame::Yuv420 { planes, .. } => planes[offset + i],
                });
            }
            // FFmpeg 8's scalar causal/anticausal recurrence. Each operation
            // stays in float32, including boundary scaling and final rounding.
            for (length, lines, stride, (nu, boundary, _)) in
                [(w, h, 1, horizontal), (h, w, w, vertical)]
            {
                for line in 0..lines {
                    let start = if stride == 1 { line * w } else { line };
                    let end = start + (length - 1) * stride;
                    for _ in 0..steps {
                        buffer[start] *= boundary;
                        for i in ((start + stride)..=end).step_by(stride) {
                            buffer[i] += nu * buffer[i - stride];
                        }
                        buffer[end] *= boundary;
                        for i in (start..end).step_by(stride).rev() {
                            buffer[i] += nu * buffer[i + stride];
                        }
                    }
                }
            }
            for (i, &value) in buffer[..count].iter().enumerate() {
                let value = (value * scale).clamp(0., 255.).round_ties_even() as u8;
                match frame {
                    Frame::Rgb(im) if im.gray => im.pixels[i][..3].fill(value),
                    Frame::Rgb(im) => im.pixels[i][channel] = value,
                    Frame::Yuv420 { planes, .. } => planes[offset + i] = value,
                }
            }
        }
        offset += count;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retained_yuv_planes_match_recorded_scalar_ffmpeg() {
        // FFmpeg 7.0.2 -cpuflags 0, shared with the command's gblur.test.ts.
        // Test retained planes directly: the Y4M reader converts input to RGB.
        for (options, expected) in [
            (
                "2:3:1",
                "00c2d98bbd6fb0dbe2bb5abbca354bc686cdcac83e4ae176e645b4bdfb434a80",
            ),
            (
                "1:1:6",
                "d32846e1a08b0438c3b19325b878dd82f05b83b8fd9903387e8d1a779bbd5c42",
            ),
        ] {
            let mut planes: Vec<u8> = (0..1024)
                .map(|i| if i == 0 || i == 528 { 245 } else { 20 })
                .collect();
            planes.extend((0..256).map(|i| if i == 0 { 200 } else { 80 }));
            planes.extend((0..256).map(|i| if i == 128 { 230 } else { 120 }));
            let mut frame = Frame::Yuv420 {
                width: 32,
                height: 32,
                planes,
                truncate_rgb: false,
            };
            apply(options, &mut frame, 8192).unwrap();
            let Frame::Yuv420 { planes, .. } = frame else {
                panic!("YUV planes must be retained")
            };
            assert_eq!(
                crate::commands::archive::hex_enc(&safe_bash_checksum_engine::sha256_bytes(
                    &planes
                )),
                expected
            );
        }
    }
}
