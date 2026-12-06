use super::png_pixels::Raster;

#[derive(Clone, Copy)]
pub(super) enum VirtualPixel {
    Edge,
    Background,
    Transparent,
}

/// ImageMagick's eight forward coefficients, followed by the implicit 1.
/// Store the inverse once; every destination center maps back to the source.
pub(super) fn projection(spec: &str) -> Result<[f64; 9], &'static str> {
    let mut matrix = [0.; 9];
    let mut values = spec
        .split(|c: char| c == ',' || c.is_ascii_whitespace())
        .filter(|s| !s.is_empty());
    for value in &mut matrix[..8] {
        *value = values
            .next()
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .ok_or("PerspectiveProjection requires eight finite coefficients")?;
    }
    if values.next().is_some() {
        return Err("PerspectiveProjection requires eight finite coefficients");
    }
    matrix[8] = 1.;
    let scale = matrix.iter().copied().map(f64::abs).fold(1., f64::max);
    for value in &mut matrix {
        *value /= scale;
    }
    let [a, b, c, d, e, f, g, h, i] = matrix;
    let adjugate = [
        e * i - f * h,
        c * h - b * i,
        b * f - c * e,
        f * g - d * i,
        a * i - c * g,
        c * d - a * f,
        d * h - e * g,
        b * g - a * h,
        a * e - b * d,
    ];
    let terms = [a * adjugate[0], b * adjugate[3], c * adjugate[6]];
    let determinant: f64 = terms.iter().sum();
    if !determinant.is_finite()
        || determinant.abs() <= 16. * f64::EPSILON * terms.iter().map(|v| v.abs()).sum::<f64>()
    {
        return Err("Singular perspective projection");
    }
    let inverse = adjugate.map(|v| v / determinant);
    if inverse.iter().any(|v| !v.is_finite()) {
        return Err("Invalid perspective projection");
    }
    Ok(inverse)
}

impl Raster {
    pub(super) fn perspective(
        &mut self,
        inverse: [f64; 9],
        nearest: bool,
        virtual_pixel: VirtualPixel,
        background: [u8; 4],
        limit: usize,
    ) -> Result<(), &'static str> {
        if self.width == 0
            || self.height == 0
            || self
                .width
                .checked_mul(self.height)
                .is_none_or(|n| n > limit / 4)
        {
            return Err("Perspective image exceeds pixel limit");
        }
        // A horizon needs ImageMagick's matte and antialiasing behavior. Reject
        // it before changing pixels instead of silently producing another image.
        for (x, y) in [
            (0., 0.),
            (self.width as f64, 0.),
            (0., self.height as f64),
            (self.width as f64, self.height as f64),
        ] {
            let denominator = inverse[6] * x + inverse[7] * y + inverse[8];
            if !denominator.is_finite() || denominator <= 0. {
                return Err("Perspective horizon crosses image viewport");
            }
        }
        let outside = match virtual_pixel {
            VirtualPixel::Transparent => Some([0; 4]),
            VirtualPixel::Background => Some(background),
            VirtualPixel::Edge => None,
        };
        let sample = |image: &Self, x: f64, y: f64| {
            if (x < 0. || y < 0. || x >= image.width as f64 || y >= image.height as f64)
                && let Some(pixel) = outside
            {
                return pixel;
            }
            image.pixels[y.clamp(0., (image.height - 1) as f64) as usize * image.width
                + x.clamp(0., (image.width - 1) as f64) as usize]
        };
        self.remap(self.width, self.height, |image, x, y| {
            let (x, y) = (x as f64 + 0.5, y as f64 + 0.5);
            let denominator = inverse[6] * x + inverse[7] * y + inverse[8];
            if denominator <= 0. {
                return [0; 4];
            }
            let sx = (inverse[0] * x + inverse[1] * y + inverse[2]) / denominator;
            let sy = (inverse[3] * x + inverse[4] * y + inverse[5]) / denominator;
            if !sx.is_finite() || !sy.is_finite() {
                return [0; 4];
            }
            if nearest {
                return sample(image, sx.floor(), sy.floor());
            }
            let (sx, sy) = (sx - 0.5, sy - 0.5);
            let (ix, iy) = (sx.floor(), sy.floor());
            let (fx, fy) = (sx - ix, sy - iy);
            if fx == 0. && fy == 0. {
                return sample(image, ix, iy);
            }
            let mut sums = [0.; 4];
            for (x, y, weight) in [
                (ix, iy, (1. - fx) * (1. - fy)),
                (ix + 1., iy, fx * (1. - fy)),
                (ix, iy + 1., (1. - fx) * fy),
                (ix + 1., iy + 1., fx * fy),
            ] {
                let pixel = sample(image, x, y);
                let alpha = f64::from(pixel[3]) * weight;
                for c in 0..3 {
                    sums[c] += f64::from(pixel[c]) * alpha;
                }
                sums[3] += alpha;
            }
            [0, 1, 2, 3].map(|c| {
                if c == 3 {
                    sums[3].round() as u8
                } else if sums[3] > 0. {
                    (sums[c] / sums[3]).round() as u8
                } else {
                    0
                }
            })
        });
        self.alpha |= outside.is_some_and(|pixel| pixel[3] != 255)
            || self.pixels.iter().any(|pixel| pixel[3] != 255);
        self.gray = false;
        Ok(())
    }
}
