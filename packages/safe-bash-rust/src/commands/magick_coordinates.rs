use super::png_pixels::Raster;

#[derive(Clone, Copy)]
pub(super) struct Geometry {
    width: Option<f64>,
    height: Option<f64>,
    x: f64,
    y: f64,
    percent: bool,
    subdivide: bool,
}

// ImageMagick offsets are one or two signed decimal numbers after the dimensions.
pub(super) fn split_offsets(spec: &str) -> (&str, &str) {
    let units = spec.trim().trim_end_matches(['%', '@', '!', '<', '>', '^']);
    if let Some(at) = units.find(['+', '-']) {
        let offset = &units[at..];
        let mut parts = offset[1..].split(['+', '-']);
        let decimal = |s: &str| {
            let digits = |s: &str| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit());
            s.split_once('.')
                .map_or_else(|| digits(s), |(a, b)| digits(a) && digits(b))
        };
        if parts.next().is_some_and(decimal)
            && parts.next().is_none_or(decimal)
            && parts.next().is_none()
        {
            return (&units[..at], offset);
        }
    }
    (units, "")
}

impl Geometry {
    pub fn canvas_size(spec: &str) -> (u32, u32) {
        let g = Self::parse(spec);
        if spec.contains('@') && !g.subdivide {
            return (1, 1);
        }
        let w = g.width.unwrap_or(1.).round().max(1.);
        (w as u32, g.height.unwrap_or(w).round().max(1.) as u32)
    }
    pub fn brightness_contrast(self) -> (f64, f64) {
        (1. + self.height.unwrap_or(0.) / 100., self.width.unwrap_or(0.) / 100. * 255.)
    }

    pub fn sigma(self) -> f64 {
        self.height.or(self.width).unwrap_or(1.).max(0.3)
    }

    pub fn parse(spec: &str) -> Self {
        let raw = spec.trim();
        let (dims, offset) = split_offsets(raw);
        let mut starts = offset.match_indices(['+', '-']).map(|(i, _)| i).peekable();
        let mut offset_number = || {
            starts
                .next()
                .and_then(|i| {
                    offset[i..starts.peek().copied().unwrap_or(offset.len())]
                        .parse::<f64>()
                        .ok()
                })
                .unwrap_or(0.)
        };
        let dims = dims.trim_end_matches(['%', '@', '!', '<', '>', '^']);
        let (w, h) = dims.split_once(['x', 'X']).unwrap_or((dims, ""));
        let dimension = |s: &str| {
            s.trim_end_matches('%')
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite())
        };
        Self {
            width: dimension(w),
            height: dimension(h),
            x: offset_number(),
            y: offset_number(),
            percent: raw.contains('%'),
            subdivide: raw.contains('@') && dims.contains(['x', 'X']),
        }
    }
}

#[derive(Clone, Copy)]
pub(super) struct Gravity(i8, i8);
impl Gravity {
    pub fn offset(self, x: usize, y: usize) -> (usize, usize) {
        (
            Self::axis(x as f64, 0., self.0) as usize,
            Self::axis(y as f64, 0., self.1) as usize,
        )
    }
    pub fn parse(value: &str) -> Self {
        match value
            .to_ascii_lowercase()
            .replace(['-', '_', ' '], "")
            .as_str()
        {
            "northwest" => Self(-1, -1),
            "north" => Self(0, -1),
            "northeast" => Self(1, -1),
            "west" => Self(-1, 0),
            "east" => Self(1, 0),
            "southwest" => Self(-1, 1),
            "south" => Self(0, 1),
            "southeast" => Self(1, 1),
            _ => Self(0, 0),
        }
    }
    fn axis(space: f64, off: f64, gravity: i8) -> f64 {
        match gravity {
            -1 => off,
            1 => space - off,
            _ => space / 2. + off,
        }
    }
}

fn bounded(w: usize, h: usize, limit: usize) -> Result<(), &'static str> {
    if w.saturating_mul(h) > limit / 4 {
        Err("image exceeds memory budget")
    } else {
        Ok(())
    }
}

impl Raster {
    pub fn raise(&mut self, g: Geometry, raised: bool) {
        let border = g.width.unwrap_or(4.).round().max(1.) as usize;
        for (i, pixel) in self.pixels.iter_mut().enumerate() {
            let (x, y) = (i % self.width, i / self.width);
            let top_left = x < border || y < border;
            let bottom_right =
                x >= self.width.saturating_sub(border) || y >= self.height.saturating_sub(border);
            if top_left || bottom_right {
                let lighten = if raised { top_left } else { bottom_right };
                for c in &mut pixel[..3] {
                    *c = if lighten {
                        c.saturating_add(40)
                    } else {
                        c.saturating_sub(40)
                    };
                }
            }
        }
    }

    pub fn shadow(&mut self, g: Geometry, bg: [u8; 4], limit: usize) -> Result<(), &'static str> {
        let opacity = g.width.unwrap_or(80.).clamp(0., 100.) / 100.;
        let sigma = g.height.unwrap_or(3.).max(0.5);
        let pad = ((2. * sigma).ceil() + g.x.abs().max(g.y.abs())).max(2.);
        let (w, h) = (self.width as f64 + 2. * pad, self.height as f64 + 2. * pad);
        if (w * h * 4.).fract() != 0. || w * h * 4. > limit as f64 {
            return Err("EFBIG: file too large");
        }
        if w.fract() != 0. || h.fract() != 0. {
            return Err("Invalid stored image dimensions");
        }
        let (width, height) = (w as usize, h as usize);
        let left = pad + (g.x + 0.5).floor();
        let top = pad + (g.y + 0.5).floor();
        let mut pixels = vec![[0; 4]; width * height];
        // A half-pixel offset starts two bytes into a packed RGBA pixel.
        // Samples beyond the final row are transparent, regardless of adjacent allocations.
        let source = self.pixels.as_flattened();
        let output = pixels.as_flattened_mut();
        for row in 0..self.height {
            let y = top.ceil() as usize + row;
            let first = (((y as f64 - top) * self.width as f64) * 4.) as usize;
            let start = y * width * 4 + (left * 4.) as usize;
            for (x, pixel) in output[start..start + self.width * 4]
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .enumerate()
            {
                let alpha = source.get(first + x * 4 + 3).copied().unwrap_or(0);
                pixel[..3].copy_from_slice(&bg[..3]);
                pixel[3] = (f64::from(alpha) * opacity).round() as u8;
            }
        }
        self.width = width;
        self.height = height;
        self.pixels = pixels;
        self.alpha = true;
        self.integer_blur(sigma, true);
        Ok(())
    }

    pub fn roll(&mut self, g: Geometry) {
        if self.width == 0 || self.height == 0 {
            return;
        }
        let shift = |off, dim: Option<f64>, n| {
            let v = if off == 0. { dim.unwrap_or(0.) } else { off };
            (v + 0.5).floor().rem_euclid(n as f64) as usize
        };
        let dx = shift(g.x, g.width, self.width);
        let dy = shift(g.y, g.height, self.height);
        self.pixels.rotate_right(dy * self.width);
        if dx != 0 {
            for row in self.pixels.chunks_exact_mut(self.width) {
                row.rotate_right(dx);
            }
        }
    }

    pub fn splice(
        &mut self,
        g: Geometry,
        gravity: Gravity,
        bg: [u8; 4],
        limit: usize,
    ) -> Result<(), &'static str> {
        let axis = |n: usize, dim: Option<f64>, off: f64, gravity: i8| {
            let gap = dim.unwrap_or(0.).round().max(0.) as usize;
            let base = if gravity == 0 {
                (n / 2) as f64
            } else if gravity == 1 {
                n as f64
            } else {
                0.
            };
            let at = (base + if gravity == 1 { -off } else { off } + 0.5)
                .floor()
                .clamp(0., n as f64) as usize;
            (at, gap)
        };
        let (left, sw) = axis(self.width, g.width, g.x, gravity.0);
        let (top, sh) = axis(self.height, g.height, g.y, gravity.1);
        let w = self.width.saturating_add(sw);
        let h = self.height.saturating_add(sh);
        bounded(w, h, limit)?;
        if w == 0 || h == 0 {
            return Err("Invalid generated resource dimensions");
        }
        self.remap(w, h, |im, x, y| {
            if (left..left + sw).contains(&x) || (top..top + sh).contains(&y) {
                return bg;
            }
            let sx = if x < left { x } else { x - sw };
            let sy = if y < top { y } else { y - sh };
            im.pixels[sy * im.width + sx]
        });
        self.alpha = true;
        Ok(())
    }

    pub fn chop(&mut self, g: Geometry, gravity: Gravity) {
        let cut = |n: usize, dim: Option<f64>, off: f64, gravity| {
            let size = dim.unwrap_or(0.).round().max(0.);
            let at = Gravity::axis(n as f64 - size, off, gravity).trunc();
            if at + size < 0. || at > n as f64 {
                return None;
            }
            let start = at.max(0.) as usize;
            let end = (at + size).clamp(0., n as f64) as usize;
            (end - start < n).then_some((start, end - start))
        };
        if let (Some((left, sw)), Some((top, sh))) = (
            cut(self.width, g.width, g.x, gravity.0),
            cut(self.height, g.height, g.y, gravity.1),
        ) {
            let scale_x = (self.width - sw) as f64 / self.width as f64;
            let scale_y = (self.height - sh) as f64 / self.height as f64;
            self.page.width = (scale_x * f64::from(self.page.width) + 0.5).floor() as u32;
            self.page.height = (scale_y * f64::from(self.page.height) + 0.5).floor() as u32;
            // ChopImage clones the smaller raster: offsets use the smaller scale,
            // with half-pixel ties rounded downward, as in CloneImage.
            let scale = scale_x.min(scale_y);
            self.page.x = (scale * self.page.x as f64 - 0.5).ceil() as i64;
            self.page.y = (scale * self.page.y as f64 - 0.5).ceil() as i64;
            self.remap(self.width - sw, self.height - sh, |im, x, y| {
                im.pixels
                    [(y + usize::from(y >= top) * sh) * im.width + x + usize::from(x >= left) * sw]
            });
        }
    }

    pub fn shave(&mut self, g: Geometry) {
        let left = (g.width.unwrap_or(0.).round() as usize).min((self.width - 1) / 2);
        let top = (g.height.or(g.width).unwrap_or(0.).round() as usize).min((self.height - 1) / 2);
        if self.page.width != 0 {
            self.page.width = self.page.width.wrapping_sub((2 * left) as u32);
        }
        if self.page.height != 0 {
            self.page.height = self.page.height.wrapping_sub((2 * top) as u32);
        }
        self.remap(self.width - 2 * left, self.height - 2 * top, |im, x, y| {
            im.pixels[(y + top) * im.width + x + left]
        });
    }

    pub fn crop(&mut self, g: Geometry, gravity: Gravity) {
        let (w, h) = (self.width as f64, self.height as f64);
        let (left, top, right, bottom) = if g.subdivide {
            let cols = g.width.unwrap_or(1.).round().max(1.);
            let rows = g.height.unwrap_or(1.).round().max(1.);
            (
                ((cols - 1.) * w / cols).round().min(w - 1.),
                ((rows - 1.) * h / rows).round().min(h - 1.),
                w,
                h,
            )
        } else {
            let (cw, ch) = if g.percent {
                (
                    w * g.width.or(g.height).unwrap_or(100.) / 100.,
                    h * g.height.or(g.width).unwrap_or(100.) / 100.,
                )
            } else {
                (g.width.unwrap_or(w), g.height.unwrap_or(h))
            };
            let (cw, ch) = (cw.round().max(1.), ch.round().max(1.));
            let x = Gravity::axis(w - cw, g.x, gravity.0).trunc() - self.page.x as f64;
            let y = Gravity::axis(h - ch, g.y, gravity.1).trunc() - self.page.y as f64;
            if x == w || y == h {
                return;
            }
            (x.max(0.), y.max(0.), (x + cw).min(w), (y + ch).min(h))
        };
        let (left, top, w, h) = if right <= left || bottom <= top {
            (0, 0, 1, 1)
        } else {
            (
                left as usize,
                top as usize,
                (right - left) as usize,
                (bottom - top) as usize,
            )
        };
        self.crop_region(left, top, w, h);
    }

    pub(super) fn crop_region(&mut self, left: usize, top: usize, w: usize, h: usize) {
        if self.page.width == 0 { self.page.width = self.width as u32; }
        if self.page.height == 0 { self.page.height = self.height as u32; }
        self.page.x += left as i64;
        self.page.y += top as i64;
        // Each retained row starts at or after its destination. Moving rows
        // forwards therefore cannot overwrite pixels needed by a later row.
        for y in 0..h {
            let start = (y + top) * self.width + left;
            self.pixels.copy_within(start..start + w, y * w);
        }
        self.pixels.truncate(w * h);
        self.pixels.shrink_to_fit();
        self.width = w;
        self.height = h;
    }
    pub fn border(
        &mut self,
        g: Geometry,
        bg: [u8; 4],
        compose: &str,
        limit: usize,
    ) -> Result<(), &'static str> {
        let x = g.width.unwrap_or(0.).round().max(0.) as usize;
        let y = g.height.unwrap_or(x as f64).round().max(0.) as usize;
        let w = self.width.saturating_add(x.saturating_mul(2));
        let h = self.height.saturating_add(y.saturating_mul(2));
        bounded(w, h, limit)?;
        if self.page.width != 0 {
            self.page.width = self.page.width.saturating_add((2 * x) as u32);
        }
        if self.page.height != 0 {
            self.page.height = self.page.height.saturating_add((2 * y) as u32);
        }
        let compose = if compose == "srcover" { "over" } else { compose };
        self.remap(w, h, |im, i, j| {
            if i >= x && i < w - x && j >= y && j < h - y {
                super::magick_composite::blend(
                    im.pixels[(j - y) * im.width + i - x],
                    bg,
                    compose,
                    1.,
                    1.,
                )
            } else {
                bg
            }
        });
        self.gray = false;
        self.alpha = true;
        Ok(())
    }
    pub fn extent(
        &mut self,
        g: Geometry,
        gravity: Gravity,
        bg: [u8; 4],
        limit: usize,
    ) -> Result<(), &'static str> {
        let w = g.width.unwrap_or(self.width as f64).round().max(1.) as usize;
        let h = g.height.unwrap_or(self.height as f64).round().max(1.) as usize;
        bounded(w, h, limit)?;
        let axis = |space: f64, off: f64, gr: i8| {
            (Gravity::axis(space, 0., gr).trunc() + if gr == 1 { off } else { -off } + 0.5).floor()
        };
        let left = axis(w as f64 - self.width as f64, g.x, gravity.0);
        let top = axis(h as f64 - self.height as f64, g.y, gravity.1);
        // Extent clones the canvas at its new size. CloneImage scales page
        // dimensions independently, but uses the smaller scale for offsets
        // when the two ratios differ by less than two.
        let mut sx = w as f64 / self.width as f64;
        let mut sy = h as f64 / self.height as f64;
        self.page.width = (sx * f64::from(self.page.width) + 0.5).floor() as u32;
        self.page.height = (sy * f64::from(self.page.height) + 0.5).floor() as u32;
        if (sx - sy).abs() < 2. {
            sx = sx.min(sy);
            sy = sx;
        }
        self.page.x = (sx * self.page.x as f64 - 0.5).ceil() as i64;
        self.page.y = (sy * self.page.y as f64 - 0.5).ceil() as i64;
        self.remap(w, h, |im, x, y| {
            let (sx, sy) = (x as f64 - left, y as f64 - top);
            if sx < 0. || sy < 0. || sx >= im.width as f64 || sy >= im.height as f64 {
                bg
            } else {
                super::magick_composite::blend(
                    im.pixels[sy as usize * im.width + sx as usize],
                    bg,
                    "srcover",
                    1.,
                    1.,
                )
            }
        });
        self.gray = false;
        self.alpha = true;
        self.density = 72;
        Ok(())
    }
    pub fn orient(&mut self, code: u8) {
        if matches!(code, 5 | 7) {
            if self.page.width == 0 { self.page.width = self.width as u32; }
            if self.page.height == 0 { self.page.height = self.height as u32; }
            // ImageMagick scales the cloned canvas to the transposed raster,
            // then swaps its axes. Offsets use its shared scale for near ratios.
            let mut sx = self.height as f64 / self.width as f64;
            let mut sy = self.width as f64 / self.height as f64;
            let width = (sy * self.page.height as f64 + 0.5).floor() as u32;
            let height = (sx * self.page.width as f64 + 0.5).floor() as u32;
            if (sx - sy).abs() < 2. {
                sx = sx.min(sy);
                sy = sx;
            }
            let x = (sy * self.page.y as f64 - 0.5).ceil() as i64;
            let y = (sx * self.page.x as f64 - 0.5).ceil() as i64;
            self.page.width = width;
            self.page.height = height;
            self.page.x = if code == 7 { width as i64 - self.height as i64 - x } else { x };
            self.page.y = if code == 7 { height as i64 - self.width as i64 - y } else { y };
        } else if matches!(code, 3 | 6 | 8) {
            if matches!(code, 3 | 8) && self.page.width != 0 {
                self.page.x = i64::from(self.page.width) - self.width as i64 - self.page.x;
            }
            if matches!(code, 3 | 6) && self.page.height != 0 {
                self.page.y = i64::from(self.page.height) - self.height as i64 - self.page.y;
            }
            if code != 3 {
                std::mem::swap(&mut self.page.width, &mut self.page.height);
                std::mem::swap(&mut self.page.x, &mut self.page.y);
            }
        } else if code == 2 {
            let width = if self.page.width == 0 { self.width as i64 } else { self.page.width.into() };
            self.page.x = width - self.width as i64 - self.page.x;
        } else if code == 4 {
            let height = if self.page.height == 0 { self.height as i64 } else { self.page.height.into() };
            self.page.y = height - self.height as i64 - self.page.y;
        }
        (self.width, self.height) = mcp_protocol_rust::cooperate::block_on(
            terminal_png_rust::image::orient_async(
                self.width, self.height, &mut self.pixels, code, usize::MAX,
            ),
        ).expect("valid raster dimensions");
    }

    pub fn rotate(&mut self, degrees: f64, bg: [u8; 4], limit: usize) -> Result<(), &'static str> {
        if !degrees.is_finite() {
            return Err("Invalid affine output dimensions");
        }
        let deg = ((degrees % 360.) + 360.) % 360.;
        for (i, angle) in [0., 90., 180., 270.].iter().enumerate() {
            if (deg - angle).abs() < 1e-6 {
                self.orient([1, 6, 3, 8][i]);
                return Ok(());
            }
        }
        let (sin, cos) = (deg * std::f64::consts::PI / 180.).sin_cos();
        let (sw, sh) = (self.width as f64, self.height as f64);
        let bounds = |a: f64, b: f64| {
            let extrem = [0., a * sw, b * sh, a * sw + b * sh];
            let low = extrem.into_iter().fold(0., f64::min);
            let high = extrem.into_iter().fold(0., f64::max);
            ((low + 0.5).floor(), (high - low).round().max(1.) as usize)
        };
        let (left, w) = bounds(cos, -sin);
        let (top, h) = bounds(sin, cos);
        bounded(w, h, limit)?;
        let det = cos * cos + sin * sin;
        let mut outside = bg;
        for c in &mut outside[..3] {
            *c = if bg[3] == 0 {
                0
            } else {
                (255. / f32::from(bg[3]) * f32::from(*c)) as u8
            };
        }
        self.remap(w, h, |im, x, y| {
            let (ox, oy) = (x as f64 + left, y as f64 + top);
            let (sx, sy) = ((cos * ox + sin * oy) / det, (-sin * ox + cos * oy) / det);
            if sx <= -1. || sy <= -1. || sx >= sw || sy >= sh {
                return outside;
            }
            let (ix, iy) = (sx.floor() as isize, sy.floor() as isize);
            let (fx, fy) = (sx - sx.floor(), sy - sy.floor());
            let mut sum = [0.; 4];
            for (x, y, weight) in [
                (ix, iy, (1. - fx) * (1. - fy)),
                (ix + 1, iy, fx * (1. - fy)),
                (ix, iy + 1, (1. - fx) * fy),
                (ix + 1, iy + 1, fx * fy),
            ] {
                let p = if x < 0 || y < 0 || x as usize >= im.width || y as usize >= im.height {
                    bg
                } else {
                    im.pixels[y as usize * im.width + x as usize]
                };
                for c in 0..3 {
                    sum[c] += (f64::from(p[c]) * f64::from(p[3])) / 255. * weight;
                }
                sum[3] += f64::from(p[3]) * weight;
            }
            [0, 1, 2, 3].map(|c| {
                if c == 3 {
                    sum[c].round() as u8
                } else if sum[3] > 0. {
                    (sum[c] * 255. / sum[3]).round() as u8
                } else {
                    0
                }
            })
        });
        self.alpha |= bg[3] < 255;
        Ok(())
    }
}

#[cfg(test)]
mod shadow_tests {
    use super::*;

    #[test]
    fn fractional_shadow_reads_only_source_bytes() {
        let mut image = Raster {
            page: Default::default(),
            quantum: None, properties: Default::default(),
            resolution: Default::default(),
            width: 1,
            height: 1,
            pixels: vec![[1, 2, 3, 255]],
            gray: false,
            alpha: true,
            orientation: None,
            density: 72,
        };
        image
            .shadow(Geometry::parse("100x0.5+1.5+0"), [8, 9, 10, 255], 1024)
            .unwrap();
        assert_eq!((image.width, image.height), (6, 6));
        let row = &image.pixels[18..24];
        assert_eq!(row[4..], [[0, 0, 8, 9], [10, 0, 0, 0]]);
    }
}

#[cfg(test)]
mod crop_tests {
    use super::*;

    fn image(width: usize, height: usize) -> Raster {
        Raster {
            width,
            height,
            page: Default::default(),
            quantum: None, properties: Default::default(),
            resolution: Default::default(),
            pixels: (0..width * height)
                .map(|i| [i as u8, (i / width) as u8, 93, (i * 37) as u8])
                .collect(),
            gray: false,
            alpha: true,
            orientation: Some(6),
            density: 300,
        }
    }

    #[test]
    fn full_frame_crop_does_not_allocate_another_image() {
        let mut image = image(1024, 1024);
        let pointer = image.pixels.as_ptr();
        image.crop(
            Geometry::parse("1024x1024+0+0"),
            Gravity::parse("northwest"),
        );
        assert_eq!(
            image.pixels.as_ptr(),
            pointer,
            "full-frame crop duplicated the pixel buffer"
        );
    }

    #[test]
    fn cropping_preserves_every_retained_sample_and_metadata() {
        for width in 1..=8 {
            for height in 1..=6 {
                let original = image(width, height);
                for left in 0..width {
                    for top in 0..height {
                        for w in 1..=width - left {
                            for h in 1..=height - top {
                                let mut cropped = original.clone();
                                cropped.crop(
                                    Geometry::parse(&format!("{w}x{h}+{left}+{top}")),
                                    Gravity::parse("northwest"),
                                );
                                let expected: Vec<_> = original
                                    .pixels
                                    .iter()
                                    .enumerate()
                                    .filter(|(i, _)| {
                                        (left..left + w).contains(&(i % width))
                                            && (top..top + h).contains(&(i / width))
                                    })
                                    .map(|(_, pixel)| *pixel)
                                    .collect();
                                assert_eq!((cropped.width, cropped.height), (w, h));
                                assert_eq!(cropped.pixels, expected);
                                assert_eq!(
                                    (
                                        cropped.gray,
                                        cropped.alpha,
                                        cropped.orientation,
                                        cropped.density
                                    ),
                                    (false, true, Some(6), 300)
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn crop_clips_offsets_and_keeps_gravity_percent_and_subdivision_semantics() {
        for (geometry, gravity, left, top, width, height) in [
            ("3x3-1-1", "northwest", 0, 0, 2, 2),
            ("3x3+6+4", "northwest", 6, 4, 1, 1),
            ("3x3+7+0", "northwest", 0, 0, 7, 5),
            ("3x3+8+0", "northwest", 0, 0, 1, 1),
            ("0x0+3+2", "northwest", 3, 2, 1, 1),
            ("50%", "northwest", 0, 0, 4, 3),
            ("3x2", "center", 2, 1, 3, 2),
            ("3x2+1+1", "southeast", 3, 2, 3, 2),
            ("2x2@", "northwest", 4, 3, 3, 2),
        ] {
            let original = image(7, 5);
            let mut cropped = original.clone();
            cropped.crop(Geometry::parse(geometry), Gravity::parse(gravity));
            let expected: Vec<_> = original
                .pixels
                .iter()
                .enumerate()
                .filter(|(i, _)| {
                    (left..left + width).contains(&(i % 7))
                        && (top..top + height).contains(&(i / 7))
                })
                .map(|(_, pixel)| *pixel)
                .collect();
            assert_eq!(
                (cropped.width, cropped.height),
                (width, height),
                "{geometry} {gravity}"
            );
            assert_eq!(cropped.pixels, expected, "{geometry} {gravity}");
        }
    }

    #[test]
    fn small_crop_releases_the_discarded_pixel_storage() {
        let mut image = image(1024, 1024);
        image.crop(
            Geometry::parse("1x1+1023+1023"),
            Gravity::parse("northwest"),
        );
        assert_eq!(image.pixels, [[255, 255, 93, 219]]);
        assert_eq!(image.pixels.capacity(), 1);
    }
}
