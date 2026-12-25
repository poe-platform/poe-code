use super::{Bitmap, Objects, Value, over_white};

// Gray groups use equal RGB channels on the existing surface. Convert paint
// before blending, not the completed group. Omitted /CS inherits its parent.
pub(super) fn read<'a>(objects: &mut Objects<'a>, value: &Value<'a>) -> Option<(bool, bool, Option<bool>)> {
    let dict = objects.resolve(value)?;
    if objects.resolve(dict.get(b"S")?)?.word()? != b"/Transparency" {
        return None;
    }
    let mut flag = |key: &[u8]| match dict.get(key) {
        None => Some(false),
        Some(v) => match objects.resolve(v)?.word()? {
            b"true" => Some(true),
            b"false" => Some(false),
            _ => None,
        },
    };
    let isolated = flag(b"I")?;
    let knockout = flag(b"K")?;
    if knockout && !isolated {
        return None;
    }
    let gray = match dict.get(b"CS") {
        None => None,
        Some(v) => Some(match objects.resolve(v)?.word()? {
            b"/DeviceGray" => true,
            b"/DeviceRGB" => false,
            _ => return None,
        }),
    };
    Some((isolated, knockout, gray))
}

pub(super) fn gray([r, g, b]: [f64; 3]) -> [f64; 3] {
    [0.3 * r + 0.59 * g + 0.11 * b; 3]
}

pub(super) fn gray_pixel(pixel: &mut [u8; 4]) {
    let value = (0.3 * f64::from(pixel[0]) + 0.59 * f64::from(pixel[1])
        + 0.11 * f64::from(pixel[2])).round() as u8;
    pixel[..3].fill(value);
}

pub(super) fn cover(alpha: &mut Option<Vec<f64>>, index: usize, source: f64) {
    if let Some(alpha) = alpha {
        alpha[index] += source * (1. - alpha[index]);
    }
}

// An isolated knockout object's backdrop is transparent. Its shape removes
// prior contributions independently of opacity (PDF 32000-1, 11.4.6).
// Keep alpha unrounded in the existing group buffer, including transparent paint.
pub(super) fn knockout(pixel: &mut [u8; 4], alpha: &mut f64, color: [f64; 3], shape: f64, opacity: f64, alpha_is_shape: bool) {
    let source = shape * opacity;
    let shape = if alpha_is_shape { source } else { shape };
    let remain = *alpha * (1. - shape);
    *alpha = source + remain;
    for i in 0..3 {
        pixel[i] = if *alpha == 0. { 0 } else {
            ((color[i].clamp(0., 1.) * source * 255. + f64::from(pixel[i]) * remain) / *alpha).round() as u8
        };
    }
    pixel[3] = (*alpha * 255.).round() as u8;
}

pub(super) struct Group {
    pixels: Vec<[u8; 4]>,
    inks: Vec<[u8; 4]>,
    alpha: Option<Vec<f64>>,
    white: bool,
    isolated: bool,
    knockout: bool,
    gray: bool,
}
impl Bitmap {
    pub(super) fn end_soft_mask(
        &mut self,
        group: Group,
        mask: super::super::pdf_text_layout::SoftMask,
        limit: usize,
        bytes: &mut usize,
    ) -> Option<()> {
        let count = self.pixels.len();
        // Retained masks can be shared by q/Q and Form states. Charge each
        // allocation to the page budget even after a state releases it.
        *bytes = bytes.checked_add(count.checked_mul(8)?)?;
        if *bytes > limit { return None; }
        self.work = self.work.checked_sub(count.checked_mul(16)?)?;
        let mut values = Vec::new();
        values.try_reserve_exact(count).ok()?;
        let [p0, p1, _, p3] = *self.form_clips.last()?;
        let (a, b, c, d) = (p1[0] - p0[0], p1[1] - p0[1], p3[0] - p0[0], p3[1] - p0[1]);
        let det = a * d - b * c;
        let outside_alpha = 0.3 * mask.backdrop[0] + 0.59 * mask.backdrop[1] + 0.11 * mask.backdrop[2];
        for (i, p) in self.pixels.iter().enumerate() {
            let alpha = f64::from(p[3]) / 255.;
            values.push(if mask.luminosity {
                [0.3, 0.59, 0.11].iter().enumerate().map(|(i, w)|
                    w * (f64::from(p[i]) / 255. * alpha + mask.backdrop[i] * (1. - alpha))
                ).sum::<f64>().clamp(0., 1.)
            } else {
                let (x, y) = ((i % self.w) as f64 + 0.5 - p0[0], (i / self.w) as f64 + 0.5 - p0[1]);
                let (u, v) = ((d * x - c * y) / det, (a * y - b * x) / det);
                if !(0. ..1.).contains(&u) || !(0. ..1.).contains(&v) { outside_alpha } else { alpha }
            });
        }
        self.pixels = group.pixels;
        self.inks = group.inks;
        self.group_alpha = group.alpha;
        self.white_background = group.white;
        self.gray = group.gray;
        self.knockout = group.knockout;
        self.soft_mask = Some(std::rc::Rc::new(values));
        *bytes = bytes.checked_sub(count.checked_mul(if self.inks.is_empty() { 12 } else { 16 })?)?;
        Some(())
    }

    pub(super) fn begin_group(
        &mut self,
        isolated: bool,
        knockout: bool,
        gray: bool,
        limit: usize,
        bytes: &mut usize,
    ) -> Option<Group> {
        // Knockout process-ink and gray blending require their own semantics.
        if knockout && (gray || !self.inks.is_empty()) { return None; }
        let count = self.pixels.len();
        // Account for every live surface and its independent group coverage.
        *bytes = bytes.checked_add(count.checked_mul(if self.inks.is_empty() { 12 } else { 16 })?)?;
        if *bytes > limit {
            return None;
        }
        self.work = self.work.checked_sub(count.checked_mul(if gray { 5 } else { 2 })?)?;
        let mut pixels = Vec::new();
        pixels.try_reserve_exact(count).ok()?;
        pixels.resize(count, [0; 4]);
        if !isolated {
            pixels.copy_from_slice(&self.pixels);
            if self.white_background {
                for pixel in &mut pixels {
                    over_white(pixel, self.backend);
                }
            }
            if gray {
                for pixel in &mut pixels { gray_pixel(pixel); }
            }
        }
        let mut alpha = Vec::new();
        alpha.try_reserve_exact(count).ok()?;
        alpha.resize(count, 0.);
        let inks = if self.inks.is_empty() { Vec::new() }
            else if isolated { vec![[0; 4]; count] } else { self.inks.clone() };
        Some(Group {
            inks: std::mem::replace(&mut self.inks, inks),
            pixels: std::mem::replace(&mut self.pixels, pixels),
            alpha: self.group_alpha.replace(alpha),
            white: std::mem::replace(&mut self.white_background, false),
            isolated,
            knockout: std::mem::replace(&mut self.knockout, knockout),
            gray: std::mem::replace(&mut self.gray, gray),
        })
    }

    pub(super) fn end_group(
        &mut self,
        group: Group,
        opacity: f64,
        bytes: &mut usize,
    ) -> Option<()> {
        let count = self.pixels.len();
        self.knockout = group.knockout;
        let gray_group = std::mem::replace(&mut self.gray, group.gray);
        self.work = self.work.checked_sub(count.checked_mul(if gray_group || self.gray { 4 } else { 1 })?)?;
        let pixels = std::mem::replace(&mut self.pixels, group.pixels);
        self.inks = group.inks;
        let alpha = std::mem::replace(&mut self.group_alpha, group.alpha)?;
        self.white_background = group.white;
        for (i, (pixel, a)) in pixels.into_iter().zip(alpha).enumerate() {
            if a == 0. {
                continue;
            }
            let dest = &mut self.pixels[i];
            if group.white {
                over_white(dest, self.backend);
            }
            let source = if group.isolated {
                std::array::from_fn(|k| f64::from(pixel[k]) / 255.)
            } else {
                // Remove the initial backdrop before applying the group's entry
                // alpha and blend mode (PDF 32000-1, non-isolated group formula).
                let mut back = *dest;
                if gray_group { gray_pixel(&mut back); }
                std::array::from_fn(|k| {
                    ((f64::from(pixel[k]) * f64::from(pixel[3]) / 255.
                        - f64::from(back[k]) * f64::from(back[3]) / 255. * (1. - a))
                        / a
                        / 255.)
                        .clamp(0., 1.)
                })
            };
            let source = if self.gray { gray(source) } else { source };
            let opacity = opacity * self.soft_mask.as_ref().map_or(1., |m| m[i]);
            cover(&mut self.group_alpha, i, a * opacity);
            self.blend.composite(dest, source, a * opacity);
            if a * opacity != 0. && let Some(inks) = self.inks.get_mut(i) { *inks = super::rgb_inks(*dest); }
        }
        *bytes = bytes.checked_sub(count.checked_mul(if self.inks.is_empty() { 12 } else { 16 })?)?;
        Some(())
    }
}
