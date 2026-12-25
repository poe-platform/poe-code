use super::Raster;

fn tap_count(source: usize, target: usize) -> usize {
    if source == target {
        1
    } else {
        source
            .saturating_sub(2)
            .min(1 + (2. * (source as f64 / target as f64).max(1.)).ceil() as usize)
            .max(1)
    }
}

fn weights(source: usize, target: usize, precision: i32) -> Vec<Vec<(usize, i32)>> {
    let step = (source as f64 * 65536. / target as f64).round();
    let count = tap_count(source, target);
    (0..target)
        .map(|destination| {
            let center = (destination as f64 + 0.5) * step / 65536. - 0.5;
            let start = (center - (count as f64 - 2.) / 2.).trunc() as i64;
            let mut row: Vec<(usize, f64)> = Vec::with_capacity(count);
            for tap in 0..count {
                let distance = (start as f64 + tap as f64 - center).abs()
                    * (target as f64 / source as f64).min(1.);
                let weight = (1. - distance).max(0.);
                let index = (start + tap as i64).clamp(0, source as i64 - 1) as usize;
                // swscale folds clamped edge taps before quantizing coefficients.
                if let Some(last) = row.last_mut()
                    && last.0 == index
                {
                    last.1 += weight;
                } else {
                    row.push((index, weight));
                }
            }
            let sum = row.iter().map(|tap| tap.1).sum::<f64>();
            let mut error = 0.;
            row.into_iter()
                .map(|(index, weight)| {
                    let value = weight / sum * f64::from(precision) + error;
                    let quantized = value.round();
                    error = value - quantized;
                    (index, quantized as i32)
                })
                .collect()
        })
        .collect()
}

pub(super) fn scale(
    image: &mut Raster,
    width: usize,
    height: usize,
    limit: usize,
) -> Result<(), &'static str> {
    let (iw, ih) = (image.width, image.height);
    if (iw, ih) == (width, height) {
        return Ok(());
    }
    // Packed RGB uses half-width input chroma for reductions of at least 2x.
    let half_chroma = iw.is_multiple_of(2) && width <= iw / 2;
    let chroma_width = if half_chroma { iw / 2 } else { iw };
    let horizontal_size = width.saturating_mul(tap_count(iw, width));
    let chroma_size = width.saturating_mul(tap_count(chroma_width, width));
    let vertical_size = height.saturating_mul(tap_count(ih, height));
    let output_size = width.saturating_mul(height);
    let intermediate_size = width.saturating_mul(ih);
    // Include the source, output, signed 15-bit intermediate planes, coefficient
    // tables and a temporary coefficient row before allocating any of them.
    let allocation = image
        .pixels
        .len()
        .saturating_mul(4)
        .saturating_add(output_size.saturating_mul(4))
        .saturating_add(intermediate_size.saturating_mul(size_of::<[i16; 3]>()))
        .saturating_add(
            horizontal_size
                .saturating_add(chroma_size)
                .saturating_add(vertical_size)
                .saturating_mul(2 * size_of::<(usize, f64)>()),
        )
        .saturating_add(
            width
                .saturating_mul(2)
                .saturating_add(height)
                .saturating_mul(size_of::<Vec<(usize, i32)>>()),
        );
    if allocation > limit {
        return Err("image exceeds memory budget");
    }
    let work = horizontal_size
        .saturating_add(chroma_size)
        .saturating_mul(ih)
        .saturating_add(vertical_size.saturating_mul(width));
    if work > limit.saturating_mul(32) {
        return Err("image scaling work limit exceeded");
    }
    let horizontal = weights(iw, width, 16384);
    let chroma = half_chroma.then(|| weights(chroma_width, width, 16384));
    let chroma = chroma.as_ref().unwrap_or(&horizontal);
    let vertical = weights(ih, height, 4096);
    let mut intermediate = vec![[0i16; 3]; intermediate_size];
    for y in 0..ih {
        for x in 0..width {
            let mut luma = 0;
            let mut u = 0;
            let mut v = 0;
            for &(sx, weight) in &horizontal[x] {
                let [r, g, b, _] = image.pixels[y * iw + sx].map(i32::from);
                luma += ((8414 * r + 16519 * g + 3208 * b + 524544) >> 9) * weight;
            }
            for &(sx, weight) in &chroma[x] {
                let from = y * iw + sx * if half_chroma { 2 } else { 1 };
                let [mut r, mut g, mut b, _] = image.pixels[from].map(i32::from);
                if half_chroma {
                    r += i32::from(image.pixels[from + 1][0]);
                    g += i32::from(image.pixels[from + 1][1]);
                    b += i32::from(image.pixels[from + 1][2]);
                }
                let (offset, shift) = if half_chroma {
                    (8389120, 10)
                } else {
                    (4194560, 9)
                };
                u += ((-4865 * r - 9528 * g + 14392 * b + offset) >> shift) * weight;
                v += ((14392 * r - 12061 * g - 2332 * b + offset) >> shift) * weight;
            }
            intermediate[y * width + x] = [(luma >> 13) as i16, (u >> 13) as i16, (v >> 13) as i16];
        }
    }
    // The general packed converter rounds to nine fractional bits; swscale's
    // one/two-tap converter truncates before the limited-range RGB conversion.
    let round = if vertical
        .iter()
        .any(|row| row.iter().filter(|tap| tap.1 != 0).count() > 2)
    {
        512
    } else {
        0
    };
    let mut pixels = Vec::with_capacity(output_size);
    for row in &vertical {
        for x in 0..width {
            let mut sums = [round; 3];
            for &(sy, weight) in row {
                for (sum, value) in sums.iter_mut().zip(intermediate[sy * width + x]) {
                    *sum += i64::from(value) * i64::from(weight);
                }
            }
            let luma = ((sums[0] >> 10) - 8192) * 9539 + 2097152;
            let u = (sums[1] >> 10) - 65536;
            let v = (sums[2] >> 10) - 65536;
            pixels.push([
                ((luma + v * 13075) >> 22).clamp(0, 255) as u8,
                ((luma - v * 6660 - u * 3209) >> 22).clamp(0, 255) as u8,
                ((luma + u * 16525) >> 22).clamp(0, 255) as u8,
                255,
            ]);
        }
    }
    image.pixels = pixels;
    image.width = width;
    image.height = height;
    Ok(())
}
