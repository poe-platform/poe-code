//! PNG pixel decoding, including palette/alpha, 16-bit samples and Adam7.
use crate::{image::DecodedImage, inflate::deflate_member_async, png::adler32_async};
use mcp_protocol_rust::cooperate::{block_on, yield_now};
pub fn decode(bytes: &[u8], limit: usize) -> Result<DecodedImage, &'static str> {
    block_on(decode_async(bytes, limit))
}
/// Decode PNG color samples for display in the sRGB color space. Alpha stays linear.
pub fn decode_srgb(bytes: &[u8], limit: usize) -> Result<DecodedImage, &'static str> {
    block_on(decode_pixels_async(bytes, limit, true))
}
pub async fn decode_async(bytes: &[u8], limit: usize) -> Result<DecodedImage, &'static str> {
    decode_pixels_async(bytes, limit, false).await
}
async fn decode_pixels_async(
    bytes: &[u8],
    limit: usize,
    display: bool,
) -> Result<DecodedImage, &'static str> {
    let mut idat_len = 0usize;
    let header = crate::image_header::Png::read_async(bytes, |data| {
        if data.len() > limit - idat_len {
            return Err("image exceeds memory budget");
        }
        idat_len += data.len();
        Ok(())
    })
    .await?;
    if header.truncated {
        return Err("Truncated PNG chunk");
    }
    let h = header.ihdr.ok_or("Invalid PNG header")?;
    let (density, palette, trns) = (
        header.density,
        header.palette,
        header.transparency.unwrap_or_default(),
    );
    let width = u32::from_be_bytes(h[..4].try_into().unwrap()) as usize;
    let height = u32::from_be_bytes(h[4..8].try_into().unwrap()) as usize;
    let count = width
        .checked_mul(height)
        .filter(|&n| n > 0 && n <= limit / 4)
        .ok_or("image exceeds memory budget")?;
    let depth = h[8] as usize;
    let color = h[9];
    let channels = match (color, depth) {
        (0, 1 | 2 | 4 | 8 | 16) | (3, 1 | 2 | 4 | 8) => 1,
        (2, 8 | 16) => 3,
        (4, 8 | 16) => 2,
        (6, 8 | 16) => 4,
        _ => return Err("Unsupported PNG encoding"),
    };
    let passes: &[(usize, usize, usize, usize)] = match &h[10..13] {
        [0, 0, 0] => &[(0, 0, 1, 1)],
        [0, 0, 1] => &[
            (0, 0, 8, 8),
            (4, 0, 8, 8),
            (0, 4, 4, 8),
            (2, 0, 4, 4),
            (0, 2, 2, 4),
            (1, 0, 2, 2),
            (0, 1, 1, 2),
        ],
        _ => return Err("Unsupported PNG encoding"),
    };
    let transfer = if display && header.color_profile && !header.srgb {
        return Err("Unsupported PNG color profile");
    } else if display && !header.srgb {
        if let Some(gamma) = header.gamma {
            let samples = if color == 3 { 256 } else { 1 << depth };
            if samples > limit.saturating_sub(count * 4) {
                return Err("image exceeds memory budget");
            }
            let exponent = 100_000. / f64::from(gamma);
            let mut table = Vec::with_capacity(samples);
            for value in 0..samples {
                if value % 4096 == 0 {
                    yield_now().await;
                }
                let linear = (value as f64 / (samples - 1) as f64).powf(exponent);
                let srgb = if linear <= 0.0031308 {
                    12.92 * linear
                } else {
                    1.055 * linear.powf(1. / 2.4) - 0.055
                };
                table.push((srgb * 255.).round().clamp(0., 255.) as u8);
            }
            Some(table)
        } else {
            None
        }
    } else {
        None
    };
    let stride = (channels * depth).div_ceil(8);
    let mut layout = Vec::new();
    let mut expected = 0usize;
    for &(x, y, dx, dy) in passes {
        let cols = width.saturating_sub(x).div_ceil(dx);
        let rows = height.saturating_sub(y).div_ceil(dy);
        if rows == 0 || cols == 0 {
            continue;
        }
        let bytes = cols
            .checked_mul(channels * depth)
            .ok_or("image exceeds memory budget")?
            .div_ceil(8);
        expected = (bytes + 1)
            .checked_mul(rows)
            .and_then(|n| expected.checked_add(n))
            .filter(|&n| n <= limit)
            .ok_or("image exceeds memory budget")?;
        layout.push((x, y, dx, dy, cols, rows, bytes));
    }
    if idat_len == 0 {
        return Err("unexpected end of file");
    }
    // The header pass validated chunk bounds and CRCs. Walk its input again
    // without joining compressed IDATs into another image-sized allocation.
    let mut chunks = &bytes[8..];
    let idat = std::iter::from_fn(move || {
        let head = chunks.get(..8)?;
        let len = u32::from_be_bytes(head[..4].try_into().unwrap()) as usize;
        if &head[4..] == b"IEND" {
            return None;
        }
        let data = chunks.get(8..8 + len)?;
        chunks = chunks.get(12 + len..)?;
        Some(if &head[4..] == b"IDAT" { data } else { &[] })
    });
    let mut zlib = [0; 2];
    for (byte, &value) in zlib.iter_mut().zip(idat.clone().flatten()) {
        *byte = value;
    }
    if idat_len < 6
        || zlib[0] & 15 != 8
        || zlib[0] >> 4 > 7
        || !u16::from_be_bytes(zlib).is_multiple_of(31)
        || zlib[1] & 32 != 0
    {
        return Err("Invalid zlib header");
    }
    let pieces = idat.clone().scan(2usize, |skip, data| {
        let start = (*skip).min(data.len());
        *skip -= start;
        Some(&data[start..])
    });
    let mut raw = Vec::new();
    let end = deflate_member_async(pieces, expected, Some(&mut raw), expected)
        .await
        .map_err(|error| {
            if error == "image exceeds memory budget" {
                "image exceeds memory budget"
            } else {
                "Invalid PNG image data"
            }
        })?;
    if raw.len() != expected {
        return Err("Truncated PNG image data");
    }
    if !idat
        .flatten()
        .skip(2 + end)
        .take(4)
        .copied()
        .eq(adler32_async(&raw).await.to_be_bytes())
    {
        return Err("incorrect data check");
    }
    let reuse = color == 6 && depth == 8 && h[12] == 0 && transfer.is_none();
    let mut pixels = if reuse {
        Vec::new()
    } else {
        vec![[0; 4]; count]
    };
    let mut pos = 0;
    for (x0, y0, dx, dy, cols, rows, bytes) in layout {
        for y in 0..rows {
            let filter = raw[pos];
            pos += 1;
            let (prior, current) = raw.split_at_mut(pos);
            let previous = if y == 0 {
                &[]
            } else {
                &prior[pos - bytes - 1..pos - 1]
            };
            unfilter_row_async(&mut current[..bytes], previous, stride, filter).await?;
            if reuse {
                pos += bytes;
                continue;
            }
            let row = &raw[pos..pos + bytes];
            for x in 0..cols {
                if x % 4096 == 0 {
                    yield_now().await;
                }
                let sample = |c| -> u16 {
                    let i: usize = x * channels + c;
                    match depth {
                        16 => u16::from_be_bytes([row[i * 2], row[i * 2 + 1]]),
                        8 => row[i].into(),
                        _ => {
                            u16::from(row[i * depth / 8] >> (8 - depth - (i * depth % 8)))
                                & ((1 << depth) - 1)
                        }
                    }
                };
                let byte = |i| match depth {
                    16 => (sample(i) >> 8) as u8,
                    8 => sample(i) as u8,
                    _ => (sample(i) * 255 / ((1 << depth) - 1)) as u8,
                };
                let color_byte = |i| {
                    transfer
                        .as_ref()
                        .map_or_else(|| byte(i), |table| table[sample(i) as usize])
                };
                let palette_byte = |i| {
                    let value = *palette.get(i).unwrap_or(&0);
                    transfer
                        .as_ref()
                        .map_or(value, |table| table[value as usize])
                };
                let transparent = |n| {
                    trns.len() >= n * 2
                        && (0..n).all(|i| {
                            sample(i) == u16::from_be_bytes([trns[2 * i], trns[2 * i + 1]])
                        })
                };
                pixels[(y0 + y * dy) * width + x0 + x * dx] = match color {
                    0 => [
                        color_byte(0),
                        color_byte(0),
                        color_byte(0),
                        if transparent(1) { 0 } else { 255 },
                    ],
                    2 => [
                        color_byte(0),
                        color_byte(1),
                        color_byte(2),
                        if transparent(3) { 0 } else { 255 },
                    ],
                    3 => {
                        let i = sample(0) as usize;
                        [
                            palette_byte(i * 3),
                            palette_byte(i * 3 + 1),
                            palette_byte(i * 3 + 2),
                            *trns.get(i).unwrap_or(&255),
                        ]
                    }
                    4 => [color_byte(0), color_byte(0), color_byte(0), byte(1)],
                    _ => [color_byte(0), color_byte(1), color_byte(2), byte(3)],
                };
            }
            pos += bytes;
        }
    }
    if reuse {
        // Keep original row positions until every filter has consumed its prior row.
        let row = width * 4;
        for y in 0..height {
            for x in (0..row).step_by(16384) {
                yield_now().await;
                let length = (row - x).min(16384);
                let start = y * (row + 1) + 1 + x;
                raw.copy_within(start..start + length, y * row + x);
            }
        }
        raw.truncate(count * 4);
        let pointer = Box::into_raw(raw.into_boxed_slice()).cast::<[u8; 4]>();
        // SAFETY: Both slice types have alignment one and exactly count * 4
        // initialized bytes. Boxing removes excess capacity before changing
        // element type, preserving the allocation layout used for deallocation.
        pixels =
            unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(pointer, count)).into_vec() };
    }
    Ok(DecodedImage {
        width,
        height,
        gray: color == 4 || (color == 0 && trns.is_empty()),
        density,
        orientation: header.orientation,
        alpha: matches!(color, 4 | 6) || !trns.is_empty(),
        pixels,
    })
}

pub fn unfilter_row(
    row: &mut [u8],
    previous: &[u8],
    stride: usize,
    filter: u8,
) -> Result<(), &'static str> {
    block_on(unfilter_row_async(row, previous, stride, filter))
}
async fn unfilter_row_async(
    row: &mut [u8],
    previous: &[u8],
    stride: usize,
    filter: u8,
) -> Result<(), &'static str> {
    // Choose the filter once for each cooperative chunk.
    for start in (0..row.len()).step_by(4096) {
        yield_now().await;
        let end = (start + 4096).min(row.len());
        match filter {
            0 => return Ok(()),
            1 => {
                for i in start.max(stride)..end {
                    row[i] = row[i].wrapping_add(row[i - stride]);
                }
            }
            2 => {
                for (byte, &up) in row[start..end]
                    .iter_mut()
                    .zip(previous.get(start..).unwrap_or_default())
                {
                    *byte = byte.wrapping_add(up);
                }
            }
            3 => {
                for i in start..end {
                    let left = i.checked_sub(stride).map_or(0, |j| row[j]);
                    let up = previous.get(i).copied().unwrap_or(0);
                    row[i] = row[i].wrapping_add(((u16::from(left) + u16::from(up)) / 2) as u8);
                }
            }
            4 => {
                for i in start..end {
                    let left = i.checked_sub(stride).map_or(0, |j| row[j]);
                    let up = previous.get(i).copied().unwrap_or(0);
                    let ul = i
                        .checked_sub(stride)
                        .and_then(|j| previous.get(j))
                        .copied()
                        .unwrap_or(0);
                    let p = i32::from(left) + i32::from(up) - i32::from(ul);
                    let pred = [left, up, ul]
                        .into_iter()
                        .min_by_key(|c| (p - i32::from(*c)).abs())
                        .unwrap();
                    row[i] = row[i].wrapping_add(pred);
                }
            }
            _ => return Err("Invalid PNG filter"),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        future::Future,
        pin::pin,
        task::{Context, Poll, Waker},
    };

    #[test]
    fn unfilter_yields_before_work_and_between_bounded_chunks() {
        for polls in 1..=5 {
            let mut row = vec![0; 12289];
            let previous = vec![1; row.len()];
            {
                let mut future = pin!(unfilter_row_async(&mut row, &previous, 4, 2));
                let mut context = Context::from_waker(Waker::noop());
                for poll in 1..=polls {
                    let expected = if poll < 5 {
                        Poll::Pending
                    } else {
                        Poll::Ready(Ok(()))
                    };
                    assert_eq!(future.as_mut().poll(&mut context), expected);
                }
            }
            let processed = ((polls - 1) * 4096).min(row.len());
            assert!(row[..processed].iter().all(|&byte| byte == 1));
            assert!(row[processed..].iter().all(|&byte| byte == 0));
        }
    }
}
