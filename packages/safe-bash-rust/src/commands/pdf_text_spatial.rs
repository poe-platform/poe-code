// Word geometry and crop selection for pdftotext's spatial output.
use super::{PageSource, Value, attribute, concat, media_box, pdf_text_layout::Draw};
use crate::commands::archive::html_escape_str;

type Rect = [f64; 4];
fn union(a: Rect, b: Rect) -> Rect {
    [
        a[0].min(b[0]),
        a[1].min(b[1]),
        a[2].max(b[2]),
        a[3].max(b[3]),
    ]
}

fn oriented_bounds([x0, y0, x1, y1]: Rect, [ux, uy]: [f64; 2]) -> Rect {
    [
        (ux * x0).min(ux * x1) + (uy * y0).min(uy * y1),
        (-uy * x0).min(-uy * x1) + (ux * y0).min(ux * y1),
        (ux * x0).max(ux * x1) + (uy * y0).max(uy * y1),
        (-uy * x0).max(-uy * x1) + (ux * y0).max(ux * y1),
    ]
}

fn continues_flow(previous: &Line, next: &Line, bounds: Rect) -> bool {
    let before = oriented_bounds(previous.bounds, previous.axis);
    let after = oriented_bounds(bounds, previous.axis);
    previous.axis[0] * next.axis[0] + previous.axis[1] * next.axis[1] > 0.85
        && next.size <= previous.size && after[3] < before[3]
        && before[1] - after[3] <= 2.5 * previous.size
        && after[0] <= before[2] && after[2] >= before[0]
}

pub(in crate::commands::archive) struct TextOptions {
    pub resolution: f64,
    pub crop: [Option<f64>; 4],
    pub cropbox: bool,
    pub spatial: bool,
    pub raw: bool,
    pub layout: bool,
    pub fixed_pitch: Option<f64>,
    pub colspacing: f64,
    pub nodiag: bool,
    pub limit: usize,
}
#[derive(PartialEq)]
struct Glyph {
    text: String,
    bounds: Rect,
    size: f64,
    baseline: f64,
    axis: [f64; 2],
    along: f64,
    normal: f64,
    projected_normal: f64,
    advance: f64,
    diagonal: bool,
    reversed: bool,
}
// Keep span identity, not replacement equality: adjacent equal replacements
// still represent distinct content. The outermost replacement owns nested spans.
fn end_marked_content(marked: &mut Vec<Option<(usize, String)>>, glyphs: &mut Vec<Glyph>) {
    let Some(Some((start, text))) = marked.pop() else { return; };
    if marked.iter().any(Option::is_some) { return; }
    if text.is_empty() {
        glyphs.truncate(start);
    } else if start < glyphs.len() {
        let mut bounds = glyphs[start].bounds;
        let mut end = glyphs[start].along + glyphs[start].advance;
        for glyph in glyphs.drain(start + 1..) {
            bounds = union(bounds, glyph.bounds);
            end = end.max(glyph.along + glyph.advance);
        }
        let first = &mut glyphs[start];
        first.text = text;
        first.bounds = bounds;
        first.advance = end - first.along;
    }
}

struct Word {
    text: String,
    bounds: Rect,
}
struct Line {
    words: Vec<Word>,
    bounds: Rect,
    baseline: f64,
    normal: f64,
    axis: [f64; 2],
    size: f64,
}
struct Block {
    lines: Vec<Line>,
    bounds: Rect,
}
pub(in crate::commands::archive) struct TextPage {
    pub width: f64,
    pub height: f64,
    display_height: f64,
    logical: bool,
    fixed_pitch: Option<f64>,
    blocks: Vec<Block>,
}

// Partition local whitespace before reading columns. A page midpoint cannot
// distinguish a footer below columns from another paragraph in the left one.
fn logical_lines(lines: Vec<Line>, mut work: usize) -> Option<Vec<Line>> {
    let mut output = Vec::with_capacity(lines.len());
    let mut pending = vec![lines];
    while let Some(mut lines) = pending.pop() {
        if lines.len() < 2 { output.extend(lines); continue; }
        work = work.checked_sub(lines.len())?;
        // Every suffix of overlapping consecutive extents is connected too.
        // Ordinary prose therefore needs one pass, without peeling each row.
        if lines.windows(2).all(|pair| pair[0].bounds[2].min(pair[1].bounds[2])
            > pair[0].bounds[0].max(pair[1].bounds[0])) {
            output.extend(lines); continue;
        }
        // Charge scans and sorting before partitioning. Pathological geometry
        // uses the extraction limit to cap geometry work independently of storage.
        work = work.checked_sub(lines.len().checked_mul(8 + lines.len().ilog2() as usize)?)?;
        let mut bottom = lines[0].bounds[1];
        let mut bottom_size = lines[0].size;
        let mut band = None;
        for (index, line) in lines.iter().enumerate().skip(1) {
            if band.is_none() && line.bounds[3] < bottom - bottom_size * 2.5 {
                band = Some((index, bottom, bottom_size));
            }
            if line.bounds[1] < bottom { bottom = line.bounds[1]; bottom_size = line.size; }
        }
        let mut extents: Vec<_> = lines.iter().map(|line| (line.bounds[0], line.bounds[2])).collect();
        extents.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut edge = extents[0].1;
        let mut gutter = (edge, edge);
        for &(left, right) in &extents[1..] {
            if left - edge > gutter.1 - gutter.0 { gutter = (edge, left); }
            edge = edge.max(right);
        }
        if let Some((index, top, size)) = band {
            let mut ends = [false; 2];
            for line in &lines[..index] {
                if line.bounds[1] <= top + size * 2.5 {
                    ends[usize::from(line.bounds[0] >= gutter.1)] = true;
                }
            }
            if gutter.0 == gutter.1 || ends == [true, true] {
                let after = lines.split_off(index);
                pending.push(after); pending.push(lines); continue;
            }
        }
        let mut numbers = 0;
        let mut numeric_lines = Vec::with_capacity(lines.len());
        for line in &lines {
            let mut numeric = true;
            for word in &line.words {
                work = work.checked_sub(word.text.len())?;
                if !word.text.chars().all(|c| "0123456789.,%+-− \t".contains(c)) {
                    numeric = false; break;
                }
            }
            numbers += usize::from(numeric);
            numeric_lines.push(numeric);
        }
        let table = numbers >= 2 && numbers * 3 >= lines.len();
        if gutter.1 > gutter.0 && !table {
            let mut connected = false;
            'connection: for (index, line) in lines.iter().enumerate() {
                for next in &lines[index + 1..] {
                    work = work.checked_sub(1)?;
                    if line.baseline - next.baseline > line.size * 1.5 { break; }
                    if line.baseline - next.baseline > 4.
                        && line.bounds[2].min(next.bounds[2]) > line.bounds[0].max(next.bounds[0]) {
                        connected = true; break 'connection;
                    }
                }
            }
            let mut top = [f64::NEG_INFINITY; 2];
            let mut bottom = [f64::INFINITY; 2];
            for line in &lines {
                let side = usize::from(line.bounds[0] >= gutter.1);
                top[side] = top[side].max(line.baseline);
                bottom[side] = bottom[side].min(line.baseline);
            }
            if connected && bottom[0].max(bottom[1]) <= top[0].min(top[1]) + 4. {
                let (left, right) = lines.into_iter().partition(|line| line.bounds[0] < gutter.1);
                pending.push(right); pending.push(left); continue;
            }
        }
        if gutter.0 == gutter.1 && !table {
            // Oversized lines can hide a later band; preserve row-by-row
            // partitioning when lower bounds are not ordered down the page.
            if lines.windows(2).any(|pair| pair[0].bounds[1] < pair[1].bounds[1]) {
                if let Some(index) = lines.iter().position(|line| (lines[0].baseline - line.baseline).abs() > 4.) {
                    let after = lines.split_off(index);
                    output.extend(lines); pending.push(after); continue;
                }
            }
            // Find the first row whose suffix exposes a gutter. Peeling every
            // preceding row separately repeatedly sorts ordinary prose above
            // a late inset or column, so collect suffix extents in one pass.
            let mut row_starts = vec![false; lines.len()];
            let mut baseline = lines[0].baseline;
            for (index, line) in lines.iter().enumerate().skip(1) {
                if (baseline - line.baseline).abs() > 4. {
                    row_starts[index] = true;
                    baseline = line.baseline;
                }
            }
            let mut spans: Vec<(f64, f64)> = Vec::new();
            let mut cut = None;
            let mut suffix_numbers = 0;
            for (index, line) in lines.iter().enumerate().rev() {
                let (mut left, mut right) = (line.bounds[0], line.bounds[2]);
                work = work.checked_sub(1 + (spans.len() + 1).ilog2() as usize)?;
                let start = spans.partition_point(|span| span.1 < left);
                work = work.checked_sub(spans.len() - start)?;
                let mut end = start;
                while end < spans.len() && spans[end].0 <= right {
                    left = left.min(spans[end].0);
                    right = right.max(spans[end].1);
                    end += 1;
                }
                spans.splice(start..end, [(left, right)]);
                suffix_numbers += usize::from(numeric_lines[index]);
                if row_starts[index] {
                    if spans.len() > 1 { cut = Some(index); }
                    else if suffix_numbers >= 2 && suffix_numbers * 3 >= lines.len() - index { cut = None; }
                }
            }
            if let Some(index) = cut {
                let after = lines.split_off(index);
                output.extend(lines);
                pending.push(after); continue;
            }
        }
        output.extend(lines);
    }
    Some(output)
}

impl PageSource<'_> {
    pub(in crate::commands::archive) fn spatial_text(
        &mut self,
        pno: usize,
        options: &TextOptions,
    ) -> Option<TextPage> {
        let page = self
            .objects
            .page_dict(*self.pages.get(pno.checked_sub(1)?)?, &self.tree)?;
        let media = media_box(&mut self.objects, &self.tree, &page);
        if !media.iter().all(|v| v.is_finite()) {
            return None;
        }
        let boxpt = if options.cropbox && options.spatial {
            attribute(
                &mut self.objects,
                &self.tree,
                &page,
                b"CropBox",
                |objects, value| {
                    let Value::Array(values) = value else {
                        return None;
                    };
                    let mut rect = [0.; 4];
                    for (i, out) in rect.iter_mut().enumerate() {
                        *out = objects.resolve(values.get(i)?)?.number()?;
                    }
                    Some(rect)
                },
            )
        } else {
            None
        };
        let [a, b, c, d] = boxpt.unwrap_or(media);
        if ![a, b, c, d].iter().all(|v| v.is_finite()) {
            return None;
        }
        let (x0, y0, x1, y1) = (a.min(c), b.min(d), a.max(c), b.max(d));
        let (reported_width, reported_height) = (x1 - x0, y1 - y0);
        let rotation = attribute(&mut self.objects, &self.tree, &page, b"Rotate", |_, v| v.number())
            .unwrap_or(0.).rem_euclid(360.);
        let page_transform = match rotation {
            90. => [0., -1., 1., 0., -y0, x1],
            180. => [-1., 0., 0., -1., x1, y1],
            270. => [0., 1., -1., 0., y1, -x0],
            _ => [1., 0., 0., 1., -x0, -y0],
        };
        let (width, height) = if matches!(rotation, 90. | 270.) {
            (reported_height, reported_width)
        } else {
            (reported_width, reported_height)
        };
        let transform_box = |[x0, y0, x1, y1]: Rect| {
            let [a, b, c, d, e, f] = page_transform;
            let (left, bottom) = (a * x0 + c * y0 + e, b * x0 + d * y0 + f);
            let (right, top) = (a * x1 + c * y1 + e, b * x1 + d * y1 + f);
            [left.min(right), bottom.min(top), left.max(right), bottom.max(top)]
        };
        let page_bounds = transform_box(media);
        let scale = options.resolution / 72.;
        let [x, y, w, h] = options.crop;
        let min_x = x.unwrap_or(0.) / scale;
        let max_y = height - y.unwrap_or(0.) / scale;
        let max_x = w.filter(|v| *v > 0.).map_or(width, |v| min_x + v / scale);
        let min_y = h.filter(|v| *v > 0.).map_or(0., |v| max_y - v / scale);
        let cropping = boxpt.is_some() || options.crop.iter().any(Option::is_some);
        let mut glyphs: Vec<Glyph> = Vec::new();
        let mut previous_letter: Option<([f64; 6], f64, usize)> = None;
        let (mut mask, mut forms) = (false, vec![]);
        let mut bytes = 0usize;
        let mut marked = Vec::new();
        let mut marked_floor = 0;
        self.draw_page(&page, true, false, |event, objects| {
            match &event {
                Draw::BeginForm(_, _, _, soft) => {
                    forms.push((mask, marked_floor));
                    marked_floor = marked.len();
                    mask |= soft.is_some();
                }
                Draw::EndForm => {
                    while marked.len() > marked_floor {
                        end_marked_content(&mut marked, &mut glyphs);
                    }
                    (mask, marked_floor) = forms.pop()?;
                }
                _ => {}
            }
            if mask {
                return Some(());
            }
            match &event {
                Draw::Operator(op @ (b"BDC" | b"BMC"), args, _) => {
                    let replacement = if *op == b"BDC" {
                        args.get(1).and_then(|v| objects.resolve(&v.clone().into_owned()))
                            .and_then(|v| v.get(b"ActualText").and_then(|v| objects.resolve(v)))
                            .and_then(|v| match v {
                                Value::String { bytes, .. } => Some(super::super::pdf_string::decode(&bytes)),
                                _ => None,
                            })
                    } else { None };
                    bytes = bytes.checked_add(std::mem::size_of::<Option<(usize, String)>>() + replacement.as_ref().map_or(0, String::len))?;
                    if bytes > options.limit { return None; }
                    objects.tokens.reserve(std::mem::size_of::<Option<(usize, String)>>().saturating_add(replacement.as_ref().map_or(0, String::len)).saturating_mul(2))?;
                    marked.push(replacement.map(|text| (glyphs.len(), text)));
                }
                Draw::Operator(b"EMC", _, _) if marked.len() > marked_floor => {
                    end_marked_content(&mut marked, &mut glyphs);
                }
                _ => {}
            }
            if let Draw::Glyph {
                code,
                unicode,
                program,
                text_bounds: bounds,
                size,
                matrix,
                ..
            } = event
            {
                let bounds = bounds?;
                if !bounds.iter().chain(matrix.iter()).all(|v| v.is_finite()) || !size.is_finite() {
                    return None;
                }
                let norm = matrix[0].hypot(matrix[1]);
                if norm == 0. {
                    return Some(());
                }
                let mut advance = bounds[2] - bounds[0];
                let reflected = matrix[0] * matrix[3] - matrix[1] * matrix[2] < 0.;
                // Draw carries unrotated font metrics. Orient them along the
                // text baseline before applying the page's displayed rotation.
                let bounds = if matrix[1] != 0. || matrix[0] < 0. {
                    let (ux, uy) = (matrix[0] / norm, matrix[1] / norm);
                    let sign = if reflected { -1. } else { 1. };
                    let descent = (bounds[1] - matrix[5]) * sign;
                    let ascent = (bounds[3] - matrix[5]) * sign;
                    let (x0, x1) = (matrix[4] - uy * descent, matrix[4] - uy * ascent);
                    let (y0, y1) = (matrix[5] + ux * descent, matrix[5] + ux * ascent);
                    [x0.min(x1) + (ux * advance).min(0.), y0.min(y1) + (uy * advance).min(0.),
                        x0.max(x1) + (ux * advance).max(0.), y0.max(y1) + (uy * advance).max(0.)]
                } else {
                    bounds
                };
                let mut bounds = transform_box(bounds);
                let mut matrix = concat(matrix, page_transform);
                let (ux, uy) = (matrix[0] / norm, matrix[1] / norm);
                let diagonal = ux.abs() > 0.1 && uy.abs() > 0.1;
                if options.nodiag && diagonal {
                    return Some(());
                }
                let (x, y) = (matrix[4], matrix[5]);
                let (ex, ey) = (x + ux * advance, y + uy * advance);
                if x.max(ex) < page_bounds[0]
                    || x.min(ex) > page_bounds[2]
                    || y.max(ey) < page_bounds[1]
                    || y.min(ey) > page_bounds[3]
                {
                    return Some(());
                }
                // Ordinary crops select each baseline advance, including either
                // edge. Spatial output retains its whole-word center contract.
                if !options.spatial && cropping
                    && (x.max(ex) < min_x || x.min(ex) > max_x
                        || y.max(ey) < min_y || y.min(ey) > max_y)
                {
                    return Some(());
                }
                let mut text = if let Some(value)=unicode {std::borrow::Cow::Borrowed(value)}
                    else if matches!(program,super::pdf_text_layout::Program::CidTrueType{..}) {return None;}
                    else {std::borrow::Cow::Owned(super::super::text(&[u8::try_from(code).ok()?]))};
                if !options.raw && diagonal && (text == " " || text == "\t") {
                    return Some(());
                }
                let previous = previous_letter.take();
                let mut baseline = y;
                if !marked.iter().any(Option::is_some) {
                    if text.chars().next().is_some_and(|c| c.len_utf8() == text.len()
                        && mcp_protocol_rust::unicode::general_category(c).starts_with('L')) {
                        previous_letter = Some((matrix, advance, glyphs.len()));
                    }
                    // Match TS/Poppler's geometric spacing-acute contract before
                    // projecting onto reading axes. Font mappings stay untouched.
                    if text == "\u{b4}" && let Some((base, width, index)) = previous {
                        let length = base[0].hypot(base[1]);
                        let (bx, by) = (base[0] / length, base[1] / length);
                        let offset = x * ux + y * uy - (base[4] * bx + base[5] * by);
                        let normal = -x * uy + y * ux - (-base[4] * by + base[5] * bx);
                        let letter = &glyphs[index];
                        if bx * ux + by * uy >= 0.999 && offset >= 0. && advance > 0.
                            && offset + advance <= width && normal.abs() <= letter.size.abs() * 0.1 {
                            text = std::borrow::Cow::Borrowed("\u{301}");
                            bounds = letter.bounds;
                            baseline = letter.baseline;
                            advance = width - offset;
                            matrix[4] += by * normal;
                            matrix[5] -= bx * normal;
                        }
                    }
                }
                let (x, y) = (matrix[4], matrix[5]);
                // Reflected text can advance against Poppler's reading axis.
                // Order from the glyph's other edge, preserving painted bounds.
                let reversed = reflected && !diagonal && (ux < -0.9 || uy.abs() > 0.9);
                let axis = if reversed {
                    [-ux, -uy]
                } else if diagonal {
                    if (matrix[0] * matrix[3]).abs() > (matrix[1] * matrix[2]).abs() {
                        [
                            if matrix[0] > 0. || matrix[3] < 0. {
                                1.
                            } else {
                                -1.
                            },
                            0.,
                        ]
                    } else {
                        [0., if matrix[2] < 0. { 1. } else { -1. }]
                    }
                } else {
                    [ux, uy]
                };
                bytes = bytes.checked_add(std::mem::size_of::<Glyph>() + text.len())?;
                if bytes > options.limit {
                    return None;
                }
                // Glyph collection and word/line/block construction coexist.
                // Retain their admissions in the caller's PDF operation scope.
                objects.tokens.reserve((std::mem::size_of::<Glyph>() + std::mem::size_of::<Word>()
                    + std::mem::size_of::<Line>() + std::mem::size_of::<Block>())
                    .saturating_mul(2).saturating_add(text.len().saturating_mul(4)))?;
                glyphs.push(Glyph {
                    text: text.into_owned(),
                    bounds,
                    size,
                    baseline,
                    axis,
                    along: x * axis[0] + y * axis[1] - if reversed { advance } else { 0. },
                    normal: (-x * uy + y * ux) * if reversed { -1. } else { 1. },
                    projected_normal: -x * axis[1] + y * axis[0],
                    advance: if reversed { advance } else { advance * (ux * axis[0] + uy * axis[1]) },
                    diagonal,
                    reversed,
                });
            }
            Some(())
        })?;
        while !marked.is_empty() {
            end_marked_content(&mut marked, &mut glyphs);
        }
        let same = |a: &Glyph, b: &Glyph| {
            let tolerance = a.size.max(b.size) * if a.diagonal || b.diagonal { 0.5 } else { 0.45 };
            let delta = if options.raw {
                a.projected_normal - b.projected_normal
            } else {
                a.normal - b.normal
            };
            (options.raw || a.diagonal == b.diagonal)
                && a.axis[0] * b.axis[0] + a.axis[1] * b.axis[1] > 0.85
                && delta.abs() <= tolerance
        };
        if !options.raw {
            // Sort strict coordinates first. Pairwise baseline tolerances can
            // cycle; apply them only when forming anchored groups below.
            // Full geometry and text break ties so exact duplicate paint runs
            // are adjacent. Coalescing then needs one pass, no duplicate index
            // or pairwise searches, and keeps distinct overlapping content.
            glyphs.sort_by(|a, b| {
                b.axis[0].total_cmp(&a.axis[0])
                    .then(b.axis[1].total_cmp(&a.axis[1]))
                    .then(a.diagonal.cmp(&b.diagonal))
                    .then(b.normal.total_cmp(&a.normal))
                    .then(a.along.total_cmp(&b.along))
                    .then_with(|| {
                        a.size.total_cmp(&b.size)
                            .then(a.baseline.total_cmp(&b.baseline))
                            .then(a.projected_normal.total_cmp(&b.projected_normal))
                            .then(a.advance.total_cmp(&b.advance))
                            .then(a.reversed.cmp(&b.reversed))
                            .then(a.bounds[0].total_cmp(&b.bounds[0]))
                            .then(a.bounds[1].total_cmp(&b.bounds[1]))
                            .then(a.bounds[2].total_cmp(&b.bounds[2]))
                            .then(a.bounds[3].total_cmp(&b.bounds[3]))
                            .then_with(|| a.text.cmp(&b.text))
                    })
            });
            glyphs.dedup();
        }
        let mut groups: Vec<Vec<Glyph>> = vec![];
        for glyph in glyphs {
            if let Some(group) = groups.last_mut()
                && same(
                    if options.raw && glyph.diagonal {
                        group
                            .iter()
                            .rev()
                            .find(|g| g.text != " " && g.text != "\t")
                            .unwrap_or(group.first()?)
                    } else {
                        group.first()?
                    },
                    &glyph,
                )
            {
                group.push(glyph);
            } else {
                groups.push(vec![glyph]);
            }
        }
        let mut lines = Vec::new();
        for mut group in groups {
            if !options.raw {
                group.sort_by(|a, b| a.along.total_cmp(&b.along));
            }
            let mut pieces: Vec<Vec<Glyph>> = vec![];
            for glyph in group {
                if let Some(piece) = pieces.last_mut()
                    // Raw draws wholly behind the previous glyph start a line.
                    // Keep overlapping kerning, reflections and diagonals intact.
                    && !(options.raw && !glyph.reversed && !piece.last()?.reversed
                        && !glyph.diagonal && !piece.last()?.diagonal
                        && glyph.along + glyph.advance
                            < piece.last()?.along - glyph.size.min(piece.last()?.size) * 0.2)
                    // Group diagonal runs on their true baseline first, then
                    // retain the projected bands used by spatial output.
                    && (options.raw || !glyph.diagonal
                        || (glyph.projected_normal - piece.first()?.projected_normal).abs()
                            <= glyph.size.max(piece.first()?.size) * 0.5)
                    && (options.raw
                        || glyph.along - piece.last()?.along - piece.last()?.advance
                            <= glyph.size.max(piece.last()?.size) * options.colspacing.min(1.5))
                {
                    piece.push(glyph);
                } else {
                    pieces.push(vec![glyph]);
                }
            }
            for piece in pieces {
                let first = piece.first()?;
                let (baseline, normal, axis, size) = (first.baseline, first.normal, first.axis, first.size);
                // Uniformly spaced single glyphs coalesce in logical/layout
                // output; raw output retains the actual gaps.
                let mut minimum_gap = f64::INFINITY;
                if !options.raw {
                    let mut previous: Option<&Glyph> = None;
                    for glyph in &piece {
                        if glyph.text == " " || glyph.text == "\t" {
                            previous = None;
                            continue;
                        }
                        if glyph.text.chars().count() > 1 {
                            minimum_gap = 0.;
                        }
                        if let Some(previous) = previous {
                            let gap = glyph.along - previous.along - previous.advance;
                            minimum_gap = if gap > previous.size.max(glyph.size) * 0.1 {
                                minimum_gap.min(gap)
                            } else {
                                0.
                            };
                        }
                        previous = Some(glyph);
                    }
                }
                let minimum_gap = if minimum_gap.is_finite() {
                    (minimum_gap * 1.3).min(size * 0.4)
                } else {
                    0.
                };
                let mut words: Vec<Word> = vec![];
                let mut separated = true;
                let mut previous: Option<&Glyph> = None;
                for glyph in &piece {
                    if glyph.text == " " || glyph.text == "\t" {
                        separated = true;
                        continue;
                    }
                    let split = previous.is_some_and(|p| {
                        // Spatial output retains reflected glyphs as separate
                        // words; raw output also retains their source boundaries.
                        ((options.raw || options.spatial) && (p.reversed || glyph.reversed))
                        || glyph.along - p.along - p.advance
                            > (p.size.max(glyph.size) * 0.1).max(minimum_gap)
                    });
                    if !separated && !split {
                        let word = words.last_mut()?;
                        word.text.push_str(&glyph.text);
                        word.bounds = union(word.bounds, glyph.bounds);
                    } else {
                        words.push(Word {
                            text: glyph.text.clone(),
                            bounds: glyph.bounds,
                        });
                    }
                    separated = false;
                    previous = Some(glyph);
                }
                if let Some(first) = words.first() {
                    let bounds = words.iter().fold(first.bounds, |a, w| union(a, w.bounds));
                    lines.push(Line {
                        words,
                        bounds,
                        baseline,
                        normal,
                        axis,
                        size,
                    });
                }
            }
        }
        if !options.raw && !options.layout && !options.spatial {
            lines = logical_lines(lines, options.limit)?;
        } else if !options.raw && !options.layout && lines.len() > 2 {
            let mid = width * 0.5;
            let column = |line: &Line| {
                if line.bounds[2] <= mid + 18. {
                    0
                } else if line.bounds[0] >= mid - 18. {
                    1
                } else {
                    2
                }
            };
            let mut present = [false; 3];
            for line in &lines {
                present[column(line)] = true;
            }
            let connected = (0..2).any(|c| {
                let mut previous: Option<&Line> = None;
                for line in lines.iter().filter(|l| column(l) == c) {
                    if let Some(p) = previous
                        && p.baseline - line.baseline > 0.
                        && p.baseline - line.baseline <= p.size * 1.5
                    {
                        return true;
                    }
                    previous = Some(line);
                }
                false
            });
            if present == [true, true, false] && connected {
                lines.sort_by(|a, b| {
                    column(a)
                        .cmp(&column(b))
                        .then(b.baseline.total_cmp(&a.baseline))
                });
            }
        }
        let kind = |line: &Line| {
            let s = &line.words[0].text;
            if line.size >= 15. {
                0
            } else if s.starts_with('•') || s == "-" || s == "*" {
                1
            } else {
                2
            }
        };
        let mut blocks: Vec<Block> = vec![];
        for line in lines {
            if let Some(block) = blocks.last_mut() {
                let last = block.lines.last()?;
                // Paragraph distances follow the displayed text direction, which
                // includes both the content matrix and the page rotation.
                let gap = last.normal - line.normal;
                let same_kind = kind(last) == kind(&line)
                    && (kind(&line) == 2
                        || (!options.raw && kind(&line) == 0 && last.size == line.size));
                let previous_box = oriented_bounds(last.bounds, last.axis);
                let line_box = oriented_bounds(line.bounds, last.axis);
                // Wide column spacing combines blocks, not their individual lines.
                let beside = !options.raw && gap == 0.
                    && line_box[0] >= previous_box[2]
                    && line_box[0] - previous_box[2] <= last.size.max(line.size) * options.colspacing;
                if same_kind
                    && (beside || (gap > 0. && gap <= last.size * 1.5
                        && (line_box[0] - previous_box[0]).abs() < last.size * 5.))
                    && last.axis[0] * line.axis[0] + last.axis[1] * line.axis[1] > 0.85
                    && (last.axis == [1., 0.] || continues_flow(last, &line, line.bounds))
                {
                    block.bounds = union(block.bounds, line.bounds);
                    block.lines.push(line);
                    continue;
                }
            }
            blocks.push(Block {
                bounds: line.bounds,
                lines: vec![line],
            });
        }
        // Spatial output selects whole words, then rebuilds enclosing boxes.
        for block in &mut blocks {
            for line in &mut block.lines {
                line.words.retain(|w| {
                    !options.spatial || !cropping || {
                        let x = (w.bounds[0] + w.bounds[2]) / 2.;
                        let y = (w.bounds[1] + w.bounds[3]) / 2.;
                        x >= min_x && x <= max_x && y >= min_y && y <= max_y
                    }
                });
                if let Some(first) = line.words.first() {
                    line.bounds = line
                        .words
                        .iter()
                        .fold(first.bounds, |b, w| union(b, w.bounds));
                }
            }
            block.lines.retain(|l| !l.words.is_empty());
            if let Some(first) = block.lines.first() {
                block.bounds = block
                    .lines
                    .iter()
                    .fold(first.bounds, |b, l| union(b, l.bounds));
            }
        }
        blocks.retain(|b| !b.lines.is_empty());
        Some(TextPage {
            width: reported_width,
            height: reported_height,
            display_height: height,
            logical: !options.spatial && !options.raw && !options.layout,
            fixed_pitch: options.fixed_pitch,
            blocks,
        })
    }
}
impl TextPage {
    fn continues_block_flow(&self, index: usize) -> bool {
        if index == 0 { return false; }
        let previous = self.blocks[index - 1].lines.last().unwrap();
        let block = &self.blocks[index];
        let before = oriented_bounds(previous.bounds, previous.axis);
        let mut bounds = block.bounds;
        // A connected caption can supply overlap with a centered heading.
        for next in index + 1..self.blocks.len() {
            let flow_box = oriented_bounds(bounds, previous.axis);
            if flow_box[0] <= before[2] && flow_box[2] >= before[0] { break; }
            let candidate = &self.blocks[next];
            if !continues_flow(self.blocks[next - 1].lines.last().unwrap(), &candidate.lines[0], candidate.bounds) { break; }
            bounds = union(bounds, candidate.bounds);
        }
        continues_flow(previous, &block.lines[0], bounds)
    }
    pub(in crate::commands::archive) fn empty(&self) -> bool {
        self.blocks.is_empty()
    }
    pub(in crate::commands::archive) fn bbox(&self, layout: bool, resolution: f64) -> String {
        let scale = resolution / 72.;
        let coords = |b: Rect| {
            format!(
                "xMin=\"{:.6}\" yMin=\"{:.6}\" xMax=\"{:.6}\" yMax=\"{:.6}\"",
                b[0] * scale,
                (self.display_height - b[3]) * scale,
                b[2] * scale,
                (self.display_height - b[1]) * scale
            )
        };
        let mut out = format!(
            "  <page width=\"{:.6}\" height=\"{:.6}\">\n",
            self.width, self.height
        );
        for (b, block) in self.blocks.iter().enumerate() {
            if layout {
                if !self.continues_block_flow(b) {
                    if b != 0 { out.push_str("    </flow>\n"); }
                    out.push_str("    <flow>\n");
                }
                out.push_str(&format!("      <block {}>\n", coords(block.bounds)));
            }
            for line in &block.lines {
                if layout {
                    out.push_str(&format!("        <line {}>\n", coords(line.bounds)));
                }
                for word in &line.words {
                    out.push_str(&format!(
                        "          <word {}>{}</word>\n",
                        coords(word.bounds),
                        html_escape_str(&word.text)
                    ));
                }
                if layout {
                    out.push_str("        </line>\n");
                }
            }
            if layout {
                out.push_str("      </block>\n");
            }
        }
        if layout && !self.blocks.is_empty() { out.push_str("    </flow>\n"); }
        out.push_str("  </page>\n");
        out
    }
    pub(in crate::commands::archive) fn tsv(
        &self,
        pno: usize,
        raw: bool,
        resolution: f64,
    ) -> String {
        let scale = resolution / 72.;
        let coords = |b: Rect, n| {
            [
                b[0] * scale,
                (self.display_height - b[3]) * scale,
                (b[2] - b[0]) * scale,
                (b[3] - b[1]) * scale,
            ]
            .map(|v| format!("{v:.n$}"))
            .join("\t")
        };
        let mut out = format!(
            "1\t{pno}\t0\t0\t0\t0\t0.000000\t0.000000\t{:.6}\t{:.6}\t-1\t###PAGE###\n",
            self.width, self.height
        );
        if raw {
            return out;
        }
        let (mut flow, mut block_num) = (0, 0);
        for (b, block) in self.blocks.iter().enumerate() {
            if b != 0 {
                if self.continues_block_flow(b) {
                    block_num += 1;
                } else {
                    flow += 1;
                    block_num = 0;
                }
            }
            out.push_str(&format!(
                "3\t{pno}\t{flow}\t{block_num}\t0\t0\t{}\t-1\t###FLOW###\n",
                coords(block.bounds, 6)
            ));
            for (l, line) in block.lines.iter().enumerate() {
                out.push_str(&format!(
                    "4\t{pno}\t{flow}\t{block_num}\t{l}\t0\t{}\t-1\t###LINE###\n",
                    coords(line.bounds, 6)
                ));
                for (w, word) in line.words.iter().enumerate() {
                    out.push_str(&format!(
                        "5\t{pno}\t{flow}\t{block_num}\t{l}\t{w}\t{}\t100\t{}\n",
                        coords(word.bounds, 2),
                        word.text
                    ));
                }
            }
        }
        out
    }
    pub(in crate::commands::archive) fn plain(
        &self,
        raw: bool,
        layout: bool,
        rejoin: &str,
        limit: usize,
    ) -> Option<String> {
        if layout && !raw {
            let mut lines: Vec<_> = self.blocks.iter().flat_map(|b| &b.lines).collect();
            // Rows below own the 4pt tolerance; sorting must remain transitive.
            lines.sort_by(|a, b| {
                b.baseline.total_cmp(&a.baseline)
                    .then(a.bounds[0].total_cmp(&b.bounds[0]))
            });
            let texts: Vec<_> = lines
                .iter()
                .map(|line| {
                    line.words
                        .iter()
                        .map(|w| w.text.as_str())
                        .collect::<Vec<_>>()
                        .join(" ")
                })
                .collect();
            let lengths: Vec<_> = texts.iter().map(|s| s.encode_utf16().count()).collect();
            let mut columns = vec![0usize; lines.len()];
            if self.fixed_pitch.is_none() {
                let mut horizontal: Vec<_> = (0..lines.len()).collect();
                horizontal.sort_by(|&a, &b| lines[a].bounds[0].total_cmp(&lines[b].bounds[0]));
                for (i, &current) in horizontal.iter().enumerate() {
                    let line = lines[current];
                    for &prior in &horizontal[..i] {
                        let previous = lines[prior];
                        let offset = if line.bounds[0] > previous.bounds[2] {
                            lengths[prior] + 3
                        } else if previous.bounds[2] == previous.bounds[0] {
                            0
                        } else {
                            ((line.bounds[0] - previous.bounds[0])
                                / (previous.bounds[2] - previous.bounds[0])
                                * lengths[prior] as f64)
                                .trunc() as usize
                        };
                        columns[current] = columns[current].max(columns[prior].saturating_add(offset));
                    }
                }
            }
            let mut rows: Vec<Vec<usize>> = vec![];
            for (i, line) in lines.iter().enumerate() {
                if let Some(row) = rows.last_mut()
                    && (lines[row[0]].baseline - line.baseline).abs() <= 4.
                {
                    row.push(i);
                } else {
                    rows.push(vec![i]);
                }
            }
            for row in &mut rows {
                row.sort_by(|&a, &b| lines[a].bounds[0].total_cmp(&lines[b].bounds[0]));
            }
            let mut out = String::new();
            for (r, row) in rows.iter().enumerate() {
                if r > 0 {
                    let previous = lines[*rows[r - 1].last().unwrap()];
                    let size = if previous.size > 0. {
                        previous.size
                    } else {
                        12.
                    };
                    let blanks = ((previous.baseline - lines[row[0]].baseline) / size).trunc() - 1.;
                    let newlines = 1 + blanks.clamp(0., 4.) as usize;
                    if out.len().checked_add(newlines)? > limit { return None; }
                    out.push_str(&"\n".repeat(newlines));
                }
                let mut text = String::new();
                let mut length = 0;
                let mut append = |segment: &str, column: usize| {
                    let wrap = self.fixed_pitch.is_some() && column < length;
                    let occupied = if wrap { 0 } else { length };
                    let spaces = column.saturating_sub(occupied)
                        .max(usize::from(self.fixed_pitch.is_none() && length > 0));
                    if out.len().checked_add(text.len())?.checked_add(usize::from(wrap))?.checked_add(spaces)?.checked_add(segment.len())? > limit {
                        return None;
                    }
                    if wrap { text.push('\n'); }
                    text.push_str(&" ".repeat(spaces));
                    text.push_str(segment);
                    length = occupied + spaces + segment.encode_utf16().count();
                    Some(())
                };
                if let Some(pitch) = self.fixed_pitch {
                    let mut words: Vec<_> = row.iter().flat_map(|&i| &lines[i].words).collect();
                    words.sort_by(|a, b| a.bounds[0].total_cmp(&b.bounds[0]));
                    for word in words {
                        append(&word.text, (word.bounds[0] / pitch).round() as usize)?;
                    }
                } else {
                    for &segment in row {
                        append(&texts[segment], columns[segment])?;
                    }
                }
                out.push_str(text.trim_end());
            }
            return Some(out);
        }
        let mut out = String::new();
        for (b, block) in self.blocks.iter().enumerate() {
            if b > 0 {
                let previous = self.blocks[b - 1].lines.last().unwrap();
                let next = &block.lines[0];
                let same_flow = self.logical && continues_flow(previous, next, block.bounds);
                out.push_str(if raw || layout || same_flow { "\n" } else { "\n\n" });
            }
            for (l, line) in block.lines.iter().enumerate() {
                if l > 0 {
                    if rejoin != "none"
                        && (out.ends_with('\u{ad}') || (rejoin == "all" && out.ends_with('-')))
                        && line.words[0]
                            .text
                            .as_bytes()
                            .first()
                            .is_some_and(u8::is_ascii_lowercase)
                    {
                        out.pop();
                    } else {
                        out.push('\n');
                    }
                }
                for (w, word) in line.words.iter().enumerate() {
                    if w > 0 {
                        out.push(' ');
                    }
                    out.push_str(&word.text);
                }
            }
        }
        (out.len() <= limit).then_some(out)
    }
}

#[cfg(test)]
mod tests {
    use super::{Block, Line, TextPage, Word};


    fn options() -> super::TextOptions {
        super::TextOptions {
            resolution: 72., crop: [None; 4], cropbox: false, spatial: true,
            raw: false, layout: false, fixed_pitch: None, colspacing: 0.7, nodiag: false, limit: 1 << 20,
        }
    }

    fn extract(content: &str, attributes: &str, options: &super::TextOptions) -> TextPage {
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
            format!("<< /Type /Page /Parent 2 0 R {attributes} /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>"),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_owned(),
            format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
        ];
        let mut bytes = "%PDF-1.7\n".to_owned();
        let mut offsets = Vec::new();
        for (index, object) in objects.iter().enumerate() {
            offsets.push(bytes.len());
            bytes.push_str(&format!("{} 0 obj\n{object}\nendobj\n", index + 1));
        }
        let xref = bytes.len();
        bytes.push_str("xref\n0 6\n0000000000 65535 f \n");
        for offset in offsets {
            bytes.push_str(&format!("{offset:010} 00000 n \n"));
        }
        bytes.push_str(&format!("trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"));
        super::PageSource::open(bytes.as_bytes(), "", false, None, &Default::default(), None).unwrap()
            .spatial_text(1, options).unwrap()
    }

    #[test]
    fn layout_preserves_gaps_longer_than_forty_characters() {
        let line = |text: String, x: f64, y: f64| Line {
            bounds: [x, y, x + text.len() as f64, y + 12.],
            words: vec![Word { text, bounds: [0.; 4] }],
            baseline: y, normal: y, axis: [1., 0.], size: 12.,
        };
        let page = TextPage {
            width: 200., height: 200., display_height: 200., logical: false, fixed_pitch: None,
            blocks: vec![Block {
                lines: vec![line("A".repeat(50), 0., 100.), line("x".into(), 0., 88.), line("y".into(), 60., 88.)],
                bounds: [0.; 4],
            }],
        };
        let expected = format!("{}\nx{}y", "A".repeat(50), " ".repeat(52));
        assert_eq!(page.plain(false, true, "none", expected.len()).unwrap(), expected);
        assert!(page.plain(false, true, "none", expected.len() - 1).is_none());
    }

    #[test]
    fn coincident_text_keeps_distinct_geometry_and_unicode() {
        let mut options = options();
        for (content, expected) in [
            ("BT /F1 12 Tf 10 100 Td (A) Tj ET BT /F1 12 Tf 10 100 Td (B) Tj ET BT /F1 12 Tf 10 100 Td (A) Tj ET".to_owned(), "AB"),
            ("BT /F1 12 Tf 10 100 Td (A) Tj ET BT /F1 14 Tf 10 100 Td (A) Tj ET".to_owned(), "AA"),
            ("BT /F1 12 Tf 1 0 0 1 100 100 Tm (A) Tj -1 0 0 -1 100 100 Tm (A) Tj ET".to_owned(), "AA"),
            ("BT /F1 12 Tf 10 100 Td (A) Tj ET ".repeat(2_048), "A"),
        ] {
            let text = extract(&content, "/MediaBox [0 0 200 200]", &options)
                .plain(false, false, "none", options.limit).unwrap();
            assert_eq!(text.replace(char::is_whitespace, ""), expected);
        }
        options.raw = true;
        let text = extract("BT /F1 12 Tf 10 100 Td (A) Tj ET BT /F1 12 Tf 10 100 Td (B) Tj ET BT /F1 12 Tf 10 100 Td (A) Tj ET",
            "/MediaBox [0 0 200 200]", &options).plain(true, false, "none", options.limit).unwrap();
        assert_eq!(text, "ABA");
    }

    #[test]
    fn layout_rows_are_independent_of_input_order() {
        // Pairwise 4pt tolerance has a cycle; bands must use a fixed anchor.
        for order in [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] {
            let lines = order.into_iter().map(|i| {
                let x = i as f64 * 20.;
                let y = 100. + i as f64 * 3.;
                Line { words: vec![Word { text: ["A", "B", "C"][i].into(), bounds: [x, y, x + 8., y + 10.] }],
                    bounds: [x, y, x + 8., y + 10.], baseline: y, normal: y, axis: [1., 0.], size: 12. }
            }).collect();
            let page = TextPage { width: 100., height: 150., display_height: 150., logical: false, fixed_pitch: None,
                blocks: vec![Block { lines, bounds: [0.; 4] }] };
            let text = page.plain(false, true, "none", 1 << 20).unwrap();
            let rows: Vec<_> = text.lines().map(|row| row.split_whitespace().collect::<Vec<_>>()).collect();
            assert_eq!(rows, [vec!["B", "C"], vec!["A"]], "{order:?}");
        }
    }

    #[test]
    fn logical_order_handles_long_prose_and_bounds_dense_geometry() {
        let line = |index: usize, x: f64, y: f64| Line {
            words: vec![Word { text: format!("line {index}"), bounds: [x, y, x + 20., y + 10.] }],
            bounds: [x, y, x + 20., y + 10.], baseline: y, normal: y, axis: [1., 0.], size: 12.,
        };
        let prose = (0..10_000).map(|index| line(index, 0., -(index as f64) * 15.)).collect();
        let ordered = super::logical_lines(prose, 10_000).unwrap();
        assert_eq!(ordered.len(), 10_000);
        assert_eq!(ordered.last().unwrap().words[0].text, "line 9999");
        let inset = (0..1_000).map(|index| {
            let mut line = line(index, if index == 999 { 100. } else { 0. }, -(index as f64) * 15.);
            if index < 998 { line.bounds[2] = 150.; }
            line
        }).collect();
        let ordered = super::logical_lines(inset, 100_000).unwrap();
        assert_eq!(ordered.len(), 1_000);
        assert_eq!(ordered.last().unwrap().words[0].text, "line 999");
        let mut table: Vec<_> = (0..7).map(|index| line(index, if index >= 3 && index % 2 == 0 { 100. } else { 0. },
            if index < 3 { -(index as f64) * 15. } else { -45. - ((index - 3) / 2) as f64 * 15. })).collect();
        for line in &mut table[..3] { line.bounds[2] = 150.; }
        for line in &mut table[1..3] { line.words[0].text = "1234".into(); }
        let ordered = super::logical_lines(table, 100_000).unwrap();
        assert_eq!(ordered.iter().map(|line| line.words[0].text.as_str()).collect::<Vec<_>>(),
            ["line 0", "1234", "1234", "line 3", "line 4", "line 5", "line 6"]);
        let dense = (0..1_000).map(|index| line(index, (index % 2) as f64 * 100., 0.)).collect();
        assert!(super::logical_lines(dense, 100_000).is_none());
    }

    #[test]
    fn logical_columns_end_before_a_full_width_paragraph_band() {
        let content = "BT /F1 12 Tf 1 0 0 1 400 140 Tm (column two) Tj 1 0 0 1 400 110 Tm (column two end) Tj 1 0 0 1 10 36 Tm (paragraph) Tj 1 0 0 1 10 124 Tm (word) Tj 1 0 0 1 10 140 Tm (multi-) Tj /F1 18 Tf 1 0 0 1 10 155 Tm (Heading) Tj /F1 12 Tf 1 0 0 1 110 110 Tm (other column) Tj 1 0 0 1 10 48 Tm (separate) Tj ET";
        let mut options = options();
        options.spatial = false;
        let attributes = "/MediaBox [0 0 595.28 841.89]";
        for colspacing in [0.7, 10.] {
            options.colspacing = colspacing;
            let page = extract(content, attributes, &options);
            assert_eq!(page.plain(false, false, "all", 1 << 20).unwrap(), "Heading\nmultiword\n\nother column\n\ncolumn two\ncolumn two end\n\nseparate\nparagraph");
            assert_eq!(page.plain(false, false, "none", 1 << 20).unwrap(), "Heading\nmulti-\nword\n\nother column\n\ncolumn two\ncolumn two end\n\nseparate\nparagraph");
        }
        options.raw = true;
        assert_eq!(extract(content, attributes, &options).plain(true, false, "none", 1 << 20).unwrap(), "column two\ncolumn two end\nparagraph\nword\nmulti-\nHeading\nother column\nseparate");
    }

    #[test]
    fn combined_rotations_preserve_adjacent_lines_and_paragraph_gaps() {
        // Recorded with Poppler 26.08.0 for Rotate90 and 24.02.0 for all page
        // rotations: adjacent lines stay together, a 60pt gap stays separate.
        for rotation in [0, 90, 180, 270] {
            for matrix in ["1 0 0 1", "0 1 -1 0", "-1 0 0 -1", "0 -1 1 0"] {
                for gap in [12, 60] {
                    let content = format!("q {matrix} 0 0 cm BT /F1 10 Tf 0 0 Td (FIRST WORD) Tj 0 -{gap} Td (SECOND LINE) Tj 0 {} Td (OUTSIDE) Tj ET Q", gap + 120);
                    let attributes = format!("/MediaBox [-100 -100 100 100] /Rotate {rotation}");
                    for raw in [false, true] {
                        let mut options = options();
                        options.spatial = false;
                        options.raw = raw;
                        let page = extract(&content, &attributes, &options);
                        let text = page.plain(raw, false, "none", 1 << 20).unwrap();
                        if raw || gap == 12 {
                            assert_eq!(text, "FIRST WORD\nSECOND LINE",
                                "rotation {rotation}, matrix {matrix}, gap {gap}, raw {raw}");
                        } else {
                            // Check the paragraph boundary independently of the
                            // reading order of separate rotated blocks.
                            let mut paragraphs: Vec<_> = text.split("\n\n").collect();
                            paragraphs.sort_unstable();
                            assert_eq!(paragraphs, ["FIRST WORD", "SECOND LINE"],
                                "rotation {rotation}, matrix {matrix}");
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn cancelling_rotations_keep_columns_independent_and_raw_order() {
        // Poppler 24.02.0 normal output, with right-column text emitted first.
        for (rotation, matrix) in [(0, "1 0 0 1"), (90, "0 1 -1 0"), (180, "-1 0 0 -1"), (270, "0 -1 1 0")] {
            let content = format!("q {matrix} 0 0 cm BT /F1 10 Tf 10 20 Td (RIGHT ONE) Tj 0 -12 Td (RIGHT TWO) Tj -90 12 Td (LEFT ONE) Tj 0 -12 Td (LEFT TWO) Tj ET Q");
            let attributes = format!("/MediaBox [-100 -100 100 100] /Rotate {rotation}");
            for raw in [false, true] {
                let mut options = options();
                options.spatial = false;
                options.raw = raw;
                assert_eq!(extract(&content, &attributes, &options).plain(raw, false, "none", 1 << 20).unwrap(),
                    if raw { "RIGHT ONE\nRIGHT TWO\nLEFT ONE\nLEFT TWO" }
                    else { "LEFT ONE\nLEFT TWO\n\nRIGHT ONE\nRIGHT TWO" }, "rotation {rotation}, raw {raw}");
            }
        }
    }

    #[test]
    fn displayed_rotation_crops_shifted_pages_and_preserves_reported_sizes() {
        for (rotation, bounds) in [
            (0, [20., 51.384, 126.044, 62.484]),
            (90, [57.516, 20., 68.616, 126.044]),
            (180, [73.956, 57.516, 180., 68.616]),
            (270, [51.384, 73.956, 62.484, 180.]),
        ] {
            for (x, y) in [(0, 0), (30, 40)] {
                let attributes = format!("/MediaBox [{x} {y} {} {}] /CropBox [{x} {y} {} {}] /Rotate {rotation}",
                    x + 200, y + 200, x + 200, y + 120);
                let content = format!("BT /F1 12 Tf 1 0 0 1 {} {} Tm (BodyInsideCropBox) Tj 1 0 0 1 {} {} Tm (BleedOutsideCropBox) Tj ET",
                    x + 20, y + 60, x + 20, y + 170);
                for raw in [false, true] {
                    for resolution in [72., 144.] {
                        let mut options = options();
                        options.cropbox = true;
                        options.raw = raw;
                        options.resolution = resolution;
                        let page = extract(&content, &attributes, &options);
                        assert_eq!((page.width, page.height), (200., 120.));
                        assert_eq!(page.plain(raw, false, "none", 1 << 20).unwrap(), "BodyInsideCropBox");
                        let scale = resolution / 72.;
                        let [left, top, right, bottom] = bounds.map(|v| v * scale);
                        let coordinates = format!("xMin=\"{left:.6}\" yMin=\"{top:.6}\" xMax=\"{right:.6}\" yMax=\"{bottom:.6}\"");
                        let bbox = page.bbox(true, resolution);
                        for tag in ["block", "line", "word"] {
                            assert!(bbox.contains(&format!("<{tag} {coordinates}>")), "{rotation} {raw} {bbox}");
                        }
                        let tsv = page.tsv(1, raw, resolution);
                        if raw {
                            assert!(!tsv.contains("###FLOW###"));
                        } else {
                            assert!(tsv.contains(&format!("5\t1\t0\t0\t0\t0\t{left:.2}\t{top:.2}\t{:.2}\t{:.2}\t100\tBodyInsideCropBox\n",
                                right - left, bottom - top)), "{tsv}");
                        }
                        // Crop flags use displayed coordinates, at the selected DPI.
                        options.crop = [Some(left), Some(top), Some(right - left), Some(bottom - top)];
                        assert_eq!(extract(&content, &attributes, &options).plain(raw, false, "none", 1 << 20).unwrap(), "BodyInsideCropBox");
                        options.crop = [Some(0.), Some(0.), Some(1.), Some(1.)];
                        assert!(extract(&content, &attributes, &options).empty());
                    }
                }
            }
        }
    }

    #[test]
    fn uniform_spacing_coalesces_only_logical_and_layout_words() {
        let content = "BT /F1 12 Tf 1 0 0 1 20 130 Tm 4 Tc (ABC) Tj ET";
        for raw in [false, true] {
            for layout in [false, true] {
                let mut options = options();
                options.raw = raw;
                options.layout = layout;
                let page = extract(content, "/MediaBox [0 0 200 200]", &options);
                assert_eq!(page.plain(raw, layout, "none", 1 << 20).unwrap(), if raw { "A B C" } else { "ABC" });
                let words = &page.blocks[0].lines[0].words;
                assert_eq!(words.len(), if raw { 3 } else { 1 });
                assert!((words.last().unwrap().bounds[2] - 52.672).abs() < 1e-9);
            }
        }
        // Existing adjacent characters prevent a wider gap from joining words.
        let mixed = "BT /F1 12 Tf 20 130 Td [(AB) -333.3333333333333 (C)] TJ ET";
        assert_eq!(extract(mixed, "/MediaBox [0 0 200 200]", &options()).plain(false, false, "none", 1 << 20).unwrap(), "AB C");
        let wide = "BT /F1 12 Tf 20 130 Td 6 Tc (ABC) Tj ET";
        assert_eq!(extract(wide, "/MediaBox [0 0 200 200]", &options()).plain(false, false, "none", 1 << 20).unwrap(), "A B C");
    }

    #[test]
    fn tsv_block_number_restarts_for_each_column_flow() {
        let content = "BT /F1 10 Tf 1 0 0 1 150 150 Tm (R1) Tj 1 0 0 1 20 150 Tm (L1) Tj 1 0 0 1 150 135 Tm (R2) Tj 1 0 0 1 20 135 Tm (L2) Tj ET";
        let page = extract(content, "/MediaBox [0 0 200 200]", &options());
        assert_eq!(page.blocks.len(), 2);
        let tsv = page.tsv(1, false, 72.);
        assert!(tsv.contains("3\t1\t1\t0\t0\t0\t150.000000\t42.820000\t12.780000\t24.250000\t-1\t###FLOW###\n"), "{tsv}");
        assert!(tsv.contains("4\t1\t1\t0\t0\t0\t150.000000\t42.820000\t12.780000\t9.250000\t-1\t###LINE###\n"), "{tsv}");
        assert!(tsv.contains("5\t1\t1\t0\t0\t0\t150.00\t42.82\t12.78\t9.25\t100\tR1\n"), "{tsv}");
        assert!(tsv.contains("5\t1\t1\t0\t1\t0\t150.00\t57.82\t12.78\t9.25\t100\tR2\n"), "{tsv}");
    }

    #[test]
    fn diagonal_bounds_follow_the_text_baseline_in_raw_and_logical_output() {
        let content = "BT /F1 12 Tf 1 0 0 1 20 130 Tm (Axis) Tj 0.8 0.6 -0.6 0.8 20 60 Tm (Diagonal) Tj ET";
        for raw in [false, true] {
            let mut options = options();
            options.raw = raw;
            let page = extract(content, "/MediaBox [0 0 200 200]", &options);
            let bbox = page.bbox(false, 72.);
            let expected = if raw {
                vec![("Diagonal", [14.8304, 104.696, 59.372, 141.9872])]
            } else {
                vec![
                    ("Di", [14.8304, 126.3104, 30.5528, 141.9872]),
                    ("ag", [23.8928, 118.304, 41.228, 135.1904]),
                    ("on", [34.568, 110.2976, 51.9032, 127.184]),
                    ("al", [45.2432, 104.696, 59.372, 119.1776]),
                ]
            };
            for (text, [left, top, right, bottom]) in expected {
                assert!(bbox.contains(&format!("<word xMin=\"{left:.6}\" yMin=\"{top:.6}\" xMax=\"{right:.6}\" yMax=\"{bottom:.6}\">{text}</word>")), "{raw} {bbox}");
            }
            options.nodiag = true;
            assert_eq!(extract(content, "/MediaBox [0 0 200 200]", &options).plain(raw, false, "none", 1 << 20).unwrap(), "Axis");
        }
    }

    #[test]
    fn logical_hyphens_respect_mode_case_and_block_boundaries() {
        for hyphen in ["-", "\u{ad}"] {
            for mode in ["none", "soft", "all"] {
                for next in ["ation", "Ation"] {
                    for separate_blocks in [false, true] {
                        let line = |text: String| Line {
                            words: vec![Word { text, bounds: [0.; 4] }],
                            bounds: [0.; 4], baseline: 0., normal: 0., axis: [1., 0.], size: 12.,
                        };
                        let mut first = Block { lines: vec![line(format!("hyphen{hyphen}"))], bounds: [0.; 4] };
                        let second = line(next.to_owned());
                        let blocks = if separate_blocks {
                            vec![first, Block { lines: vec![second], bounds: [0.; 4] }]
                        } else {
                            first.lines.push(second);
                            vec![first]
                        };
                        let page = TextPage { width: 100., height: 100., display_height: 100., logical: false, fixed_pitch: None, blocks };
                        let joined = !separate_blocks && next == "ation" && (mode == "all" || (mode == "soft" && hyphen == "\u{ad}"));
                        let expected = if joined { "hyphenation".to_owned() }
                            else { format!("hyphen{hyphen}{}{next}", if separate_blocks { "\n\n" } else { "\n" }) };
                        assert_eq!(page.plain(false, false, mode, 1 << 20).unwrap(), expected, "{hyphen:?} {mode} {next} blocks={separate_blocks}");
                    }
                }
            }
        }
    }
}
