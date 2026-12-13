use super::png_pixels::Raster;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Kernel {
    Default,
    Sample,
    Scale,
    Nearest,
    Box,
    Linear,
    Hermite,
    Catrom,
    Cubic,
    Mitchell,
    Lanczos2,
    Lanczos3,
    LanczosSharp,
}
impl Kernel {
    pub fn parse(raw: &str) -> Self {
        match raw.to_ascii_lowercase().as_str() {
            "point" | "nearest" => Self::Nearest,
            "box" => Self::Box,
            "triangle" | "linear" | "bilinear" => Self::Linear,
            "hermite" => Self::Hermite,
            "catrom" => Self::Catrom,
            "cubic" | "spline" => Self::Cubic,
            "mitchell" => Self::Mitchell,
            "lanczos2" => Self::Lanczos2,
            "lanczossharp" => Self::LanczosSharp,
            _ => Self::Lanczos3,
        }
    }
    fn support(self) -> f64 {
        match self {
            Self::Box => 0.5,
            Self::Linear | Self::Hermite => 1.,
            Self::Lanczos3 | Self::LanczosSharp => 3.,
            _ => 2.,
        }
    }
    fn weight(self, x: f64) -> f64 {
        let a = x.abs();
        match self {
            Self::Box => 1.,
            Self::Linear => (1. - a).max(0.),
            Self::Hermite if a < 1. => (2. * a - 3.) * a * a + 1.,
            Self::Catrom if a < 1. => 1.5 * a * a * a - 2.5 * a * a + 1.,
            Self::Catrom if a < 2. => -0.5 * a * a * a + 2.5 * a * a - 4. * a + 2.,
            Self::Cubic if a < 1. => (a * a * (3. * a - 6.) + 4.) / 6.,
            Self::Cubic if a < 2. => (2. - a).powi(3) / 6.,
            Self::Mitchell if a < 1. => {
                ((12. - 3. - 2.) * a * a * a + (-18. + 4. + 2.) * a * a + (6. - 2. / 3.)) / 6.
            }
            Self::Mitchell if a < 2. => {
                ((-1. / 3. - 2.) * a * a * a
                    + (2. + 10.) * a * a
                    + (-4. - 16.) * a
                    + (8. / 3. + 8.))
                    / 6.
            }
            Self::Lanczos2 | Self::Lanczos3 | Self::LanczosSharp => {
                let n = if self == Self::Lanczos2 { 2. } else { 3. };
                let sinc = |x: f64| {
                    if x.abs() < 1e-7 {
                        1.
                    } else {
                        let p = std::f64::consts::PI * x;
                        p.sin() / p
                    }
                };
                if a < n { sinc(x) * sinc(x / n) } else { 0. }
            }
            _ => 0.,
        }
    }
}
// Clip support to the real image and normalize there. Repeating edge pixels
// changes both the color and opacity of reductions and sharpening filters.
fn weights(
    kernel: Kernel,
    source: usize,
    target: usize,
    position: usize,
) -> impl Iterator<Item = (usize, f64)> + Clone {
    // Native ThumbnailImage defaults to LanczosSharp, whose window is narrowed
    // by this blur factor. An explicit Lanczos filter keeps its original support.
    let blur = if kernel == Kernel::LanczosSharp {
        0.9812505644269356
    } else {
        1.
    };
    let shrink = (source as f64 / target as f64).max(1.) * blur;
    let support = kernel.support() * shrink;
    let center = (position as f64 + 0.5) * source as f64 / target as f64;
    let start = (center - support + 0.5).max(0.) as usize;
    let end = ((center + support + 0.5) as usize).min(source);
    let samples = (start..end).map(move |i| (i, kernel.weight((i as f64 - center + 0.5) / shrink)));
    let total: f64 = samples.clone().map(|(_, weight)| weight).sum();
    samples.map(move |(i, weight)| (i, weight / total))
}

fn filtered_pixel(samples: impl Iterator<Item = ([f64; 4], f64)>) -> [u8; 4] {
    let mut sums = [0.; 4];
    for (pixel, weight) in samples {
        for (sum, value) in sums.iter_mut().zip(pixel) {
            *sum += value * weight;
        }
    }
    let alpha = sums[3];
    for sum in &mut sums[..3] {
        *sum = if alpha.abs() > 1e-12 {
            *sum / alpha
        } else {
            0.
        };
    }
    sums.map(|v| v.round().clamp(0., 255.) as u8)
}

impl Raster {
    pub fn resize(&mut self, geom: &str, kernel: Kernel, limit: usize) -> Result<(), &'static str> {
        let (w, h) = super::apply_magick_resize_geom(self.width as u32, self.height as u32, geom);
        let (w, h) = (w as usize, h as usize);
        if w == self.width && h == self.height {
            return Ok(());
        }
        if w.saturating_mul(h) > limit / 4 || w == 0 || h == 0 {
            return Err("image exceeds memory budget");
        }
        let kernel = if kernel == Kernel::Default {
            if self.alpha || w as u64 * h as u64 > self.width as u64 * self.height as u64 {
                Kernel::Mitchell
            } else {
                Kernel::Lanczos3
            }
        } else {
            kernel
        };
        let mut scale_x = w as f64 / self.width as f64;
        let mut scale_y = h as f64 / self.height as f64;
        if kernel == Kernel::Sample {
            // Sample at each destination pixel's center, choosing the preceding
            // source pixel on exact boundaries, as ImageMagick does.
            self.remap(w, h, |im, x, y| {
                let source_x = ((2 * x as u64 + 1) * im.width as u64 - 1) / (2 * w as u64);
                let source_y = ((2 * y as u64 + 1) * im.height as u64 - 1) / (2 * h as u64);
                im.pixels[source_y as usize * im.width + source_x as usize]
            });
        } else if kernel == Kernel::Scale {
            // Keep cell boundaries in target-sized units so fractional ratios do
            // not lose coverage at source pixel edges. Round only the final pixel.
            self.remap(w, h, |im, x, y| {
                let left = x as f64 * im.width as f64;
                let right = (x + 1) as f64 * im.width as f64;
                let top = y as f64 * im.height as f64;
                let bottom = (y + 1) as f64 * im.height as f64;
                let mut sums = [0.; 4];
                for iy in
                    (top / h as f64) as usize..((bottom / h as f64).ceil() as usize).min(im.height)
                {
                    let dy = bottom.min((iy + 1) as f64 * h as f64) - top.max(iy as f64 * h as f64);
                    for ix in (left / w as f64) as usize
                        ..((right / w as f64).ceil() as usize).min(im.width)
                    {
                        let dx =
                            right.min((ix + 1) as f64 * w as f64) - left.max(ix as f64 * w as f64);
                        let pixel = im.pixels[iy * im.width + ix];
                        let weight = dx * dy * f64::from(pixel[3]);
                        for (sum, value) in sums[..3].iter_mut().zip(pixel) {
                            *sum += weight * f64::from(value);
                        }
                        sums[3] += weight;
                    }
                }
                let alpha = sums[3];
                if alpha > 0. {
                    for sum in &mut sums[..3] {
                        *sum /= alpha;
                    }
                }
                sums[3] /= im.width as f64 * im.height as f64;
                sums.map(|value| value.round().clamp(0., 255.) as u8)
            });
        } else if kernel == Kernel::Nearest {
            // Point selects the pixel containing the destination center. Unlike
            // Sample, it takes the following pixel on exact source boundaries.
            self.remap(w, h, |im, x, y| {
                let ix = ((x as u64 * im.width as u64 + im.width as u64 / 2) / w as u64) as usize;
                let iy = ((y as u64 * im.height as u64 + im.height as u64 / 2) / h as u64) as usize;
                im.pixels[iy * im.width + ix]
            });
        } else {
            // A single premultiplied scanline retains low-alpha precision and
            // negative filter lobes without a full floating-point image. Use
            // contiguous rows when this fits the scratch budget without growing
            // the intermediate image. Keep the shorter axis for tight budgets
            // and extreme aspect-ratio changes.
            let output_bytes = w * h * 4;
            let row_fits = self.width.saturating_mul(size_of::<[f64; 4]>())
                <= (limit - output_bytes).min(limit / 8);
            let rows_are_smaller = self.width as u64 * h as u64 <= self.height as u64 * w as u64;
            let horizontal_first = self.width > self.height && !(row_fits && rows_are_smaller);
            let (first_source, first_target, line_source, line_target) = if horizontal_first {
                (self.width, w, self.height, h)
            } else {
                (self.height, h, self.width, w)
            };
            let scratch_bytes = line_source.saturating_mul(size_of::<[f64; 4]>());
            if scratch_bytes > limit - output_bytes {
                return Err("image exceeds memory budget");
            }
            // Cache the repeated second-pass weights only when they fit. Very
            // thin images can have millions of output coordinates; they must
            // not allocate an unbounded table of filter coefficients.
            let taps = (2. * kernel.support() * (line_source as f64 / line_target as f64).max(1.)
                + 2.)
                .ceil()
                .min(line_source as f64) as usize;
            let table_bytes = line_target.saturating_mul(
                size_of::<(usize, Vec<f64>)>().saturating_add(taps.saturating_mul(8)),
            );
            let cache_budget = (limit - output_bytes - scratch_bytes).min(limit / 8);
            let table = (table_bytes <= cache_budget).then(|| {
                (0..line_target)
                    .map(|position| {
                        let mut samples = weights(kernel, line_source, line_target, position);
                        let (start, first) = samples.next().unwrap();
                        let mut values = Vec::with_capacity(taps);
                        values.push(first);
                        values.extend(samples.map(|(_, weight)| weight));
                        (start, values)
                    })
                    .collect::<Vec<_>>()
            });
            let mut line = vec![[0.; 4]; line_source];
            let mut output = vec![[0; 4]; w * h];
            for position in 0..first_target {
                line.fill([0.; 4]);
                for (source, weight) in weights(kernel, first_source, first_target, position) {
                    for (i, sums) in line.iter_mut().enumerate() {
                        let index = if horizontal_first {
                            i * self.width + source
                        } else {
                            source * self.width + i
                        };
                        let pixel = self.pixels[index];
                        let alpha = f64::from(pixel[3]) * weight;
                        for (sum, value) in sums[..3].iter_mut().zip(pixel) {
                            *sum += f64::from(value) * alpha;
                        }
                        sums[3] += alpha;
                    }
                }
                for destination in 0..line_target {
                    let pixel = if let Some(table) = &table {
                        let (start, values) = &table[destination];
                        filtered_pixel(
                            values
                                .iter()
                                .enumerate()
                                .map(|(i, &weight)| (line[start + i], weight)),
                        )
                    } else {
                        filtered_pixel(
                            weights(kernel, line_source, line_target, destination)
                                .map(|(i, weight)| (line[i], weight)),
                        )
                    };
                    let index = if horizontal_first {
                        destination * w + position
                    } else {
                        position * w + destination
                    };
                    output[index] = pixel;
                }
            }
            self.width = w;
            self.height = h;
            self.pixels = output;
        }
        self.page.width = (scale_x * f64::from(self.page.width) + 0.5).floor() as u32;
        self.page.height = (scale_y * f64::from(self.page.height) + 0.5).floor() as u32;
        // ImageMagick's CloneImage uses the smaller scale for offsets when the
        // axes differ by less than two, with half-pixel ties rounded downward.
        if (scale_x - scale_y).abs() < 2. {
            scale_x = scale_x.min(scale_y);
            scale_y = scale_x;
        }
        self.page.x = (scale_x * self.page.x as f64 - 0.5).ceil() as i64;
        self.page.y = (scale_y * self.page.y as f64 - 0.5).ceil() as i64;
        Ok(())
    }
}
