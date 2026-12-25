use safe_bash_checksum_engine::crc32;
#[path = "pdf_svg_output.rs"]
mod pdf_svg_output;
#[path = "pdf_postscript.rs"]
mod pdf_postscript;
use super::pdf_blend::BlendMode;
// Map PDF page coordinates (points from the bottom left) into output pixels before rasterizing.
use super::pdf_text_layout::Draw;
use super::pdf_bitmap::{Image, ImageStream};
#[path = "pdf_cairo_image.rs"]
mod pdf_cairo_image;
#[path = "pdf_cairo_path.rs"]
mod pdf_cairo_path;
#[path = "pdf_glyph.rs"]
mod pdf_glyph;
use super::{Objects, PageSource, Value};
struct Separation {
    components: usize,
    function: pdf_shading::Function,
}

impl Separation {
    fn color(&self, tint: f64, work: &mut usize) -> Option<([f64; 3], Option<[f64; 4]>)> {
        if !tint.is_finite() { return None; }
        *work = work.checked_sub(self.function.work())?;
        let mut values = [0.; 4];
        self.function.evaluate(tint.clamp(0., 1.), 0, &mut values[..self.components])?;
        let values = values.map(|v| v.clamp(0., 1.));
        Some(match self.components {
            1 => ([values[0]; 3], None),
            3 => ([values[0], values[1], values[2]], None),
            4 => (device_cmyk(values), Some(values)),
            _ => return None,
        })
    }
}

#[path = "pdf_shading.rs"]
mod pdf_shading;
#[path = "pdf_stroke.rs"]
mod pdf_stroke;
#[path = "pdf_text_stroke.rs"]
mod pdf_text_stroke;
#[path = "pdf_group.rs"]
mod pdf_group;
#[path = "pdf_tiling_pattern.rs"]
mod pdf_tiling_pattern;
type Point = [f64; 2];
#[derive(Clone, Copy, PartialEq)]
pub(in crate::commands::archive) enum RasterBackend {
    Splash,
    Cairo,
    Svg,
}

pub(in crate::commands::archive) struct RasterOptions<'a> {
    pub tiff: Option<(&'a str, bool)>,
    pub jpeg: Option<(u8, &'a str, bool, bool)>,
    pub backend: RasterBackend,
    pub format: &'a str,
    pub color: &'a str,
    pub transparent: bool,
    pub antialias: bool,
    pub text_aa: bool,
    pub overprint: bool,
    pub thin_line_mode: &'a str,
    pub hide_text: bool,
    pub dpi: [f64; 2],
    pub paper: Option<[f64; 2]>,
    pub scale: [i64; 3],
    pub scale_before_rotation: bool,
    pub crop: [f64; 4],
    pub cropbox: bool,
    pub hide_annotations: bool,
    pub limit: usize,
}

// Splash snaps a single axis-aligned filled rectangle, retaining at least one
// device pixel for a nonzero subpixel side. Keep clips and stroke paths intact.
fn subpixel_fill_rectangle(paths: &[Vec<Point>]) -> Option<Vec<Vec<Point>>> {
    let [path] = paths else { return None; };
    let points = match path.as_slice() {
        [a, b, c, d] => [*a, *b, *c, *d],
        [a, b, c, d, end] if a == end => [*a, *b, *c, *d],
        _ => return None,
    };
    for i in 0..4 {
        let (a, b, c) = (points[i], points[(i + 1) % 4], points[(i + 2) % 4]);
        if !((a[0] == b[0] && a[1] != b[1] && b[1] == c[1]) ||
             (a[1] == b[1] && a[0] != b[0] && b[0] == c[0])) { return None; }
    }
    let low = [points[0][0].min(points[2][0]), points[0][1].min(points[2][1])];
    let high = [points[0][0].max(points[2][0]), points[0][1].max(points[2][1])];
    if high[0] - low[0] >= 1. && high[1] - low[1] >= 1. { return None; }
    let start = low.map(|v| (v + 0.5).floor());
    let end = [0, 1].map(|i| (high[i] + 0.5).floor().max(start[i] + 1.));
    Some(vec![points.map(|p| [0, 1].map(|i| if p[i] == low[i] { start[i] } else { end[i] })).to_vec()])
}

fn crop(w: usize, h: usize, [x, y, cw, ch]: [f64; 4]) -> (f64, f64, usize, usize) {
    let x = x.round().min((w - 1) as f64);
    let y = y.round().min((h - 1) as f64);
    let span = |size: f64, max: f64| {
        if size > 0. { size.round().clamp(1., max) as usize } else { max as usize }
    };
    (x, y, span(cw, w as f64 - x), span(ch, h as f64 - y))
}
fn div255(n: u32) -> u32 {
    (n + (n >> 8) + 128) >> 8
}

fn mul255(a: u32, b: u32) -> u32 {
    let n = a * b + 128;
    (n + (n >> 8)) >> 8
}

// The span compositor rounds solid fills with 127; Pixman uses 128 for
// surface patterns. The mask scales premultiplied source channels.
fn cairo_over(dest: &mut [u8; 4], src: &[u8], mask: u32, alpha: u32, bias: u32, blend: BlendMode) {
    if blend != BlendMode::Normal {
        // Surface samples are premultiplied; solid and stencil samples are not.
        let source = std::array::from_fn(|i| (f64::from(src[i]) * f64::from(mask) / f64::from(alpha) / 255.).clamp(0., 1.));
        blend.composite(dest, source, f64::from(alpha) / 255.);
        return;
    }
    let scale = |a: u32, b: u32| {
        let t = a * b + bias;
        (t + (t >> 8)) >> 8
    };
    let old = u32::from(dest[3]);
    let out = alpha + scale(old, 255 - alpha);
    for k in 0..3 {
        let c = scale(src[k].into(), mask) + scale(mul255(dest[k].into(), old), 255 - alpha);
        dest[k] = ((c * 255 + out / 2) / out).min(255) as u8;
    }
    dest[3] = out as u8;
}

fn over_white(p: &mut [u8; 4], backend: RasterBackend) {
    let alpha = u32::from(p[3]);
    if alpha < 255 {
        for c in &mut p[..3] {
            *c = if backend == RasterBackend::Cairo {
                (mul255(alpha, u32::from(*c)) + 255 - alpha) as u8
            } else {
                div255(alpha * u32::from(*c) + (255 - alpha) * 255) as u8
            };
        }
        p[3] = 255;
    }
}

// Splash samples each stream at its own resolution, including a soft mask.
fn splash_sampler<const N: usize>(
    im: &Image,
    [left, top, sw, sh]: [f64; 4],
    xs: std::ops::Range<usize>,
    ys: std::ops::Range<usize>,
) -> impl FnMut(usize, usize, &mut usize) -> Option<[u8; N]> + '_ {
    let (dx, dy) = (im.width as f64 / sw, im.height as f64 / sh);
    let smooth = !im.stencil && dx <= 1. && dy <= 1. && (im.interpolate || dx > 0.25 && dy > 0.25);
    let mix = |a: u8, b: u8, t: f64| (f64::from(a) * (1. - t) + f64::from(b) * t) as u8;
    // A reduced axis averages whole source samples; an enlarged axis repeats them.
    let span = |i: usize, src: usize, dst: usize| {
        let (i, src, dst) = (i as u64, src as u64, dst as u64);
        if src > dst {
            (i * src / dst) as usize..((i + 1) * src / dst) as usize
        } else {
            let end = ((i + 1) * src).div_ceil(dst) as usize;
            end - 1..end
        }
    };
    let mut v = (ys.start as f64 - top) * dy;
    let start_u = (xs.start as f64 - left) * dx;
    let mut u = start_u;
    move |x, y, work| {
        let value = if smooth {
            let x0 = (u as usize).min(im.width - 1);
            let y0 = (v as usize).min(im.height - 1);
            let row = |j: usize, k: usize| {
                let p = &im.pixels[j * im.width..][..im.width];
                mix(p[x0][k], p[(x0 + 1).min(im.width - 1)][k], u.fract())
            };
            std::array::from_fn(|k| mix(row(y0, k), row((y0 + 1).min(im.height - 1), k), v.fract()))
        } else {
            let cols = span((x as f64 - left) as usize, im.width, sw as usize);
            let rows = span((y as f64 - top) as usize, im.height, sh as usize);
            let count = cols.len().checked_mul(rows.len())?;
            *work = work.checked_sub(count)?;
            let mut sum = [0u64; N];
            for j in rows {
                for p in &im.pixels[j * im.width..][cols.clone()] {
                    if im.stencil {
                        sum[0] += u64::from(p[3] != 0);
                        continue;
                    }
                    for (total, &channel) in sum.iter_mut().zip(p) {
                        *total += u64::from(channel);
                    }
                }
            }
            let reciprocal = (if im.stencil { 255 } else { 1 } << 23) / count as u64;
            sum.map(|n| ((n * reciprocal) >> 23) as u8)
        };
        if x + 1 == xs.end {
            u = start_u;
            v += dy;
        } else {
            u += dx;
        }
        Some(value)
    }
}

fn splash_rgba<'a>(
    im: &'a Image,
    mask: Option<&'a Image>,
    bounds: [f64; 4],
    xs: std::ops::Range<usize>,
    ys: std::ops::Range<usize>,
) -> impl FnMut(usize, usize, &mut usize) -> Option<[u8; 4]> + 'a {
    let mut rgba = splash_sampler::<4>(im, bounds, xs.clone(), ys.clone());
    let mut alpha = mask.or(im.stencil.then_some(im)).map(|m| splash_sampler::<1>(m, bounds, xs, ys));
    move |x, y, work| {
        let mut pixel = if im.stencil { im.pixels[0] } else { rgba(x, y, work)? };
        if let Some(sample) = &mut alpha {
            pixel[3] = sample(x, y, work)?[0];
        } else if !im.has_alpha {
            pixel[3] = 255;
        }
        Some(pixel)
    }
}

fn composite_image_pixel(dest: &mut [u8; 4], value: [u8; 4], blend: BlendMode) {
    if blend != BlendMode::Normal {
        blend.composite(dest, [value[0], value[1], value[2]].map(|v| f64::from(v) / 255.), f64::from(value[3]) / 255.);
        return;
    }
    if value[3] == 255 {
        *dest = value;
    } else if value[3] != 0 {
        let (alpha, prior) = (u32::from(value[3]), u32::from(dest[3]));
        let total = alpha + prior - div255(alpha * prior);
        for k in 0..3 {
            dest[k] = (((total - alpha) * u32::from(dest[k]) + alpha * u32::from(value[k])) / total)
                as u8;
        }
        dest[3] = total as u8;
    }
}

// Horizontal subpixel spans of the intersected form bounding boxes, in device space.
struct ClipRow {
    spans: Option<[(f64, f64); 4]>,
    path: Option<std::sync::Arc<Vec<u16>>>,
    offset: usize,
}
fn clip_coverage(row: &Option<ClipRow>, x: usize) -> u8 {
    let Some(row) = row else {
        return 255;
    };
    let path = row.path.as_ref().map_or(255, |mask| ((mask[row.offset + x].count_ones() * 255 + 8) / 16) as u8);
    let Some(spans) = &row.spans else { return path; };
    let x = (x * 4) as f64;
    let count: f64 = spans
        .iter()
        .map(|&(a, b)| (b.min(x + 3.) - a.max(x) + 1.).max(0.))
        .sum();
    let coverage = count / 16.;
    div255(u32::from((coverage * coverage.sqrt() * 255.).round() as u8) * u32::from(path)) as u8
}

// Poppler stores device color operands in 16.16. Its lexer accumulates the
// fractional digits in order, which matters on exact fixed-point boundaries.
fn cairo_component(value: &Value<'_>) -> Option<f64> {
    let c = value.poppler_number()?.clamp(0., 1.);
    let fixed = (c * 65536.) as u32;
    // Cairo takes the high byte of its rounded 16-bit solid color.
    Some(f64::from((fixed * 65535 + 32768) >> 24) / 255.)
}

// Adapted from Mozilla PDF.js DeviceCmykCS (Copyright Mozilla Foundation,
// Apache-2.0; see LICENSE.PDFJS), as used by pdf-ast's content evaluator.
// The SWOP approximation and byte rounding intentionally match TypeScript;
// device-dependent reference renderers can use different CMYK profiles.
pub(super) fn device_cmyk(ink: [f64; 4]) -> [f64; 3] {
    let [c, m, y, k] = ink.map(|v| v.clamp(0., 1.));
    [
        255. + c
            * (-4.387332384609988 * c
                + 54.48615194189176 * m
                + 18.82290502165302 * y
                + 212.25662451639585 * k
                + -285.2331026137004)
            + m * (1.7149763477362134 * m - 5.6096736904047315 * y + -17.873870861415444 * k
                - 5.497006427196366)
            + y * (-2.5217340131683033 * y - 21.248923337353073 * k + 17.5119270841813)
            + k * (-21.86122147463605 * k - 189.48180835922747),
        255. + c
            * (8.841041422036149 * c
                + 60.118027045597366 * m
                + 6.871425592049007 * y
                + 31.159100130055922 * k
                + -79.2970844816548)
            + m * (-15.310361306967817 * m + 17.575251261109482 * y + 131.35250912493976 * k
                - 190.9453302588951)
            + y * (4.444339102852739 * y + 9.8632861493405 * k - 24.86741582555878)
            + k * (-20.737325471181034 * k - 187.80453709719578),
        255. + c
            * (0.8842522430003296 * c + 8.078677503112928 * m + 30.89978309703729 * y
                - 0.23883238689178934 * k
                + -14.183576799673286)
            + m * (10.49593273432072 * m + 63.02378494754052 * y + 50.606957656360734 * k
                - 112.23884253719248)
            + y * (0.03296041114873217 * y + 115.60384449646641 * k + -193.58209356861505)
            + k * (-22.33816807309886 * k - 180.12613974708367),
    ]
    .map(|v| v.clamp(0., 255.).round_ties_even() / 255.)
}

#[derive(Clone, Copy, Default)]
struct ProcessPaint {
    fill: Option<[f64; 4]>,
    stroke: Option<[f64; 4]>,
    fill_overprint: bool,
    stroke_overprint: bool,
    mode_one: bool,
}

// RGB sources have no retained process separations. Use ordinary subtractive
// conversion for their backdrop; DeviceCMYK paints retain their original inks.
fn rgb_inks(pixel: [u8; 4]) -> [u8; 4] {
    let maximum = pixel[..3].iter().copied().max().unwrap_or(0);
    if maximum == 0 { return [0, 0, 0, 255]; }
    let component = |i| ((u32::from(maximum - pixel[i]) * 255) / u32::from(maximum)) as u8;
    [component(0), component(1), component(2), 255 - maximum]
}

struct Bitmap {
    knockout: bool,
    alpha_is_shape: bool,
    gray: bool,
    blend: BlendMode,
    page_clip: Point,
    backend: RasterBackend,
    form_clips: Vec<[Point; 4]>,
    path_clip: Option<std::sync::Arc<Vec<u16>>>,
    clip_antialias: bool,
    white_background: bool,
    w: usize,
    h: usize,
    pixels: Vec<[u8; 4]>,
    inks: Vec<[u8; 4]>,
    group_alpha: Option<Vec<f64>>,
    soft_mask: Option<std::rc::Rc<Vec<f64>>>,
    work: usize,
}
impl Bitmap {
    fn clip_row(&mut self, y: usize, span: Option<(f64, f64)>) -> Option<Option<ClipRow>> {
        if self.form_clips.is_empty() {
            return Some(self.path_clip.as_ref().map(|path| ClipRow {
                spans: None, path: Some(path.clone()), offset: y * self.w,
            }));
        }
        self.work = self.work.checked_sub(16 * self.form_clips.len())?;
        let samples = if self.clip_antialias { 4 } else { 1 };
        let scale = samples as f64;
        let mut spans = [(f64::NEG_INFINITY, f64::INFINITY); 4];
        let mut inside_span = span.is_some_and(|(lo, hi)| lo >= 0. && hi <= self.w as f64);
        for quad in &self.form_clips {
            let [a, b, c, d] = *quad;
            if (a[0] == b[0] && b[1] == c[1]) || (a[1] == b[1] && b[0] == c[0]) {
                // Splash clips rectangles to whole scanlines and quarter-pixel columns.
                let y = y as f64;
                let inside = y >= a[1].min(c[1]).floor() && y < a[1].max(c[1]).ceil();
                inside_span &= span.is_some_and(|(lo, hi)| {
                    lo >= a[0].min(c[0])
                        && hi <= a[0].max(c[0])
                        && y >= a[1].min(c[1])
                        && y + 1. <= a[1].max(c[1])
                });
                for (lo, hi) in &mut spans[..samples] {
                    *lo = lo.max((scale * a[0].min(c[0])).floor());
                    *hi = if inside {
                        hi.min(if self.clip_antialias {
                            (scale * a[0].max(c[0])).floor()
                        } else {
                            a[0].max(c[0]).ceil() - 1.
                        })
                    } else {
                        f64::NEG_INFINITY
                    };
                }
            } else {
                for (i, (lo, hi)) in spans[..samples].iter_mut().enumerate() {
                    let y0 = y as f64 + i as f64 / scale;
                    let y1 = y0 + 1. / scale;
                    let (mut left, mut right) = (f64::INFINITY, f64::NEG_INFINITY);
                    for (p, q) in [(a, b), (b, c), (c, d), (d, a)] {
                        if p[1].max(q[1]) < y0 || p[1].min(q[1]) >= y1 {
                            continue;
                        }
                        let slope = (q[0] - p[0]) / (q[1] - p[1]);
                        let base = p[0] - p[1] * slope;
                        let x = |v: f64| (base + v * slope).clamp(p[0].min(q[0]), p[0].max(q[0]));
                        let (u, v) = if p[1] == q[1] {
                            (p[0], q[0])
                        } else {
                            (x(y0), x(y1))
                        };
                        left = left.min(u.min(v));
                        right = right.max(u.max(v));
                    }
                    // Splash tests the first subscanline before antialiasing a transformed image span.
                    if i == 0 {
                        inside_span &= span.is_some_and(|(s, e)| {
                            scale * s >= (scale * left).floor()
                                && scale * e - 1. <= (scale * right).floor()
                        });
                    }
                    *lo = lo.max((scale * left).floor());
                    *hi = hi.min((scale * right).floor());
                }
            }
        }
        if samples == 1 {
            let (lo, hi) = spans[0];
            spans.fill((lo * 4., hi * 4. + 3.));
        }
        Some((!inside_span || self.path_clip.is_some()).then(|| ClipRow {
            spans: (!inside_span).then_some(spans),
            path: self.path_clip.clone(),
            offset: y * self.w,
        }))
    }

    fn transformed_image(
        &mut self,
        im: &Image,
        mask: Option<&Image>,
        [a, b, c, d, e, f]: [f64; 6],
        limit: usize,
        opacity: f64,
    ) -> Option<()> {
        // Image coordinates start at the top left. First scale in image space,
        // then map device pixel centers back into that bitmap.
        let corners = [
            [e, f],
            [e + c, f + d],
            [a + c + e, b + d + f],
            [e + a, f + b],
        ];
        let extent = |k: usize| {
            let lo = corners
                .iter()
                .map(|p| p[k])
                .fold(f64::INFINITY, f64::min)
                .floor();
            let hi = corners
                .iter()
                .map(|p| p[k])
                .fold(f64::NEG_INFINITY, f64::max)
                .floor()
                + 1.;
            (lo, hi)
        };
        let ((left, right), (top, bottom)) = (extent(0), extent(1));
        if right <= 0. || left >= self.w as f64 || bottom < 0. || top >= self.h as f64 {
            return Some(());
        }
        let mut sw = right - left;
        let mut sh = bottom - top;
        if a.abs() < b.abs() {
            std::mem::swap(&mut sw, &mut sh);
        }
        if im.stencil || sw <= 1. || sh <= 1. {
            let span = |lo: f64, hi: f64| (hi.floor() - lo.floor()).abs() + 1.;
            sw = span(e, e + a).max(span(f, f + b));
            sh = span(e, e + c).max(span(f, f + d));
            if !im.stencil && b.abs() >= 1. {
                sh = sh.max(1. + c.signum() * (c.floor() - (a * d / b).floor()));
            }
            if !im.stencil && a.abs() >= 1. {
                sh = sh.max(1. + d.signum() * (d.floor() - (b * c / a).floor()));
            }
        }
        let (w, h) = (sw as usize, sh as usize);
        let count = w.checked_mul(h)?;
        if count == 0 || count > limit / 4 {
            return None;
        }
        self.work = self.work.checked_sub(count)?;
        let mut sample = splash_rgba(im, mask, [0., 0., sw, sh], 0..w, 0..h);
        let mut scaled = Vec::with_capacity(count);
        for y in 0..h {
            for x in 0..w {
                scaled.push(sample(x, y, &mut self.work)?);
            }
        }
        let (a, b, c, d) = (a / sw, b / sw, c / sh, d / sh);
        let det = a * d - b * c;
        if det.abs() < 1e-6 {
            return Some(());
        }
        let (xx, xy, yx, yy) = (d / det, -c / det, -b / det, a / det);
        let height = self.h;
        let mut row = |y: usize, xa: f64, xb: f64| -> Option<()> {
            let start = (xa.floor() as usize).min(self.w);
            let mut end = xb.floor() + 1.;
            if start as f64 == end {
                end += 1.;
            }
            let xs = start..(end as usize).min(self.w);
            self.work = self.work.checked_sub(xs.len())?;
            let clip = self.clip_row(y, Some((start as f64, end)))?;
            let py = y as f64 + 0.5 - f;
            for x in xs {
                let px = x as f64 + 0.5 - e;
                let u = ((px * xx + py * xy) as usize).min(w - 1);
                let v = ((px * yx + py * yy) as usize).min(h - 1);
                let mut value = scaled[v * w + u];
                value[3] = div255(u32::from(value[3]) * u32::from(clip_coverage(&clip, x))) as u8;
                value[3] = (f64::from(value[3]) * opacity * self.soft_mask.as_ref().map_or(1., |m| m[y * self.w + x])).round() as u8;
                pdf_group::cover(&mut self.group_alpha, y * self.w + x, f64::from(value[3]) / 255.);
                composite_image_pixel(&mut self.pixels[y * self.w + x], value, self.blend);
                if value[3] != 0 && let Some(inks) = self.inks.get_mut(y * self.w + x) { *inks = rgb_inks(self.pixels[y * self.w + x]); }
            }
            Some(())
        };
        let mut first = 0;
        for i in 1..4 {
            if corners[i][1] < corners[first][1] {
                first = i;
            }
        }
        let prev = (first + 3) % 4;
        if (corners[first][1] - corners[prev][1]).abs() <= 1e-6
            && corners[prev][1] < corners[(first + 1) % 4][1]
        {
            first = prev;
        }
        let [p, q, r, s] = std::array::from_fn(|i| corners[(first + i) % 4]);
        let edge = |p: Point, q: Point, y: f64| p[0] + (y - p[1]) * ((q[0] - p[0]) / (q[1] - p[1]));
        let flat = (p[1] - q[1]).abs() <= 1e-6;
        let end = if bottom - top == 1. {
            bottom + 1.
        } else {
            bottom
        };
        for y in (top as usize).min(height)..(end as usize).min(height) {
            let scan = y as f64 + 0.5;
            if flat {
                let x0 = edge(p, s, scan);
                let x1 = edge(q, r, scan);
                row(y, x0.min(x1), x0.max(x1))?;
            } else {
                // At each middle vertex the lower edge takes over on the rounded scanline.
                let qcut = q[1].floor() + if q[1] >= s[1] { end - bottom + 1. } else { 0. };
                let scut = s[1].floor() + if s[1] > q[1] { end - bottom + 1. } else { 0. };
                let xq = if (y as f64) < qcut {
                    edge(p, q, scan)
                } else {
                    edge(q, r, scan)
                };
                let xs = if (y as f64) < scut {
                    edge(p, s, scan)
                } else {
                    edge(s, r, scan)
                };
                if q[0] < s[0] {
                    row(y, xq, xs)?;
                } else {
                    row(y, xs, xq)?;
                }
            }
        }
        Some(())
    }

    fn image(
        &mut self,
        mut im: Image,
        mask: Option<Image>,
        matrix: [f64; 6],
        limit: usize,
        opacity: f64,
    ) -> Option<()> {
        if self.gray {
            self.work = self.work.checked_sub(im.pixels.len().checked_mul(3)?)?;
            for pixel in &mut im.pixels { pdf_group::gray_pixel(pixel); }
        }
        let [a, b, c, d, e, f] = matrix;
        let det = a * d - b * c;
        if det.abs() <= 1e-8 {
            return Some(());
        }
        // Splash scales an upright image across inclusive device bounds, then clips it.
        if self.backend == RasterBackend::Splash && !(a > 0. && b == 0. && c == 0.) {
            return self.transformed_image(&im, mask.as_ref(), matrix, limit, opacity);
        }
        if self.backend == RasterBackend::Splash {
            let left = e.floor();
            let top_px = (f + d.min(0.)).floor();
            let right = (a + e).floor() + 1.;
            let bottom = (f + d.max(0.)).floor() + 1.;
            let (sw, sh) = (right - left, bottom - top_px);
            if !(1. ..=i32::MAX as f64).contains(&sw) || !(1. ..=i32::MAX as f64).contains(&sh) {
                return None;
            }
            let xs = (left as usize).min(self.w)..(right as usize).min(self.w);
            let ys = (top_px as usize).min(self.h)..(bottom as usize).min(self.h);
            self.work = self.work.checked_sub(xs.len().checked_mul(ys.len())?)?;
            if xs.is_empty() || ys.is_empty() {
                return Some(());
            }
            let (start_y, ys) = if d < 0. {
                (
                    0.,
                    (bottom - ys.end as f64) as usize..(bottom - ys.start as f64) as usize,
                )
            } else {
                (top_px, ys)
            };
            let bounds = [left, start_y, sw, sh];
            let mut sample = splash_rgba(&im, mask.as_ref(), bounds, xs.clone(), ys.clone());
            for y in ys {
                let dest_y = if d < 0. {
                    (bottom - 1. - y as f64) as usize
                } else {
                    y
                };
                let clip = self.clip_row(dest_y, None)?;
                for x in xs.clone() {
                    let mut value = sample(x, y, &mut self.work)?;
                    value[3] =
                        div255(u32::from(value[3]) * u32::from(clip_coverage(&clip, x))) as u8;
                    value[3] = (f64::from(value[3]) * opacity * self.soft_mask.as_ref().map_or(1., |m| m[dest_y * self.w + x])).round() as u8;
                    pdf_group::cover(&mut self.group_alpha, dest_y * self.w + x, f64::from(value[3]) / 255.);
                    composite_image_pixel(&mut self.pixels[dest_y * self.w + x], value, self.blend);
                    if value[3] != 0 && let Some(inks) = self.inks.get_mut(dest_y * self.w + x) { *inks = rgb_inks(self.pixels[dest_y * self.w + x]); }
                }
            }
            return Some(());
        }
        // SVG filters the premultiplied source image, including its alpha.
        // Merge a matching PDF soft mask before sampling so transparent RGB
        // samples cannot introduce fringes around enlarged image content.
        let mask = if self.backend == RasterBackend::Svg
            && mask.as_ref().is_some_and(|m| m.width == im.width && m.height == im.height) {
            let mask = mask.unwrap();
            for (pixel, alpha) in im.pixels.iter_mut().zip(mask.pixels) {
                pixel[3] = mul255(u32::from(pixel[3]), u32::from(alpha[0])) as u8;
                for channel in &mut pixel[..3] { *channel = mul255(u32::from(*channel), u32::from(alpha[0])) as u8; }
            }
            im.has_alpha = true;
            None
        } else { mask };
        let [p, q, r, s] = pdf_cairo_path::image_corners(matrix);
        let rectangle = (p[0] == q[0] && p[1] == s[1]) || (p[1] == q[1] && p[0] == s[0]);
        let aa = self.clip_antialias;
        let bounds = |values: [f64; 4], axis: usize, max: usize| {
            if !aa && rectangle {
                // Cairo snaps boxes to pixels before anchoring its image filters.
                let pixel = |fixed: f64| (((fixed + 127.) / 256.).floor() as usize).min(max);
                return pixel(p[axis].min(r[axis]))..pixel(p[axis].max(r[axis]).min(self.page_clip[axis]));
            }
            let lo = values.into_iter().fold(f64::INFINITY, f64::min).floor() as usize;
            let hi = values.into_iter().fold(f64::NEG_INFINITY, f64::max).ceil() as usize;
            lo.min(max)..hi.min(max)
        };
        let xs = bounds([e, a + e, a + c + e, c + e], 0, self.w);
        let ys = bounds([f, b + f, b + d + f, d + f], 1, self.h);
        if xs.is_empty() || ys.is_empty() {
            return Some(());
        }
        self.work = self.work.checked_sub(xs.len().checked_mul(ys.len())?)?;
        // Cairo filters premultiplied channels. A PDF color key gives binary
        // opacity; transparent source samples contribute no color.
        if im.has_alpha {
            for p in &mut im.pixels {
                if p[3] == 0 {
                    *p = [0; 4];
                }
            }
        }
        let center = [
            (xs.start + xs.end) as f64 / 2.,
            (ys.start + ys.end) as f64 / 2.,
        ];
        let mut edges = if rectangle { Vec::new() } else {
            pdf_cairo_path::clipped_edges(&[(p, q), (q, r), (r, s), (s, p)], self.page_clip)
        };
        let mut areas = if rectangle || !aa { Vec::new() } else { vec![0.; xs.len()] };
        let image = pdf_cairo_image::sampler(&im, matrix, center);
        let mask = mask
            .as_ref()
            .map(|m| pdf_cairo_image::sampler(m, matrix, center));
        for y in ys {
            let box_row = (rectangle && aa).then(|| pdf_cairo_path::Coverage::rectangle(p, r, y, self.page_clip));
            let mut pixels = xs.clone();
            if !aa && !rectangle {
                // A transformed image is convex: each row has at most one covered span.
                pixels.end = pixels.start;
                pdf_cairo_path::mono_row(&edges, y, false, &mut self.work, |start, end| {
                    pixels = start.max(xs.start)..end.min(xs.end);
                })?;
            } else if !rectangle {
                pdf_cairo_path::path_row(&mut edges, y, xs.start, &mut areas, false, &mut self.work)?;
            }
            let clip = self.clip_row(y, None)?;
            for x in pixels {
                let coverage = if !aa { 255 } else if let Some(row) = &box_row { row.alpha(x) }
                    else { pdf_cairo_path::area_alpha(areas[x - xs.start]) };
                let mut opacity = mul255(mul255(coverage.into(), clip_coverage(&clip, x).into()), (opacity * 255.).round() as u32);
                opacity = (f64::from(opacity) * self.soft_mask.as_ref().map_or(1., |m| m[y * self.w + x])).round() as u32;
                if opacity == 0 {
                    continue;
                }
                if let Some(mask) = &mask {
                    opacity = mul255(mask(x, y, &mut self.work)?[0].into(), opacity);
                    if opacity == 0 {
                        continue;
                    }
                }
                let src = image(x, y, &mut self.work)?;
                let alpha = mul255(src[3].into(), opacity);
                if alpha == 0 {
                    continue;
                }
                let (color, mask) = if im.stencil { (&im.pixels[0], alpha) } else { (&src, opacity) };
                pdf_group::cover(&mut self.group_alpha, y * self.w + x, f64::from(alpha) / 255.);
                cairo_over(&mut self.pixels[y * self.w + x], color, mask, alpha, 128, self.blend);
            }
        }
        Some(())
    }

    fn intersect_path(&mut self, paths: &[Vec<Point>], even: bool) -> Option<()> {
        let count = self.w.checked_mul(self.h)?;
        self.work = self.work.checked_sub(count.checked_mul(2)?)?;
        let mut mask = vec![0u16; count];
        self.union_path(&mut mask, paths, even)?;
        if let Some(prior) = &self.path_clip {
            for (pixel, old) in mask.iter_mut().zip(prior.iter()) { *pixel &= old; }
        }
        self.path_clip = Some(std::sync::Arc::new(mask));
        Some(())
    }

    fn union_path(&mut self, mask: &mut [u16], paths: &[Vec<Point>], even: bool) -> Option<()> {
        // Retain subpixel membership so glyph unions and clip intersections
        // operate on geometry, including overlapping and reflected glyphs.
        let points = paths.iter().try_fold(0usize, |n, p| n.checked_add(p.len()))?;
        self.work = self.work.checked_sub(points.checked_mul(64)?)?;
        let mut edges = Vec::with_capacity(points);
        let mut lo = [self.w as f64, self.h as f64];
        let mut hi = [0f64; 2];
        for path in paths {
            for (&a, &b) in path.iter().zip(path.iter().cycle().skip(1)) {
                if !a.iter().chain(b.iter()).all(|v| v.is_finite()) { return None; }
                if a[1] == b[1] { continue; }
                for i in 0..2 {
                    lo[i] = lo[i].min(a[i]).min(b[i]);
                    hi[i] = hi[i].max(a[i]).max(b[i]);
                }
                edges.push((a, b));
            }
        }
        let [x0, y0] = lo.map(|v| v.floor() as usize);
        let x1 = self.w.min(hi[0].ceil() as usize);
        let y1 = self.h.min(hi[1].ceil() as usize);
        let samples = if self.clip_antialias { 4 } else { 1 };
        let mut crossings = Vec::with_capacity(edges.len());
        for y in y0..y1 {
            for row in 0..samples {
                // Include sorting and every subpixel visit in the work budget.
                let sorting = edges.len().checked_mul((edges.len().max(1).ilog2() as usize) + 1)?;
                self.work = self.work.checked_sub(sorting.checked_add(x1.saturating_sub(x0).checked_mul(samples)?)?)?;
                crossings.clear();
                let sy = y as f64 + (row as f64 + 0.5) / samples as f64;
                for &(a, b) in &edges {
                    if (a[1] <= sy && b[1] > sy) || (b[1] <= sy && a[1] > sy) {
                        let x = a[0] + (sy - a[1]) / (b[1] - a[1]) * (b[0] - a[0]);
                        crossings.push((x, if a[1] < b[1] { 1 } else { -1 }));
                    }
                }
                crossings.sort_by(|a, b| a.0.total_cmp(&b.0));
                let mut it = crossings.iter().peekable();
                let mut winding = 0;
                for x in x0..x1 {
                    for col in 0..samples {
                        let sx = x as f64 + (col as f64 + 0.5) / samples as f64;
                        while it.peek().is_some_and(|(v, _)| *v <= sx) {
                            winding += it.next()?.1;
                        }
                        if if even { winding % 2 != 0 } else { winding != 0 } {
                            mask[y * self.w + x] |= if samples == 1 { u16::MAX } else { 1 << (row * 4 + col) };
                        }
                    }
                }
            }
        }
        Some(())
    }

    fn paint(&mut self, paths: &[Vec<Point>], color: [f64; 3], ink: Option<([f64; 4], bool)>, opacity: f64, even: bool, aa: bool, boxes: bool) -> Option<()> {
        let (color, ink) = if self.gray {
            self.work = self.work.checked_sub(3)?;
            (pdf_group::gray(color.map(|v| v.clamp(0., 1.))), None)
        } else { (color, ink) };
        let mut lo = [self.w as f64, self.h as f64];
        let mut hi = [0f64; 2];
        let mut edges = vec![];
        for path in paths {
            for (&a, &b) in path.iter().zip(path.iter().cycle().skip(1)) {
                if a[1] == b[1] {
                    continue;
                }
                for i in 0..2 {
                    lo[i] = lo[i].min(a[i]).min(b[i]);
                    hi[i] = hi[i].max(a[i]).max(b[i]);
                }
                edges.push((a, b));
            }
        }
        let (x0, y0) = (lo[0].floor() as usize, lo[1].floor() as usize);
        let x1 = self.w.min(hi[0].ceil() as usize);
        let y1 = self.h.min(hi[1].ceil() as usize);
        if x1 <= x0 || y1 <= y0 {
            return Some(());
        }
        self.work = self
            .work
            .checked_sub((y1 - y0).checked_mul((x1 - x0).checked_add(edges.len())?)?)?;
        if self.knockout {
            self.work = self.work.checked_sub((y1 - y0).checked_mul(x1 - x0)?.checked_mul(8)?)?;
        }
        if self.backend == RasterBackend::Cairo {
            let fixed = |p: Point| p.map(|v| (v * 256.).round_ties_even());
            for (p, q) in &mut edges {
                *p = fixed(*p);
                *q = fixed(*q);
            }
            // Horizontal segments have already been dropped. A rectangle leaves
            // two opposing vertical edges with matching endpoints.
            let rect = match &edges[..] {
                [(a, b), (c, d)] if boxes && a[0] == b[0] && c[0] == d[0] && a[1] == d[1] && b[1] == c[1] => Some((*a, *c)),
                _ => None,
            };
            let mut clipped = if !aa || rect.is_none() { pdf_cairo_path::clipped_edges(&edges, self.page_clip) } else { Vec::new() };
            let solid = color.map(|c| (c * 255.).round() as u8);
            let mut areas = vec![0.; x1 - x0];
            for y in y0..y1 {
                let clip = self.clip_row(y, None)?;
                let mut draw = |x, coverage: u8| {
                    if let (true, Some(alpha)) = (self.knockout, &mut self.group_alpha) {
                        let index = y * self.w + x;
                        let shape = f64::from(coverage) / 255. * f64::from(clip_coverage(&clip, x)) / 255.;
                        pdf_group::knockout(&mut self.pixels[index], &mut alpha[index], color, shape, opacity, self.alpha_is_shape);
                        return;
                    }
                    let alpha = mul255(mul255(coverage.into(), clip_coverage(&clip, x).into()), (opacity * 255.).round() as u32);
                    let alpha = (f64::from(alpha) * self.soft_mask.as_ref().map_or(1., |m| m[y * self.w + x])).round() as u32;
                    if alpha > 0 {
                        pdf_group::cover(&mut self.group_alpha, y * self.w + x, f64::from(alpha) / 255.);
                        cairo_over(&mut self.pixels[y * self.w + x], &solid, alpha, alpha, 127, self.blend);
                    }
                };
                if !aa {
                    pdf_cairo_path::mono_row(&clipped, y, even, &mut self.work, |start, end| {
                        for x in start.max(x0)..end.min(x1) { draw(x, 255); }
                    })?;
                    continue;
                }
                let box_row = rect.map(|(a, c)| pdf_cairo_path::Coverage::rectangle(a, c, y, self.page_clip));
                if box_row.is_none() {
                    pdf_cairo_path::path_row(
                        &mut clipped,
                        y,
                        x0,
                        &mut areas,
                        even,
                        &mut self.work,
                    )?;
                }
                for (i, &area) in areas.iter().enumerate() {
                    let x = x0 + i;
                    let coverage = box_row
                        .as_ref()
                        .map_or_else(|| pdf_cairo_path::area_alpha(area), |r| r.alpha(x));
                    draw(x, coverage);
                }
            }
            return Some(());
        }
        if !self.inks.is_empty() {
            self.work = self.work.checked_sub((y1 - y0).checked_mul(x1 - x0)?.checked_mul(4)?)?;
        }
        let inside = |v: i32| if even { v % 2 != 0 } else { v != 0 };
        let mut counts = vec![0u8; x1 - x0];
        let mut crossings = Vec::with_capacity(edges.len());
        for y in y0..y1 {
            counts.fill(0);
            for row in 0..4 {
                crossings.clear();
                let sy = y as f64 + (row as f64 + 0.5) / 4.;
                for &(a, b) in &edges {
                    if (a[1] <= sy && b[1] > sy) || (b[1] <= sy && a[1] > sy) {
                        let x = a[0] + (sy - a[1]) / (b[1] - a[1]) * (b[0] - a[0]);
                        crossings.push((x, if even || a[1] < b[1] { 1 } else { -1 }));
                    }
                }
                crossings.sort_by(|a, b| a.0.total_cmp(&b.0));
                let mut it = crossings.iter().peekable();
                let mut winding = 0;
                for (col, count) in counts.iter_mut().enumerate() {
                    for sub in 0..4 {
                        let sx = (x0 + col) as f64 + (sub as f64 + 0.5) / 4.;
                        while it.peek().is_some_and(|(x, _)| *x < sx) {
                            winding += it.next()?.1;
                        }
                        if inside(winding) || it.peek().is_some_and(|(x, _)| *x == sx) {
                            *count += 1;
                        }
                    }
                }
            }
            let clip = self.clip_row(y, None)?;
            for (x, &count) in counts.iter().enumerate() {
                let shape = if aa {
                    f64::from(count) / 16.
                } else {
                    f64::from(u8::from(count >= 8))
                } * (f64::from(clip_coverage(&clip,x0+x)) / 255.);
                if let (true, Some(alpha)) = (self.knockout, &mut self.group_alpha) {
                    let index = y * self.w + x0 + x;
                    pdf_group::knockout(&mut self.pixels[index], &mut alpha[index], color, shape, opacity, self.alpha_is_shape);
                    continue;
                }
                let a = shape * opacity * self.soft_mask.as_ref().map_or(1., |m| m[y * self.w + x0 + x]);
                if a == 0. {
                    continue;
                }
                pdf_group::cover(&mut self.group_alpha, y * self.w + x0 + x, a);
                let index = y * self.w + x0 + x;
                let px = &mut self.pixels[index];
                if self.white_background && self.backend != RasterBackend::Cairo && self.blend == BlendMode::Normal { over_white(px, self.backend); }
                if self.blend != BlendMode::Normal {
                    self.blend.composite(px, color.map(|v| v.clamp(0., 1.)), a);
                    if let Some(inks) = self.inks.get_mut(index) { *inks = rgb_inks(*px); }
                    continue;
                }
                let color = if let (Some(dest), Some((source, preserve))) = (self.inks.get_mut(index), ink) {
                    let source = source.map(|v| v.clamp(0., 1.));
                    let painted = std::array::from_fn(|i| {
                        if preserve && source[i] == 0. { f64::from(dest[i]) / 255. } else { source[i] }
                    });
                    for i in 0..4 {
                        dest[i] = (painted[i] * a * 255. + f64::from(dest[i]) * (1. - a)).round() as u8;
                    }
                    if preserve { device_cmyk(painted) } else { color }
                } else { color };
                let remain = f64::from(px[3]) / 255. * (1. - a);
                let out = a + remain;
                for i in 0..3 {
                    px[i] = (((color[i].clamp(0., 1.) * a + f64::from(px[i]) / 255. * remain)
                        / out)
                        * 255.)
                        .round() as u8;
                }
                px[3] = (out * 255.).round() as u8;
                if ink.is_none() && let Some(inks) = self.inks.get_mut(index) { *inks = rgb_inks(*px); }
            }
        }
        Some(())
    }
}
pub(super) fn encode(w: usize, h: usize, pixels: &[[u8; 4]], format: &str, mode: &str, dpi: Option<[f64; 2]>) -> Option<Vec<u8>> {
    let bilevel = format == "PNG1";
    let png = matches!(format,"PNG"|"RGBA"|"PNG1"|"PNG8");
    let rgb = format=="PNG" && pixels.iter().all(|p| p[3] == 255);
    let mut raw = match format {
        "PNG" | "RGBA" | "PNG1" | "PNG8" => Vec::with_capacity(w.checked_mul(4)?.checked_add(1)?.checked_mul(h)?),
        "PBM" => format!("P4\n{w} {h}\n").into_bytes(),
        "PGM" => format!("P5\n{w} {h}\n255\n").into_bytes(),
        "PPM" => format!("P6\n{w} {h}\n255\n").into_bytes(),
        _ => return None,
    };
    for row in pixels.chunks_exact(w) {
        if png {
            raw.push(0);
        }
        let mut packed = 0;
        for (i, p) in row.iter().enumerate() {
            let lum = 0.299 * f64::from(p[0]) + 0.587 * f64::from(p[1]) + 0.114 * f64::from(p[2]);
            match format {
                "PBM" | "PNG1" => {
                    // Match PNG's rounded grayscale samples before thresholding.
                    let lum = if bilevel { lum.round() } else { lum };
                    if (lum < 128.) != bilevel {
                        packed |= 128 >> (i % 8);
                    }
                    if i % 8 == 7 || i + 1 == w {
                        raw.push(packed);
                        packed = 0;
                    }
                }
                "PNG8" | "PGM" => raw.push(lum.round() as u8),
                _ => {
                    if png && mode != "rgb" {
                        let mut v = lum.round() as u8;
                        if mode == "mono" {
                            v = if v < 128 { 0 } else { 255 };
                        }
                        raw.extend_from_slice(&[v; 3]);
                    } else {
                        raw.extend_from_slice(&p[..3]);
                    }
                    if png && !rgb {
                        raw.push(p[3]);
                    }
                }
            }
        }
    }
    if !png {
        return Some(raw);
    }
    Some(encode_png(w, h, if bilevel { 1 } else { 8 },
        if bilevel || format == "PNG8" { 0 } else if rgb { 2 } else { 6 }, dpi, &raw))
}

fn postscript_page(w: usize, h: usize, pixels: &[[u8; 4]], dpi: [f64; 2], eps: bool, paper: Option<[f64; 2]>, limit: usize) -> Option<Vec<u8>> {
    let (width, height) = (w as f64 * 72. / dpi[0], h as f64 * 72. / dpi[1]);
    let (page_w, page_h, scale, placement) = if let Some([pw, ph]) = paper {
        let (pw, ph) = if width > height { (ph, pw) } else { (pw, ph) };
        let scale = 1_f64.min(pw / width).min(ph / height);
        let (left, bottom) = ((pw - width * scale) / 2., (ph - height * scale) / 2.);
        (pw, ph, scale, format!("{left} {bottom} translate\n"))
    } else {
        (width, height, 1., String::new())
    };
    let device = if eps { String::new() } else { format!("<< /PageSize [{page_w} {page_h}] >> setpagedevice\n") };
    let size = format!("{} {}", width * scale, height * scale);
    let header = format!("{device}gsave\n{placement}{size} scale\n{w} {h} 8 [{w} 0 0 -{h} 0 {h}]\n{{currentfile 3 string readhexstring pop}} false 3 colorimage\n");
    let end = b"\ngrestore\nshowpage\n";
    let length = pixels.len().checked_mul(6)?.checked_add(header.len())?.checked_add(end.len())?;
    if length > limit { return None; }
    let mut out = Vec::with_capacity(length);
    out.extend_from_slice(header.as_bytes());
    const HEX: &[u8] = b"0123456789abcdef";
    for pixel in pixels {
        for &channel in &pixel[..3] {
            out.push(HEX[usize::from(channel >> 4)]);
            out.push(HEX[usize::from(channel & 15)]);
        }
    }
    out.extend_from_slice(end);
    Some(out)
}

pub(super) fn encode_png(w: usize, h: usize, depth: u8, color: u8, dpi: Option<[f64; 2]>, raw: &[u8]) -> Vec<u8> {
    let mut ihdr = [0; 13];
    ihdr[..4].copy_from_slice(&(w as u32).to_be_bytes());
    ihdr[4..8].copy_from_slice(&(h as u32).to_be_bytes());
    ihdr[8] = depth;
    ihdr[9] = color;
    let phys = dpi.map(|[x,y]| {
        let mut field = [0u8; 9];
        field[..4].copy_from_slice(&((x / 0.0254) as u32).to_be_bytes());
        field[4..8].copy_from_slice(&((y / 0.0254) as u32).to_be_bytes());
        field[8] = 1;
        field
    });
    let compressed = crate::commands::codecs::zlib_compress(raw);
    // Signature and IHDR/pHYs/IDAT/IEND framing occupy at most 78 bytes.
    let mut out = Vec::with_capacity(compressed.len().saturating_add(78));
    out.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    for (tag, data) in [(b"IHDR", ihdr.as_slice())].into_iter()
        .chain(phys.as_ref().map(|bytes| (b"pHYs", bytes.as_slice())))
        .chain([(b"IDAT", compressed.as_slice()), (b"IEND", &[][..])]) {
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        let start = out.len();
        out.extend_from_slice(tag);
        out.extend_from_slice(data);
        out.extend_from_slice(&crc32(&out[start..], 0).to_be_bytes());
    }
    out
}

impl PageSource<'_> {
    pub(in crate::commands::archive) fn raster(
        &mut self,
        pno: usize,
        opt: &RasterOptions<'_>,
    ) -> Option<Vec<u8>> {
        let page = self
            .objects
            .page_dict(*self.pages.get(pno.checked_sub(1)?)?, &self.tree)?;
        // Unlike page boxes and rotation, UserUnit is not inherited.
        let user_unit = page.get(b"UserUnit")
            .and_then(|v| self.objects.resolve(v))
            .and_then(|v| v.number())
            .filter(|v| v.is_finite() && *v > 0.)
            .unwrap_or(1.);
        let mut media = None;
        let mut cropbox = None;
        let mut rot = None;
        let mut node = &page;
        for _ in 0..128 {
            for (key, target) in [
                (b"MediaBox".as_slice(), &mut media),
                (b"CropBox", &mut cropbox),
            ] {
                if target.is_none() {
                    *target = node
                        .get(key)
                        .and_then(|v| self.objects.resolve(v))
                        .and_then(|v| v.rectangle(if opt.backend == RasterBackend::Svg {
                            Value::number
                        } else {
                            Value::poppler_number
                        }));
                }
            }
            if rot.is_none() {
                rot = node
                    .get(b"Rotate")
                    .and_then(|v| self.objects.resolve(v))
                    .and_then(|v| v.number());
            }
            let Some(parent) = node
                .get(b"Parent")
                .and_then(Value::reference)
                .and_then(|p| self.tree.get(&p))
                .and_then(Option::as_ref)
            else {
                break;
            };
            node = parent;
        }
        let [x0, y0, x1, y1] = media.unwrap_or([0., 0., 612., 792.]);
        let (pw, ph) = ((x1 - x0).abs(), (y1 - y0).abs());
        let (ox, oy) = (x0.min(x1), y0.min(y1));
        let rot = (rot.unwrap_or(0.) as i32).rem_euclid(360);
        let quarter = matches!(rot, 90 | 270);
        let [cx, cy, dx, dy] = if opt.cropbox {
            cropbox.unwrap_or([ox, oy, ox + pw, oy + ph])
        } else {
            [ox, oy, ox + pw, oy + ph]
        };
        let (x0, x1) = (cx.min(dx).clamp(ox, ox + pw), cx.max(dx).clamp(ox, ox + pw));
        let (y0, y1) = (cy.min(dy).clamp(oy, oy + ph), cy.max(dy).clamp(oy, oy + ph));
        // Ordinary PS painting stays in physical points, independent of raster DPI.
        // Pixel crop/scale requests and unsupported paint retain the raster contract.
        if opt.format == "PS" && opt.color == "rgb" && !opt.overprint && opt.crop == [0.; 4] && opt.scale == [0; 3] {
            let u = user_unit;
            let viewport = match rot {
                90 => [0., -u, u, 0., -y0*u, x1*u],
                180 => [-u, 0., 0., -u, x1*u, y1*u],
                270 => [0., u, -u, 0., y1*u, -x0*u],
                _ => [u, 0., 0., u, -x0*u, -y0*u],
            };
            let size = if quarter { [y1-y0, x1-x0] } else { [x1-x0, y1-y0] }.map(|v| v*u);
            if let Some(output) = self.postscript_vectors(&page, viewport, size, opt) {
                return Some(output);
            }
        }
        let mut boxpt = [x1 - x0, y1 - y0];
        // pdftoppm sizes the unrotated page, then swaps the slice dimensions.
        // pdftocairo sizes the rotated page. Both use output-axis DPI when drawing.
        let splash = opt.backend == RasterBackend::Splash;
        let rotate_slice = quarter && splash && !opt.scale_before_rotation;
        if quarter && !rotate_slice { boxpt.swap(0, 1); }
        let [max, tx, ty] = opt.scale;
        // Work in page-coordinate resolution so pixel targets override physical DPI.
        let mut dpi = opt.dpi.map(|v| v * user_unit);
        let mut target = [tx, ty];
        if max > 0 {
            let long = usize::from(boxpt[1] >= boxpt[0]);
            if boxpt[long] == 0. { return None; }
            dpi = [72. * max as f64 / boxpt[long]; 2];
            target = [0; 2];
            target[long] = max;
        } else {
            for i in 0..2 {
                if target[i] > 0 {
                    if boxpt[i] == 0. { return None; }
                    dpi[i] = 72. * target[i] as f64 / boxpt[i];
                    if target[1 - i] < 0 { dpi[1 - i] = dpi[i]; }
                }
            }
        }
        let [sx, sy] = dpi.map(|n| n / 72.);
        let mut size = [0, 1].map(|i| {
            // Splash uses explicit targets verbatim, while Cairo rounds the scaled page.
            let pixels = if splash && target[i] > 0 { target[i] as f64 }
                else if splash && max > 0 { boxpt[i] * (dpi[i] / 72.) }
                else { boxpt[i] * dpi[i] / 72. };
            pixels.ceil().max(1.) as usize
        });
        if rotate_slice { size.swap(0, 1); }
        let mut slice = opt.crop;
        // Keep the vector/print geometry contract separate from raster slices.
        if matches!(opt.format, "PS" | "EPS") || opt.backend == RasterBackend::Svg {
            slice[0] = slice[0].max(0.);
            slice[1] = slice[1].max(0.);
        }
        let (left, top, w, h) = crop(size[0], size[1], slice);
        if w.checked_mul(h)? > opt.limit / 4 { return None; }
        let axis = |x: f64, y: f64| {
            let [u, v] = match rot {
                90 => [y, x],
                180 => [-x, y],
                270 => [-y, -x],
                _ => [x, -y],
            };
            [u * sx, v * sy]
        };
        let (ox, oy) = match rot {
            90 => (x0, y0),
            180 => (x1, y0),
            270 => (x1, y1),
            _ => (x0, y1),
        };
        // The page matrix translates in device space after scaling.
        let [u0, v0] = axis(-ox, -oy);
        let (tx, ty) = (u0 - left, v0 - top);
        let point = |x, y| {
            let [u, v] = axis(x, y);
            [u + tx, v + ty]
        };
        let page_clip = if opt.backend == RasterBackend::Cairo
            && (opt.cropbox || cropbox.is_none_or(|b| b == [x0, y0, x1, y1])) {
            [(boxpt[0] * sx - left).min(w as f64), (boxpt[1] * sy - top).min(h as f64)]
        } else { [w as f64, h as f64] };
        let count = w.checked_mul(h)?;
        // Admit the canvas and encoding peak before allocating pixels. PNG keeps
        // raw rows, the deflater's growing output, and the final PNG together;
        // its fixed window, hash chains, tokens and trees fit within two MiB.
        let memory = self.objects.tokens.memory.clone();
        let _raster_memory = match &memory {
            Some(memory) => Some(memory.reserve_temporary(count.checked_mul(24)?.checked_add(2 * 1024 * 1024)?).ok()?),
            None => None,
        };
        let process = opt.overprint && opt.backend == RasterBackend::Splash;
        let mut group_bytes = count.checked_mul(if process { 8 } else { 4 })?;
        if group_bytes > opt.limit { return None; }
        if process { self.objects.tokens.reserve(count.checked_mul(4)?)?; }
        let mut bitmap = Bitmap {
            knockout: false,
            alpha_is_shape: false,
            gray: false,
            group_alpha: None,
            soft_mask: None,
            blend: BlendMode::Normal,
            page_clip: page_clip.map(|v| (v * 256.).round_ties_even()),
            backend: opt.backend,
            form_clips: vec![],
            path_clip: None,
            clip_antialias: opt.antialias,
            white_background: !opt.transparent,
            w,
            h,
            // pdftocairo composites the completed ARGB surface over white at export.
            pixels: vec![[0; 4]; count],
            inks: if process { vec![[0; 4]; count] } else { Vec::new() },
            work: opt.limit.saturating_mul(4),
        };
        let mut faces = std::collections::BTreeMap::new();
        let mut pattern_base = super::ID;
        let mut pattern: Option<std::rc::Rc<pdf_tiling_pattern::Pattern>> = None;
        let mut fill = [0.; 3];
        let mut stroke = [0.; 3];
        let mut fill_space = 1;
        let mut stroke_space = 1;
        let mut fill_tint: Option<std::rc::Rc<Separation>> = None;
        let mut stroke_tint: Option<std::rc::Rc<Separation>> = None;
        let mut style = pdf_stroke::Stroke::default();
        let (mut fill_alpha, mut stroke_alpha) = (1., 1.);
        let mut paths: Vec<Vec<Point>> = vec![];
        let mut pending_clip = None;
        let mut text_clip: Option<Vec<u16>> = None;
        let mut stack = vec![];
        let mut forms = vec![];
        let mut process_paint = ProcessPaint::default();
        let mut layers = std::collections::BTreeMap::new();
        if let Some(properties) = self.catalog.get(b"OCProperties") {
            let properties = self.objects.resolve(properties)?;
            if let Some(config) = properties.get(b"D") {
                let config = self.objects.resolve(config)?;
                let base = match config.get(b"BaseState") {
                    Some(value) => self.objects.resolve(value)?.word()? != b"/OFF",
                    None => true,
                };
                if let Some(groups) = properties.get(b"OCGs") {
                    let Value::Array(groups) = self.objects.resolve(groups)? else { return None; };
                    self.objects.tokens.reserve(groups.len().checked_mul(64)?)?;
                    for group in groups { layers.insert(group.reference()?, base); }
                }
                for (key, visible) in [(b"ON".as_slice(), true), (b"OFF", false)] {
                    if let Some(groups) = config.get(key) {
                        let Value::Array(groups) = self.objects.resolve(groups)? else { return None; };
                        for group in groups {
                            if let Some(state) = layers.get_mut(&group.reference()?) { *state = visible; }
                        }
                    }
                }
            }
        }
        // Marked content nests independently of q/Q and cannot cross a Form boundary.
        self.objects.tokens.reserve(100)?;
        let mut marked = Vec::with_capacity(100);
        let mut marked_floor = 0;
        self.draw_page(&page, !opt.hide_annotations, !opt.hide_text, |event, objects| {
            let visible = marked.last().copied().unwrap_or(true);
            let (op, args, ctm) = match event {
                Draw::Pattern(id, stroke) => {
                    if bitmap.knockout { return None; }
                    if stroke || fill_space > 0 { return None; }
                    let [a,b] = axis(1.,0.);
                    let [c,d] = axis(0.,1.);
                    pattern = Some(std::rc::Rc::new(pdf_tiling_pattern::Pattern::read(objects, id?, (fill_space < 0).then_some(fill), super::concat(pattern_base, [a,b,c,d,tx,ty]))?));
                    return Some(());
                }
                Draw::Shading(value, [a, b, c, d, e, f]) => {
                    if !visible { return Some(()); }
                    if bitmap.knockout { return None; }
                    let shading = pdf_shading::Shading::read(objects, &value)?;
                    let [xx, yx] = axis(a, b);
                    let [xy, yy] = axis(c, d);
                    let [tx, ty] = point(e, f);
                    let det = xx * yy - xy * yx;
                    if !det.is_finite() || det == 0. { return None; }
                    let sample_work = shading.sample_work();
                    for y in 0..h {
                        // Charge the coverage scan for every pixel, but evaluate
                        // and charge shading functions only where paint is visible.
                        bitmap.work = bitmap.work.checked_sub(w)?;
                        let clip = bitmap.clip_row(y, None)?;
                        for x in 0..w {
                            let coverage = clip_coverage(&clip, x);
                            if coverage == 0 { continue; }
                            bitmap.work = bitmap.work.checked_sub(sample_work)?;
                            let (px, py) = (x as f64 + 0.5 - tx, y as f64 + 0.5 - ty);
                            let (u, v) = ((yy * px - xy * py) / det, (xx * py - yx * px) / det);
                            if shading.bbox.is_some_and(|b| u < b[0] || u > b[2] || v < b[1] || v > b[3]) { continue; }
                            let Some(t) = shading.parameter(u, v)? else { continue; };
                            let [r, g, b] = shading.color(t, 0)?;
                            let mut pixel = [r, g, b, 0];
                            if bitmap.gray {
                                bitmap.work = bitmap.work.checked_sub(3)?;
                                pdf_group::gray_pixel(&mut pixel);
                            }
                            let alpha = (f64::from(coverage) * fill_alpha * bitmap.soft_mask.as_ref().map_or(1., |m| m[y * w + x])).round() as u8;
                            pdf_group::cover(&mut bitmap.group_alpha, y * w + x, f64::from(alpha) / 255.);
                            pixel[3] = alpha;
                            composite_image_pixel(&mut bitmap.pixels[y * w + x], pixel, bitmap.blend);
                            if alpha != 0 && let Some(inks) = bitmap.inks.get_mut(y * w + x) { *inks = rgb_inks(bitmap.pixels[y * w + x]); }
                        }
                    }
                    return Some(());
                }
                Draw::Overprint { fill, stroke, mode_one } => {
                    if let Some(value) = fill { process_paint.fill_overprint = value; }
                    if let Some(value) = stroke { process_paint.stroke_overprint = value; }
                    if let Some(value) = mode_one { process_paint.mode_one = value; }
                    return Some(());
                }
                Draw::Transparency { fill, stroke, blend, alpha_is_shape } => {
                    if let Some(value) = alpha_is_shape { bitmap.alpha_is_shape = value; }
                    if let Some(mode) = blend { bitmap.blend = mode; }
                    if let Some(alpha) = fill { fill_alpha = alpha; }
                    if let Some(alpha) = stroke { stroke_alpha = alpha; }
                    return Some(());
                }
                Draw::ClearMask => { bitmap.soft_mask = None; return Some(()); }
                Draw::BeginForm(bounds, [a, b, c, d, e, f], group, mask) => {
                    // Nested objects need independent shape accumulation. Until
                    // then, fail rather than treating their children as siblings.
                    if bitmap.knockout { return None; }
                    let group = match group { Some(v) => Some(pdf_group::read(objects, &v)?), None => None };
                    if process && group.is_some() { objects.tokens.reserve(count.checked_mul(4)?)?; }
                    let prior_clips = mask.as_ref().map(|_| std::mem::take(&mut bitmap.form_clips));
                    let prior_path = bitmap.path_clip.clone();
                    if mask.is_some() { bitmap.path_clip = None; }
                    let prior_mask = bitmap.soft_mask.clone();
                    let pt = |x, y| point(a * x + c * y + e, b * x + d * y + f);
                    if let Some([x0, y0, x1, y1]) = bounds {
                        bitmap.form_clips.push([pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1)]);
                    }
                    bitmap.work = bitmap.work.checked_sub(style.dash.len())?;
                    forms.push((
                        pattern_base,
                        process_paint,
                        pattern.clone(),
                        fill,
                        stroke,
                        fill_space,
                        stroke_space,
                        fill_tint.clone(),
                        stroke_tint.clone(),
                        style.clone(),
                        fill_alpha,
                        stroke_alpha,
                        bitmap.alpha_is_shape,
                        bitmap.blend,
                        std::mem::take(&mut paths),
                        std::mem::take(&mut stack),
                        prior_path,
                        pending_clip.take(),
                        text_clip.take(),
                        match group {
                            Some((isolated, knockout, gray)) => Some(bitmap.begin_group(mask.is_some() || isolated, knockout, gray.unwrap_or(bitmap.gray), opt.limit, &mut group_bytes)?),
                            None => None,
                        },
                        prior_mask,
                        prior_clips,
                        mask,
                        bounds.is_some(),
                        marked.len(),
                        marked_floor,
                    ));
                    marked_floor = marked.len();
                    pattern_base = [a, b, c, d, e, f];
                    if group.is_some() {
                        bitmap.soft_mask = None;
                        fill_alpha = 1.;
                        stroke_alpha = 1.;
                        bitmap.blend = BlendMode::Normal;
                    }
                    return Some(());
                }
                Draw::EndForm => {
                    if pending_clip.is_some() || text_clip.is_some() { return None; }
                    let (group, prior_clips, mask, clipped, marked_start);
                    (pattern_base, process_paint, pattern, fill, stroke, fill_space, stroke_space, fill_tint, stroke_tint, style, fill_alpha, stroke_alpha, bitmap.alpha_is_shape, bitmap.blend, paths, stack, bitmap.path_clip, pending_clip, text_clip, group, bitmap.soft_mask, prior_clips, mask, clipped, marked_start, marked_floor) = forms.pop()?;
                    marked.truncate(marked_start);
                    if let Some(group) = group {
                        if let Some(mask) = mask {
                            bitmap.end_soft_mask(group, mask, opt.limit, &mut group_bytes)?;
                        } else {
                            bitmap.end_group(group, fill_alpha, &mut group_bytes)?;
                        }
                    }
                    if clipped { bitmap.form_clips.pop()?; }
                    if let Some(clips) = prior_clips { bitmap.form_clips = clips; }
                    return Some(());
                }
                Draw::Image(stream, matrix, colors) => {
                    if !visible { return Some(()); }
                    if bitmap.knockout { return None; }
                    let mode = super::ImageRead::Raster;
                    if let Some(mut image) = Image::read(objects, stream, matrix, opt.limit, mode, colors)? {
                        if image.stencil && fill_space <= 0 { return None; }
                        if image.stencil {
                            // Convert PDF 16.16 color components to device bytes.
                            let [r, g, b] = fill.map(|c: f64| ((((c.clamp(0., 1.) * 65536.) as u32) * 255 + 32768) >> 16) as u8);
                            for p in &mut image.pixels {
                                *p = [r, g, b, 255 - p[0]];
                            }
                        }
                        let mask = match image.mask {
                            Some(id) => {
                                let mut mask = Image::read(objects, ImageStream::Object(id), matrix, opt.limit, mode, colors)??;
                                if mask.components != 1 { return None; }
                                if opt.backend == RasterBackend::Splash && mask.stencil && mask.width <= image.width && mask.height <= image.height {
                                    // Splash expands the one-bit mask over the inclusive image bounds,
                                    // then resamples those alpha values together with the image.
                                    let coord = |i: usize, src: usize, dst: usize| ((((i as u64 + 1) * src as u64) - 1) / (dst as u64 + 1)) as usize;
                                    for (y, row) in image.pixels.chunks_exact_mut(image.width).enumerate() {
                                        let offset = coord(y, mask.height, image.height) * mask.width;
                                        for (x, p) in row.iter_mut().enumerate() {
                                            p[3] = 255 - mask.pixels[offset + coord(x, mask.width, image.width)][0];
                                        }
                                    }
                                    image.has_alpha = true;
                                    None
                                } else {
                                    if mask.stencil {
                                        mask.stencil = false;
                                        for p in &mut mask.pixels { p[0] = 255 - p[0]; }
                                    }
                                    Some(mask)
                                }
                            }
                            _ => None,
                        };
                        let [a, b, c, d, e, f] = image.matrix;
                        let [xx, yx] = axis(a, b);
                        let [xy, yy] = axis(-c, -d);
                        let [tx, ty] = point(e + c, f + d);
                        bitmap.image(image, mask, [xx, yx, xy, yy, tx, ty], opt.limit, fill_alpha)?;
                    }
                    return Some(());
                }
                Draw::Operator(op, args, ctm) => (op, args, ctm),
                Draw::Glyph {
                    code,
                    family,
                    program,
                    matrix,
                    ctm,
                    mode,
                    ..
                } => {
                    if bitmap.knockout || fill_space <= 0 || stroke_space <= 0 { return None; }
                    if !opt.hide_text && !matches!(program, super::pdf_text_layout::Program::Type3(_)) && matches!(mode, 0 | 1 | 2 | 4 | 5 | 6 | 7) {
                        let outline = pdf_glyph::outline(
                            &mut faces,
                            family,
                            program,
                            code,
                            objects,
                            &mut bitmap.work,
                            |x, y| point(x * matrix[0] + y * matrix[2] + matrix[4], x * matrix[1] + y * matrix[3] + matrix[5]),
                        )?;
                        if mode >= 4 {
                            if text_clip.is_none() {
                                let count = w.checked_mul(h)?;
                                bitmap.work = bitmap.work.checked_sub(count)?;
                                text_clip = Some(vec![0; count]);
                            }
                            bitmap.union_path(text_clip.as_mut()?, &outline, false)?;
                        }
                        if visible && matches!(mode, 0 | 2 | 4 | 6) {
                            bitmap.paint(&outline, fill, process_paint.fill.map(|v| (v, process_paint.fill_overprint && process_paint.mode_one)), fill_alpha, false, opt.text_aa, true)?;
                        }
                        if visible && matches!(mode, 1 | 2 | 5 | 6) {
                            let [a, b] = axis(ctm[0], ctm[1]);
                            let [c, d] = axis(ctm[2], ctm[3]);
                            let outline = pdf_text_stroke::outline(&outline, &style, [a, b, c, d], &mut bitmap.work)?;
                            bitmap.paint(&outline, stroke, process_paint.stroke.map(|v| (v, process_paint.stroke_overprint && process_paint.mode_one)), stroke_alpha, false, opt.text_aa, false)?;
                        }
                    }
                    return Some(());
                }
            };
            let n = |i: usize| args.get(i)?.poppler_number();
            let pt = |x, y| point(x * ctm[0] + y * ctm[2] + ctm[4], x * ctm[1] + y * ctm[3] + ctm[5]);
            match op {
                b"BDC" | b"BMC" => {
                    if marked.len() >= 100 { return None; }
                    let layer = if op == b"BDC" && args.first().and_then(Value::word) == Some(b"/OC") {
                        args.get(1).and_then(Value::reference).and_then(|id| layers.get(&id)).copied().unwrap_or(true)
                    } else { true };
                    marked.push(visible && layer);
                }
                b"EMC" if marked.len() > marked_floor => { marked.pop(); }
                b"BT" => {
                    if text_clip.is_some() { return None; }
                }
                b"ET" => {
                    if let Some(mut mask) = text_clip.take() {
                        bitmap.work = bitmap.work.checked_sub(mask.len())?;
                        if let Some(prior) = &bitmap.path_clip {
                            for (pixel, old) in mask.iter_mut().zip(prior.iter()) { *pixel &= old; }
                        }
                        bitmap.path_clip = Some(std::sync::Arc::new(mask));
                    }
                }
                b"q" => {
                    if stack.len() >= 256 {
                        return None;
                    }
                    bitmap.work = bitmap.work.checked_sub(style.dash.len())?;
                    stack.push((process_paint, pattern.clone(), fill, stroke, fill_space, stroke_space, fill_tint.clone(), stroke_tint.clone(), style.clone(), fill_alpha, stroke_alpha, bitmap.alpha_is_shape, bitmap.blend, bitmap.path_clip.clone(), bitmap.soft_mask.clone()));
                }
                b"Q" => {
                    if let Some(state) = stack.pop() {
                        (process_paint, pattern, fill, stroke, fill_space, stroke_space, fill_tint, stroke_tint, style, fill_alpha, stroke_alpha, bitmap.alpha_is_shape, bitmap.blend, bitmap.path_clip, bitmap.soft_mask) = state;
                    }
                }
                b"cs" | b"CS" => {
                    if let Value::Array(values) = args.first()?
                        && values.first()?.word()? == b"/Separation"
                    {
                        if values.len() != 4 { return None; }
                        let name = objects.resolve(&values[1].clone().into_owned())?;
                        let name = name.word()?.strip_prefix(b"/")?;
                        objects.tokens.reserve(name.len())?;
                        // Special colorants need their own painting/overprint semantics.
                        if matches!(super::super::pdf_string::name_bytes(name).as_slice(), b"None" | b"All") { return None; }
                        let components = match objects.resolve(&values[2].clone().into_owned())?.word()? {
                            b"/DeviceGray" => 1,
                            b"/DeviceRGB" => 3,
                            b"/DeviceCMYK" => 4,
                            _ => return None,
                        };
                        let mut nodes = 1024;
                        let function = pdf_shading::Function::read(objects, &values[3].clone().into_owned(), components, 0, &mut nodes)?;
                        bitmap.work = bitmap.work.checked_sub(1024 - nodes)?;
                        let tint = std::rc::Rc::new(Separation { components, function });
                        let (color, ink) = tint.color(1., &mut bitmap.work)?;
                        if op == b"cs" {
                            pattern = None;
                            (fill_space, fill, fill_tint, process_paint.fill) = (1, color, Some(tint), ink);
                        } else {
                            (stroke_space, stroke, stroke_tint, process_paint.stroke) = (1, color, Some(tint), ink);
                        }
                        return Some(());
                    }
                    let space = if let Value::Array(values) = args.first()? {
                        if values.len() != 2 || values[0].word()? != b"/Pattern" { return None; }
                        match values[1].word()? {
                            b"/DeviceGray" => -1,
                            b"/DeviceRGB" => -3,
                            b"/DeviceCMYK" => -4,
                            _ => return None,
                        }
                    } else { match args.first()?.word()? {
                        b"/Pattern" => 0,
                        b"/DeviceGray" => 1,
                        b"/DeviceRGB" => 3,
                        b"/DeviceCMYK" => 4,
                        _ => return Some(()),
                    }};
                    let color = if space == 4 { device_cmyk([0., 0., 0., 1.]) } else { [0.; 3] };
                    if op == b"cs" {
                        pattern = None;
                        fill_tint = None;
                        (fill_space, fill) = (space, color);
                        process_paint.fill = (space == 4).then_some([0., 0., 0., 1.]);
                    } else {
                        stroke_tint = None;
                        (stroke_space, stroke) = (space, color);
                        process_paint.stroke = (space == 4).then_some([0., 0., 0., 1.]);
                    }
                }
                b"rg" | b"RG" | b"g" | b"G" | b"k" | b"K" | b"sc" | b"SC" | b"scn" | b"SCN" => {
                    let lower = op[0].is_ascii_lowercase();
                    if matches!(op, b"sc" | b"SC" | b"scn" | b"SCN")
                        && let Some(tint) = if lower { &fill_tint } else { &stroke_tint }
                    {
                        if args.len() != 1 { return None; }
                        let (color, ink) = tint.color(n(0)?, &mut bitmap.work)?;
                        if lower { (fill, process_paint.fill) = (color, ink); }
                        else { (stroke, process_paint.stroke) = (color, ink); }
                        return Some(());
                    }
                    let space = match op {
                        b"g" | b"G" => 1,
                        b"rg" | b"RG" => 3,
                        b"k" | b"K" => 4,
                        _ => if lower { fill_space } else { stroke_space },
                    };
                    if space == 0 {
                        return (matches!(op, b"scn" | b"SCN") && args.len() == 1
                            && args[0].word()?.starts_with(b"/")).then_some(());
                    }
                    if space < 0 {
                        if !matches!(op, b"scn" | b"SCN") || args.len() != (-space) as usize + 1
                            || !args.last()?.word()?.starts_with(b"/") { return None; }
                        let color = match -space {
                            1 => [n(0)?; 3],
                            3 => [n(0)?, n(1)?, n(2)?],
                            4 => device_cmyk([n(0)?, n(1)?, n(2)?, n(3)?]),
                            _ => return None,
                        };
                        if lower { fill = color; } else { stroke = color; }
                        return Some(());
                    }
                    let component = |i| if opt.backend == RasterBackend::Splash { n(i) } else { cairo_component(args.get(i)?) };
                    let ink = if space == 4 { Some([n(0)?, n(1)?, n(2)?, n(3)?]) } else { None };
                    let c = match space {
                        4 => device_cmyk([n(0)?, n(1)?, n(2)?, n(3)?]),
                        3 => [component(0)?, component(1)?, component(2)?],
                        _ => [component(0)?; 3],
                    };
                    if lower {
                        pattern = None;
                        fill_tint = None;
                        (fill_space, fill) = (space, c);
                        process_paint.fill = ink;
                    } else {
                        stroke_tint = None;
                        (stroke_space, stroke) = (space, c);
                        process_paint.stroke = ink;
                    }
                }
                b"w" => style.width = n(0)?,
                b"J" => style.cap = n(0)? as i32,
                b"j" => style.join = n(0)? as i32,
                b"M" => style.miter = n(0)?,
                b"d" => style.set_dash(args, &mut bitmap.work)?,
                b"re" => {
                    let (x, y, w, h) = (n(0)?, n(1)?, n(2)?, n(3)?);
                    paths.push(vec![
                        pt(x, y),
                        pt(x + w, y),
                        pt(x + w, y + h),
                        pt(x, y + h),
                        pt(x, y),
                    ]);
                }
                b"m" => paths.push(vec![pt(n(0)?, n(1)?)]),
                b"l" => paths.last_mut()?.push(pt(n(0)?, n(1)?)),
                b"c" | b"v" | b"y" => {
                    let path = paths.last_mut()?;
                    let start = *path.last()?;
                    let (a, b, end) = match op {
                        b"c" => (pt(n(0)?, n(1)?), pt(n(2)?, n(3)?), pt(n(4)?, n(5)?)),
                        b"v" => (start, pt(n(0)?, n(1)?), pt(n(2)?, n(3)?)),
                        _ => (pt(n(0)?, n(1)?), pt(n(2)?, n(3)?), pt(n(2)?, n(3)?)),
                    };
                    pdf_glyph::cubic(path, start, a, b, end, &mut bitmap.work)?;
                }
                b"h" => {
                    if let Some(path) = paths.last_mut() {
                        path.push(*path.first()?);
                    }
                }
                b"f" | b"F" | b"f*" | b"B" | b"B*" | b"b" | b"b*" | b"S" | b"s" => {
                    // Fill-and-stroke is one object, not two knockout shapes.
                    if bitmap.knockout && (fill_space <= 0 || matches!(op, b"B" | b"B*" | b"b" | b"b*")) { return None; }
                    if matches!(op, b"s" | b"b" | b"b*") && let Some(path) = paths.last_mut() {
                        path.push(*path.first()?);
                    }
                    if visible && op != b"S" && op != b"s" {
                        if fill_space <= 0 {
                            let [a,b] = axis(1.,0.);
                            let [c,d] = axis(0.,1.);
                            pattern.as_ref()?.paint(&mut bitmap, &paths, op.ends_with(b"*"), super::concat(pattern_base, [a,b,c,d,tx,ty]), fill_alpha, objects)?;
                        } else {
                            let adjusted = if opt.backend == RasterBackend::Splash { subpixel_fill_rectangle(&paths) } else { None };
                            bitmap.paint(adjusted.as_deref().unwrap_or(&paths), fill, process_paint.fill.map(|v| (v, process_paint.fill_overprint && process_paint.mode_one)), fill_alpha, op.ends_with(b"*"), opt.antialias, true)?;
                        }
                    }
                    if visible && !matches!(op, b"f" | b"F" | b"f*") {
                        if stroke_space <= 0 { return None; }
                        let [xx, yx] = axis(ctm[0], ctm[1]);
                        let [xy, yy] = axis(ctm[2], ctm[3]);
                        let outlines = style.outlines(&paths, [xx, yx, xy, yy], opt.backend == RasterBackend::Cairo, &mut bitmap.work)?;
                        // Shape mode snaps a thin rectangular stroke to device pixels.
                        // Keep other outlines on the existing stroke path, including
                        // thick strokes, diagonals, curves, and compound paths.
                        let adjusted = if opt.backend == RasterBackend::Splash
                            && opt.thin_line_mode == "shape" && style.width > 0.
                            && style.width * xx.hypot(xy) < 1.
                            && style.width * yx.hypot(yy) < 1.
                        { subpixel_fill_rectangle(&outlines) } else { None };
                        if bitmap.knockout && adjusted.is_some() { return None; }
                        // Splash truncates shape opacity to eight bits using the
                        // signed device x component of the stroke width.
                        let alpha = if adjusted.is_some() {
                            stroke_alpha * (style.width * xx * 255.).clamp(0., 255.).trunc() / 255.
                        } else { stroke_alpha };
                        bitmap.paint(adjusted.as_deref().unwrap_or(&outlines), stroke, process_paint.stroke.map(|v| (v, process_paint.stroke_overprint && process_paint.mode_one)), alpha, false, opt.antialias, xy == 0. && yx == 0.)?;
                    }
                }
                b"n" => {}
                b"W" | b"W*" => {
                    if !args.is_empty() { return None; }
                    pending_clip = Some(op == b"W*");
                }
                _ => {}
            }
            // W/W* defer the intersection until the path-ending operator has
            // painted using the previous clip. Paths are not part of q/Q state.
            if matches!(op, b"n" | b"f" | b"F" | b"f*" | b"B" | b"B*" | b"b" | b"b*" | b"S" | b"s") {
                if let Some(even) = pending_clip.take() {
                    bitmap.intersect_path(&paths, even)?;
                }
                paths.clear();
            }
            Some(())
        })?;
        if pending_clip.is_some() || text_clip.is_some() { return None; }
        let mut pixels = bitmap.pixels;
        // A signed slice can include space outside the page. Keep that padding
        // clear even when content paints beyond the MediaBox or CropBox.
        if left < 0. || top < 0. {
            for (y, row) in pixels.chunks_exact_mut(w).enumerate() {
                let padding = if (y as f64) < -top { w } else { ((-left).max(0.) as usize).min(w) };
                row[..padding].fill([0; 4]);
            }
        }
        if bitmap.white_background {
            for p in &mut pixels { over_white(p, bitmap.backend); }
        }
        // Encoders need physical DPI, not pixels per PDF coordinate unit.
        let dpi = dpi.map(|v| v / user_unit);
        let retain = |output: Option<Vec<u8>>| {
            let output = output?;
            self.objects.tokens.reserve(output.capacity())?;
            Some(output)
        };
        if let Some((compression, dither)) = opt.tiff {
            return retain(crate::commands::archive::tiff::encode(&pixels, w, dpi, if opt.transparent { "rgba" } else { opt.color }, compression, dither, opt.limit));
        }
        if let Some((quality, color, progressive, optimize)) = opt.jpeg {
            use crate::commands::archive::jpeg;
            if opt.color != "rgb" {
                for p in &mut pixels {
                    let lum = (0.299 * f64::from(p[0]) + 0.587 * f64::from(p[1]) + 0.114 * f64::from(p[2])).round() as u8;
                    p[..3].fill(if opt.color == "mono" { if lum < 128 { 0 } else { 255 } } else { lum });
                }
            }
            return retain(jpeg::encode(jpeg::Input::Page {
                width: w, height: h, pixels: &pixels, quality, optimize,
                dpi: dpi.map(|v| v as u16), color, progressive,
            }, opt.limit).ok());
        }
        if matches!(opt.format, "PS" | "EPS") {
            return retain(postscript_page(w, h, &pixels, dpi, opt.format == "EPS", opt.paper, opt.limit));
        }
        let format = if opt.backend == RasterBackend::Cairo && opt.format == "PNG" && !opt.transparent {
            match opt.color {
                "gray" => "PNG8",
                "mono" => "PNG1",
                _ => opt.format,
            }
        } else {
            opt.format
        };
        if opt.backend == RasterBackend::Splash && opt.format == "PNG" && opt.color == "mono" {
            // Poppler's 4x4 dispersed screen preserves gray coverage in Splash
            // monochrome PNGs. Cairo retains its separate threshold encoding.
            const THRESHOLDS: [u8; 16] = [
                17, 255, 34, 204,
                153, 85, 170, 102,
                51, 221, 1, 238,
                187, 119, 136, 68,
            ];
            for (i, p) in pixels.iter_mut().enumerate() {
                let lum = (0.299 * f64::from(p[0]) + 0.587 * f64::from(p[1]) + 0.114 * f64::from(p[2])).round() as u8;
                let threshold = THRESHOLDS[((i / w) & 3) * 4 + ((i % w) & 3)];
                p[..3].fill(if lum < threshold { 0 } else { 255 });
            }
        }
        retain(encode(w, h, &pixels, format, opt.color, (opt.format == "PNG").then_some(dpi)))
    }
}

#[cfg(test)]
mod postscript_tests {
    use super::postscript_page;

    #[test]
    fn rgb_payload_and_page_size_fit_the_exact_output_budget() {
        for eps in [false, true] {
            let pixels = [[240, 120, 40, 255], [0, 1, 2, 255]];
            let bytes = postscript_page(2, 1, &pixels, [144., 72.], eps, None, 4096).unwrap();
            let text = std::str::from_utf8(&bytes).unwrap();
            assert!(text.contains("1 1 scale\n2 1 8 [2 0 0 -1 0 1]"));
            assert_eq!(text.contains("setpagedevice"), !eps);
            assert!(text.ends_with("f07828000102\ngrestore\nshowpage\n"));
            assert_eq!(postscript_page(2, 1, &pixels, [144., 72.], eps, None, bytes.len()).unwrap(), bytes);
            assert!(postscript_page(2, 1, &pixels, [144., 72.], eps, None, bytes.len() - 1).is_none());
        }
    }
}
