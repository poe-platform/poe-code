use super::png_pixels::Raster;

#[derive(Clone)]
pub(super) struct Quantum {
    pub pixels: Vec<[f32; 4]>,
    pub(super) palette: Option<(Vec<[f32; 4]>, Vec<u8>)>,
}

impl Raster {
    pub(super) fn sample(&self, index: usize) -> [f32; 4] {
        self.quantum.as_ref().map_or_else(
            || self.pixels[index].map(|v| f32::from(v) * 257.),
            |q| q.pixels[index],
        )
    }

    pub(super) fn pixel_bytes(&self) -> usize {
        self.pixels
            .len()
            .saturating_mul(if self.quantum.is_some() { 21 } else { 4 })
            .saturating_add(if self.quantum.is_some() {
                size_of::<Quantum>()
            } else {
                0
            })
            .saturating_add(
                self.quantum
                    .as_ref()
                    .and_then(|q| q.palette.as_ref())
                    .map_or(0, |p| p.0.len() * 16),
            )
            .saturating_add(self.properties.iter().fold(0usize, |size, (key, value)| {
                size.saturating_add(key.len()).saturating_add(value.len())
            }))
    }

    pub(super) fn sync_quantum(&mut self) {
        if let Some(q) = &self.quantum {
            for (pixel, samples) in self.pixels.iter_mut().zip(&q.pixels) {
                *pixel = samples.map(|v| (v / 257.).round().clamp(0., 255.) as u8);
            }
        }
    }
}

pub(super) struct Geometry {
    width: Option<f64>,
    height: Option<f64>,
    bins: usize,
    clip: f64,
    percent: bool,
    exact: bool,
}

impl Geometry {
    pub fn parse(raw: &str) -> Result<Self, &'static str> {
        let text: String = raw
            .trim()
            .chars()
            .filter(|c| !matches!(c, '%' | '!' | '>'))
            .collect();
        let mut parts = Vec::new();
        let mut start = 0;
        let mut previous = ' ';
        for (i, c) in text.char_indices() {
            if !"0123456789.xX+-eE".contains(c) {
                return Err("Invalid CLAHE geometry");
            }
            if matches!(c, '+' | '-') && !matches!(previous, 'e' | 'E') {
                parts.push(&text[start..i]);
                start = i;
            }
            previous = c;
        }
        parts.push(&text[start..]);
        let dimensions: Vec<_> = parts[0].split(['x', 'X']).collect();
        let number = |s: &str| {
            s.parse::<f64>()
                .ok()
                .filter(|v| v.is_finite() && *v >= 0.)
                .ok_or("Invalid CLAHE geometry")
        };
        if text.is_empty() || parts.len() > 3 || dimensions.len() > 2 {
            return Err("Invalid CLAHE geometry");
        }
        let width = if dimensions[0].is_empty() {
            None
        } else {
            Some(number(dimensions[0])?)
        };
        let height = dimensions
            .get(1)
            .filter(|s| !s.is_empty())
            .map(|s| number(s))
            .transpose()?;
        let bins = parts.get(1).map(|s| number(s)).transpose()?.unwrap_or(128.);
        let clip = match parts.get(2).copied() {
            None | Some("+" | "-") => 0.,
            Some(s) => s
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite())
                .ok_or("Invalid CLAHE geometry")?,
        };
        if dimensions.len() == 1 && width.is_some() && parts.len() > 1 {
            return Ok(Self {
                width: None,
                height: None,
                bins: 128,
                clip: 0.,
                percent: false,
                exact: false,
            });
        }
        Ok(Self {
            width,
            height,
            bins: if bins == 0. {
                128
            } else {
                bins.min(256.) as usize
            },
            clip,
            percent: raw.contains('%'),
            exact: raw.contains('!'),
        })
    }
}

fn lab(pixel: [f32; 4]) -> [f32; 4] {
    let [r, g, b, _] = pixel.map(|v| {
        let v = f64::from(v) / 65535.;
        if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    });
    let f = |v: f64| {
        if v > 216. / 24389. {
            v.cbrt()
        } else {
            (24389. / 27. * v + 16.) / 116.
        }
    };
    let x = f((0.412395588967414 * r + 0.357583430763715 * g + 0.180492647381701 * b) / 0.95047);
    let y = f(0.212586230785596 * r + 0.715170303703411 * g + 0.0722004986433362 * b);
    let z = f((0.0192972154917469 * r + 0.119183864580849 * g + 0.95049712513158 * b) / 1.08883);
    [
        (((116. * y - 16.) / 100.) * 65535.) as f32,
        ((500. * (x - y) / 255. + 0.5) * 65535.) as f32,
        ((200. * (y - z) / 255. + 0.5) * 65535.) as f32,
        pixel[3],
    ]
}

fn rgb(pixel: [f32; 4]) -> [f32; 4] {
    let [l, a, b, _] = pixel.map(|v| f64::from(v) / 65535.);
    let fy = (l * 100. + 16.) / 116.;
    let fx = (a - 0.5) * 255. / 500. + fy;
    let fz = fy - (b - 0.5) * 255. / 200.;
    let inverse = |v: f64| {
        if v > 6. / 29. {
            v.powi(3)
        } else {
            (v - 16. / 116.) * 108. / 841.
        }
    };
    let (x, y, z) = (0.95047 * inverse(fx), inverse(fy), 1.08883 * inverse(fz));
    let linear = [
        3.24096994190452 * x - 1.53738317757009 * y - 0.498610760293003 * z,
        -0.96924363628088 * x + 1.87596750150772 * y + 0.0415550574071756 * z,
        0.0556300796969937 * x - 0.203976958888977 * y + 1.05697151424288 * z,
    ];
    let minimum = linear.into_iter().fold(0., f64::min);
    let encoded = linear.map(|v| {
        let v = v - minimum;
        ((if v <= 0.0031308 {
            v * 12.92
        } else {
            1.055 * v.powf(1. / 2.4) - 0.055
        }) * 65535.) as f32
    });
    [encoded[0], encoded[1], encoded[2], pixel[3]]
}

pub(super) fn apply(image: &mut Raster, g: &Geometry, limit: usize) -> Result<(), &'static str> {
    let (w, h) = (image.width, image.height);
    let (mut tw, mut th) = (g.width.unwrap_or(w as f64), g.height.unwrap_or(h as f64));
    if g.percent {
        tw = (w as f64 * g.width.unwrap_or(100.) / 100.).round();
        th = (h as f64 * g.height.or(g.width).unwrap_or(100.) / 100.).round();
    } else if !g.exact {
        let scale = if g.width.is_none() {
            th / h as f64
        } else if g.height.is_none() {
            tw / w as f64
        } else {
            (tw / w as f64).min(th / h as f64)
        };
        tw = (w as f64 * scale).round();
        th = (h as f64 * scale).round();
    }
    let tw = if tw == 0. { w / 8 } else { tw as usize }.max(2);
    let th = if th == 0. { h / 8 } else { th as usize }.max(2);
    let columns = w.div_ceil(tw);
    let rows = h.div_ceil(th);
    let area = tw
        .checked_mul(th)
        .ok_or("CLAHE geometry exceeds memory budget")?;
    let tiles = columns.saturating_mul(rows);
    let histogram_size = tiles.saturating_mul(g.bins);
    let memory = image
        .pixel_bytes()
        .saturating_add(w.saturating_mul(h).saturating_mul(24))
        .saturating_add(histogram_size.saturating_mul(4));
    if g.bins == 0
        || tiles.saturating_mul(area) > 64 * 1024 * 1024
        || histogram_size > 16 * 1024 * 1024
        || memory > limit
    {
        return Err("CLAHE geometry exceeds memory budget");
    }
    let ox = (columns * tw - w) / 2;
    let oy = (rows * th - h) / 2;
    let delta = 65535 / g.bins + 1;
    let ceiling = (g.clip * area as f64 / g.bins as f64)
        .floor()
        .max(1.)
        .min(area as f64) as usize;
    let mut samples: Vec<_> = (0..w * h).map(|i| lab(image.sample(i))).collect();
    let lightness: Vec<_> = samples
        .iter()
        .map(|p| p[0].round().clamp(0., 65535.) as usize)
        .collect();
    let mut histograms = vec![0u32; histogram_size];
    if g.clip != 1. {
        for ty in 0..rows {
            for tx in 0..columns {
                let hist =
                    &mut histograms[(ty * columns + tx) * g.bins..(ty * columns + tx + 1) * g.bins];
                for y in 0..th {
                    for x in 0..tw {
                        let px = (tx * tw + x).saturating_sub(ox).min(w - 1);
                        let py = (ty * th + y).saturating_sub(oy).min(h - 1);
                        hist[lightness[py * w + px] / delta] += 1;
                    }
                }
                let mut excess: i64 = hist
                    .iter()
                    .map(|&n| (n as usize).saturating_sub(ceiling) as i64)
                    .sum();
                let step = excess / g.bins as i64;
                let threshold = ceiling as i64 - step;
                for n in hist.iter_mut() {
                    if *n as usize > ceiling {
                        *n = ceiling as u32;
                    } else if i64::from(*n) > threshold {
                        excess -= i64::from(*n) - threshold;
                        *n = ceiling as u32;
                    } else {
                        excess -= step;
                        *n += step as u32;
                    }
                }
                loop {
                    let previous = excess;
                    let stride = if excess > 0 {
                        (g.bins as i64 / excess).max(1) as usize
                    } else {
                        1
                    };
                    for n in hist.iter_mut().step_by(stride) {
                        if excess > 0 && (*n as usize) < ceiling {
                            *n += 1;
                            excess -= 1;
                        }
                    }
                    if excess <= 0 || excess >= previous {
                        break;
                    }
                }
                let mut sum = 0.;
                for n in hist {
                    sum += f64::from(*n);
                    *n = (65535. / area as f64 * sum).floor().min(65535.) as u32;
                }
            }
        }
    }
    for (i, sample) in samples.iter_mut().enumerate() {
        let mut value = lightness[i];
        if g.clip != 1. {
            let px = (i % w + ox) as i64;
            let py = (i / w + oy) as i64;
            let gx = (px - (tw / 2) as i64).div_euclid(tw as i64);
            let gy = (py - (th / 2) as i64).div_euclid(th as i64);
            let left = gx.max(0) as usize;
            let right = ((gx + 1) as usize).min(columns - 1);
            let top = gy.max(0) as usize;
            let bottom = ((gy + 1) as usize).min(rows - 1);
            let dx = (px - (tw / 2) as i64 - gx * tw as i64) as f64;
            let dy = (py - (th / 2) as i64 - gy * th as i64) as f64;
            let bin = value / delta;
            let at = |x, y| f64::from(histograms[(y * columns + x) * g.bins + bin]);
            value = (((th as f64 - dy) * ((tw as f64 - dx) * at(left, top) + dx * at(right, top))
                + dy * ((tw as f64 - dx) * at(left, bottom) + dx * at(right, bottom)))
                / area as f64)
                .floor() as usize;
        }
        sample[0] = value as f32;
        *sample = rgb(*sample);
    }
    image.quantum = Some(Box::new(Quantum {
        pixels: samples,
        palette: None,
    }));
    image.gray = false;
    image.sync_quantum();
    Ok(())
}

pub(super) fn cycle(image: &mut Raster, amount: i64, limit: usize) -> Result<(), &'static str> {
    let memory = image
        .pixel_bytes()
        .saturating_add(image.pixels.len().saturating_mul(17))
        .saturating_add(image.pixels.len().min(256).saturating_mul(128));
    if memory > limit {
        return Err("image exceeds memory budget");
    }
    let mut q = image.quantum.take().unwrap_or_else(|| {
        Box::new(Quantum {
            pixels: image
                .pixels
                .iter()
                .map(|p| p.map(|v| f32::from(v) * 257.))
                .collect(),
            palette: None,
        })
    });
    if q.palette.is_none() {
        let mut colors = std::collections::BTreeMap::new();
        let mut palette = Vec::new();
        let mut indices = Vec::with_capacity(q.pixels.len());
        for &pixel in &q.pixels {
            let key = pixel.map(f32::to_bits);
            let index = if let Some(&index) = colors.get(&key) {
                index
            } else {
                if palette.len() == 256 {
                    return Err("cycle requires at most 256 colors");
                }
                let index = palette.len() as u8;
                colors.insert(key, index);
                // Direct-color quantization clips alpha-associated sums before
                // dividing by alpha; the retained palette can still exceed white.
                let color = std::array::from_fn(|c| {
                    let value = f64::from(pixel[c]);
                    if c < 3 && pixel[3] > 0. {
                        (value * f64::from(pixel[3])).clamp(0., 65535. * 65535.)
                            / f64::from(pixel[3])
                    } else {
                        value.clamp(0., 65535.)
                    }
                })
                .map(|v| v as f32);
                palette.push((index, color));
                index
            };
            indices.push(index);
        }
        palette.sort_by_key(|(_, p)| {
            let bytes: [u32; 4] = std::array::from_fn(|c| {
                let v = f64::from(p[c]) / 257.;
                (if c < 3 {
                    v * f64::from(p[3]) / 65535.
                } else {
                    v
                })
                .round() as u32
            });
            let mut order = 0u32;
            for bit in (0..8).rev() {
                for c in (0..4).rev() {
                    order = (order << 1) | ((bytes[c] >> bit) & 1);
                }
            }
            order
        });
        let mut remap = [0u8; 256];
        for (i, (original, _)) in palette.iter().enumerate() {
            remap[*original as usize] = i as u8;
        }
        for index in &mut indices {
            *index = remap[*index as usize];
        }
        let palette = palette
            .into_iter()
            .map(|(_, mut p)| {
                p[3] = 65535.;
                p
            })
            .collect();
        q.palette = Some((palette, indices));
    }
    let (palette, indices) = q.palette.as_mut().unwrap();
    let shift = amount.rem_euclid(palette.len() as i64) as usize;
    for (p, index) in q.pixels.iter_mut().zip(indices) {
        *index = ((*index as usize + shift) % palette.len()) as u8;
        *p = palette[*index as usize];
    }
    image.quantum = Some(q);
    image.alpha = false;
    image.sync_quantum();
    Ok(())
}

pub(super) fn output(
    image: &Raster,
    format: &str,
    depth: u8,
    msb: bool,
    template: Option<&str>,
    (scene, count): (usize, usize),
    limit: usize,
) -> Result<Vec<u8>, &'static str> {
    if format == "info" {
        let text = match template {
            None => format!("{}x{} sRGB {depth}-bit\n", image.width, image.height),
            Some(template) => {
                let mut text = String::new();
                let mut rest = template;
                while !rest.is_empty() {
                    let expansion = match rest.as_bytes() {
                        [b'%', b'w', ..] => Some(image.width.to_string()),
                        [b'%', b'h', ..] => Some(image.height.to_string()),
                        [b'%', b'n', ..] => Some(count.to_string()),
                        [b'%', b's', ..] => Some(scene.to_string()),
                        [b'%' | b'\\', b'%', ..] => Some("%".into()),
                        [b'\\', b'n', ..] => Some("\n".into()),
                        [b'\\', b'r', ..] => Some("\r".into()),
                        [b'\\', b't', ..] => Some("\t".into()),
                        [b'\\', c @ (b'\\' | b'N' | b'R' | b'T'), ..] => {
                            Some(char::from(*c).to_string())
                        }
                        _ => None,
                    };
                    if let Some(value) = expansion {
                        text.push_str(&value);
                        rest = &rest[2..];
                    } else if let Some(next) = rest.strip_prefix("%r") {
                        text.push_str(
                            if image.quantum.as_ref().is_some_and(|q| q.palette.is_some()) {
                                "PseudoClass sRGB"
                            } else {
                                "DirectClass sRGB"
                            },
                        );
                        if image.alpha {
                            text.push_str(" Alpha");
                        }
                        rest = next;
                    } else if let Some(next) = rest.strip_prefix("%[fx:") {
                        let (channel, next) = next
                            .split_once(']')
                            .ok_or("unsupported image format expression")?;
                        let index = match channel {
                            "r" => 0,
                            "g" => 1,
                            "b" => 2,
                            "a" => 3,
                            _ => return Err("unsupported image format expression"),
                        };
                        let value = f64::from(image.sample(0)[index]) / 65535.;
                        let decimals = if value == 0. {
                            0
                        } else {
                            (5. - value.abs().log10().floor()).clamp(0., 20.) as usize
                        };
                        let value = format!("{value:.decimals$}");
                        text.push_str(if value.contains('.') {
                            value.trim_end_matches('0').trim_end_matches('.')
                        } else {
                            &value
                        });
                        rest = next;
                    } else if let Some(next) = rest.strip_prefix("%[") {
                        let (key, next) = next.split_once(']').ok_or("unsupported image format expression")?;
                        if let Some(value) = image.properties.get(&key.to_ascii_lowercase()) {
                            if value.len() > limit.saturating_sub(text.len()) {
                                return Err("image exceeds memory budget");
                            }
                            text.push_str(value);
                        }
                        rest = next;
                    } else {
                        let c = rest.chars().next().unwrap();
                        if c == '%' {
                            return Err("unsupported image format expression");
                        }
                        text.push(c);
                        rest = &rest[c.len_utf8()..];
                    }
                    if text.len() > limit {
                        return Err("image exceeds memory budget");
                    }
                }
                text
            }
        };
        if text.len() > limit {
            return Err("image exceeds memory budget");
        }
        return Ok(text.into_bytes());
    }
    let channels = if format == "rgba" { 4 } else { 3 };
    let size = image
        .pixels
        .len()
        .saturating_mul(channels)
        .saturating_mul(usize::from(depth / 8));
    if size > limit {
        return Err("image exceeds memory budget");
    }
    let mut bytes = Vec::with_capacity(size);
    for i in 0..image.pixels.len() {
        let pixel = image.sample(i);
        for &sample in &pixel[..channels] {
            if depth == 8 {
                bytes.push((sample / 257.).round().clamp(0., 255.) as u8);
            } else {
                let value = sample.round().clamp(0., 65535.) as u16;
                bytes.extend(if msb {
                    value.to_be_bytes()
                } else {
                    value.to_le_bytes()
                });
            }
        }
    }
    Ok(bytes)
}
