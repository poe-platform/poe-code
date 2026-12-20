//! Bounded colored and uncolored tiling cells with path painting.
use super::super::{ID, Matrix, ObjectId, Objects, Value, concat};
use super::{Bitmap, Point};
use crate::commands::archive::pdf_reader::Cursor;

pub(super) struct Fill {
    pub(super) paths: Vec<Vec<Point>>,
    pub(super) color: [f64; 3],
    pub(super) even: bool,
}

pub(super) struct Pattern {
    pub(super) bbox: [f64; 4],
    pub(super) step: [f64; 2],
    pub(super) matrix: Matrix,
    pub(super) fills: Vec<Fill>,
}

fn point([a, b, c, d, e, f]: Matrix, [x, y]: Point) -> Point {
    [a * x + c * y + e, b * x + d * y + f]
}

impl Pattern {
    pub(super) fn read<'a>(
        objects: &mut Objects<'a>,
        id: ObjectId,
        inherited: Option<[f64; 3]>,
        page: Matrix,
    ) -> Option<Self> {
        let (dict, _) = objects.object(id)?;
        let number = |objects: &mut Objects<'a>, key| objects.resolve(dict.get(key)?)?.number();
        if number(objects, b"PatternType")? != 1.
            || number(objects, b"PaintType")? != if inherited.is_some() { 2. } else { 1. }
            || !matches!(number(objects, b"TilingType")?, 1. | 2. | 3.)
        {
            return None;
        }
        let array = |objects: &mut Objects<'a>, key, output: &mut [f64]| {
            let Value::Array(values) = objects.resolve(dict.get(key)?)? else {
                return None;
            };
            if values.len() != output.len() {
                return None;
            }
            for (slot, value) in output.iter_mut().zip(values) {
                *slot = objects.resolve(&value)?.number()?;
                if !slot.is_finite() {
                    return None;
                }
            }
            Some(())
        };
        let mut bbox = [0.; 4];
        array(objects, b"BBox", &mut bbox)?;
        if bbox[2] <= bbox[0] || bbox[3] <= bbox[1] {
            return None;
        }
        let step = [number(objects, b"XStep")?, number(objects, b"YStep")?];
        if step.iter().any(|v| !v.is_finite() || v.abs() < 1e-6) {
            return None;
        }
        let mut matrix = ID;
        if dict.get(b"Matrix").is_some() {
            array(objects, b"Matrix", &mut matrix)?;
        }
        let [a, b, c, d, _, _] = concat(matrix, page);
        let scale = a.hypot(b).hypot(c.hypot(d)).max(1.);
        if !scale.is_finite() {
            return None;
        }
        let bytes = objects.decoded_stream(id)?;
        let mut cursor = Cursor(&bytes);
        let mut args = Vec::new();
        let mut paths = Vec::new();
        let mut fills = Vec::new();
        let (mut ctm, mut color) = (ID, inherited.unwrap_or([0.; 3]));
        let mut stroke = inherited.unwrap_or([0.; 3]);
        let mut style = super::pdf_stroke::Stroke::default();
        let mut stack = Vec::new();
        loop {
            cursor.skip();
            if cursor.0.is_empty() {
                break;
            }
            let value = cursor.value(0, &mut objects.tokens, false)?;
            if let Some(n) = value.poppler_number() {
                if !n.is_finite() || args.len() == 6 {
                    return None;
                }
                args.push(n);
                continue;
            }
            let op = value.word()?;
            let count = match op {
                b"q" | b"Q" | b"f" | b"F" | b"f*" | b"n" | b"h" | b"S" | b"s" | b"B" | b"B*"
                | b"b" | b"b*" => 0,
                b"m" | b"l" => 2,
                b"g" | b"G" | b"w" | b"J" | b"j" | b"M" => 1,
                b"rg" | b"RG" => 3,
                b"k" | b"K" | b"re" | b"v" | b"y" => 4,
                b"cm" | b"c" => 6,
                _ => return None,
            };
            if args.len() != count
                || inherited.is_some() && matches!(op, b"g" | b"rg" | b"k" | b"G" | b"RG" | b"K")
            {
                return None;
            }
            match op {
                b"q" => {
                    if stack.len() == 256 {
                        return None;
                    }
                    stack.push((ctm, color, stroke, style.clone()));
                }
                b"Q" => (ctm, color, stroke, style) = stack.pop()?,
                b"cm" => {
                    ctm = concat(args[..].try_into().ok()?, ctm);
                    if !ctm.iter().all(|v| v.is_finite()) {
                        return None;
                    }
                }
                b"G" => stroke = [args[0]; 3],
                b"RG" => stroke = args[..].try_into().ok()?,
                b"K" => stroke = super::device_cmyk(args[..].try_into().ok()?),
                b"w" => style.width = args[0],
                b"J" => style.cap = args[0] as i32,
                b"j" => style.join = args[0] as i32,
                b"M" => style.miter = args[0],
                b"g" => color = [args[0]; 3],
                b"rg" => color = args[..].try_into().ok()?,
                b"k" => color = super::device_cmyk(args[..].try_into().ok()?),
                b"re" => {
                    let (x, y, w, h) = (args[0], args[1], args[2], args[3]);
                    objects.tokens.reserve(320)?;
                    let rect =
                        [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(|p| point(ctm, p));
                    if !rect.iter().flatten().all(|v| v.is_finite()) {
                        return None;
                    }
                    let mut path = rect.to_vec();
                    path.push(rect[0]);
                    paths.push(path);
                }
                b"m" | b"l" => {
                    objects.tokens.reserve(64)?;
                    let p = point(ctm, [args[0], args[1]]);
                    if !p.iter().all(|v| v.is_finite()) {
                        return None;
                    }
                    if op == b"m" {
                        paths.push(vec![p]);
                    } else {
                        paths.last_mut()?.push(p);
                    }
                }
                b"h" => {
                    objects.tokens.reserve(64)?;
                    let path = paths.last_mut()?;
                    path.push(*path.first()?);
                }
                b"c" | b"v" | b"y" => {
                    let path = paths.last_mut()?;
                    let start = *path.last()?;
                    let pt = |i| point(ctm, [args[i], args[i + 1]]);
                    let (a, b, end) = match op {
                        b"c" => (pt(0), pt(2), pt(4)),
                        b"v" => (start, pt(0), pt(2)),
                        _ => (pt(0), pt(2), pt(2)),
                    };
                    if ![a, b, end].iter().flatten().all(|v| v.is_finite()) {
                        return None;
                    }
                    // Bound subdivision by both remaining parser work and memory.
                    // Each consumed token retains 256 bytes; points need 64 more.
                    let memory = objects.tokens.memory.clone();
                    let initial = memory.as_ref().map_or(objects.tokens.remaining, |m| {
                        objects.tokens.remaining.min(m.remaining_bytes() / 320)
                    });
                    let mut work = initial;
                    let scratch = initial.checked_mul(64)?;
                    let _scratch = memory
                        .as_ref()
                        .map(|m| m.reserve_temporary(scratch))
                        .transpose()
                        .ok()?;
                    let before = path.len();
                    // Flatten at device resolution, including the pattern matrix.
                    let scaled = |p: Point| p.map(|v| v * scale);
                    let controls = [start, a, b, end].map(scaled);
                    if !controls.iter().flatten().all(|v| v.is_finite()) {
                        return None;
                    }
                    super::pdf_glyph::cubic(
                        path,
                        controls[0],
                        controls[1],
                        controls[2],
                        controls[3],
                        &mut work,
                    )?;
                    for p in &mut path[before..] {
                        *p = p.map(|v| v / scale);
                    }
                    objects.tokens.consume(initial - work)?;
                    objects
                        .tokens
                        .reserve((path.len() - before).checked_mul(64)?)?;
                }
                b"n" => paths.clear(),
                _ => {
                    if matches!(op, b"s" | b"b" | b"b*")
                        && let Some(path) = paths.last_mut()
                    {
                        objects.tokens.reserve(64)?;
                        path.push(*path.first()?);
                    }
                    let outline = if matches!(op, b"S" | b"s" | b"B" | b"B*" | b"b" | b"b*") {
                        // Device hairlines have no fixed vector-space width.
                        if style.width <= 0. {
                            return None;
                        }
                        // Stroke tessellation allocates at most one contour per
                        // work item. Admit scratch before constructing it.
                        let memory = objects.tokens.memory.clone();
                        let initial = memory.as_ref().map_or(objects.tokens.remaining, |m| {
                            objects.tokens.remaining.min(m.remaining_bytes() / 512)
                        });
                        let mut work = initial;
                        let scratch = initial.checked_mul(128)?;
                        let _scratch = memory
                            .as_ref()
                            .map(|m| m.reserve_temporary(scratch))
                            .transpose()
                            .ok()?;
                        let output = style.outlines(
                            &paths,
                            [ctm[0], ctm[1], ctm[2], ctm[3]],
                            false,
                            &mut work,
                        )?;
                        objects.tokens.consume(initial - work)?;
                        let points = output
                            .iter()
                            .try_fold(0usize, |n, path| n.checked_add(path.len()))?;
                        objects.tokens.reserve(points.checked_mul(64)?)?;
                        Some(output)
                    } else {
                        None
                    };
                    if !matches!(op, b"S" | b"s") {
                        objects.tokens.reserve(std::mem::size_of::<Fill>() * 2)?;
                        fills.push(Fill {
                            paths: std::mem::take(&mut paths),
                            color,
                            even: op.ends_with(b"*"),
                        });
                    } else {
                        paths.clear();
                    }
                    if let Some(paths) = outline {
                        objects.tokens.reserve(std::mem::size_of::<Fill>() * 2)?;
                        fills.push(Fill {
                            paths,
                            color: stroke,
                            even: false,
                        });
                    }
                }
            }
            args.clear();
        }
        if !args.is_empty() || !stack.is_empty() || !paths.is_empty() {
            return None;
        }
        Some(Self {
            bbox,
            step,
            matrix,
            fills,
        })
    }

    pub(super) fn paint(
        &self,
        bitmap: &mut Bitmap,
        paths: &[Vec<Point>],
        even: bool,
        page: Matrix,
        opacity: f64,
        objects: &mut Objects<'_>,
    ) -> Option<()> {
        let matrix = concat(self.matrix, page);
        let [a, b, c, d, e, f] = matrix;
        let det = a * d - b * c;
        if !det.is_finite() || det == 0. {
            return None;
        }
        let inverse = [
            d / det,
            -b / det,
            -c / det,
            a / det,
            (c * f - d * e) / det,
            (b * e - a * f) / det,
        ];
        let mut lo = [f64::INFINITY; 2];
        let mut hi = [f64::NEG_INFINITY; 2];
        // Restrict the tile range to the painted path and the output viewport.
        let mut device_lo = [bitmap.w as f64, bitmap.h as f64];
        let mut device_hi = [0f64; 2];
        for p in paths.iter().flatten() {
            if !p.iter().all(|v| v.is_finite()) {
                return None;
            }
            for i in 0..2 {
                device_lo[i] = device_lo[i].min(p[i]);
                device_hi[i] = device_hi[i].max(p[i]);
            }
        }
        for i in 0..2 {
            device_lo[i] = device_lo[i].max(0.);
            device_hi[i] = device_hi[i].min([bitmap.w, bitmap.h][i] as f64);
            if device_hi[i] <= device_lo[i] {
                return Some(());
            }
        }
        for p in [
            [device_lo[0], device_lo[1]],
            [device_hi[0], device_lo[1]],
            [device_hi[0], device_hi[1]],
            [device_lo[0], device_hi[1]],
        ] {
            let p = point(inverse, p);
            for i in 0..2 {
                lo[i] = lo[i].min(p[i]);
                hi[i] = hi[i].max(p[i]);
            }
        }
        let mut ranges = [0i64..0, 0i64..0];
        for i in 0..2 {
            let u = (lo[i] - self.bbox[i + 2]) / self.step[i];
            let v = (hi[i] - self.bbox[i]) / self.step[i];
            let start = u.min(v).floor();
            let end = u.max(v).ceil();
            if !start.is_finite() || !end.is_finite() || start.abs() > 1e9 || end.abs() > 1e9 {
                return None;
            }
            ranges[i] = start as i64..end as i64;
        }
        let tiles = (ranges[0].end - ranges[0].start) as usize;
        let tiles = tiles.checked_mul((ranges[1].end - ranges[1].start) as usize)?;
        // Charge even blank/offscreen cells before iteration. Dense steps cannot
        // evade the shared work limit by producing no visible pixels.
        bitmap.work = bitmap.work.checked_sub(tiles.checked_mul(256)?)?;
        let points = self.fills.iter().try_fold(0usize, |n, fill| {
            fill.paths
                .iter()
                .try_fold(n, |n, path| n.checked_add(path.len()))
        })?;
        bitmap.work = bitmap.work.checked_sub(
            tiles.checked_mul(points.checked_mul(16)?.checked_add(self.fills.len())?)?,
        )?;
        let memory = objects.tokens.memory.clone();
        let scratch = bitmap
            .w
            .checked_mul(bitmap.h)?
            .checked_mul(2)?
            .checked_add(points.checked_mul(128)?)?;
        let _reservation = memory
            .as_ref()
            .map(|m| m.reserve_temporary(scratch))
            .transpose()
            .ok()?;
        let prior = bitmap.path_clip.clone();
        bitmap.intersect_path(paths, even)?;
        for y in ranges[1].clone() {
            for x in ranges[0].clone() {
                let mut tile = matrix;
                let offset = point(matrix, [x as f64 * self.step[0], y as f64 * self.step[1]]);
                tile[4] = offset[0];
                tile[5] = offset[1];
                let [x0, y0, x1, y1] = self.bbox;
                bitmap
                    .form_clips
                    .push([[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(|p| point(tile, p)));
                for fill in &self.fills {
                    let transformed: Vec<Vec<Point>> = fill
                        .paths
                        .iter()
                        .map(|path| path.iter().map(|&p| point(tile, p)).collect())
                        .collect();
                    bitmap.paint(
                        &transformed,
                        fill.color,
                        None,
                        opacity,
                        fill.even,
                        bitmap.clip_antialias,
                        false,
                    )?;
                }
                bitmap.form_clips.pop()?;
            }
        }
        bitmap.path_clip = prior;
        Some(())
    }
}
