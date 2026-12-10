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

pub(in crate::commands::archive) struct TextOptions {
    pub resolution: f64,
    pub crop: [Option<f64>; 4],
    pub cropbox: bool,
    pub spatial: bool,
    pub raw: bool,
    pub layout: bool,
    pub colspacing: f64,
    pub nodiag: bool,
    pub limit: usize,
}
struct Glyph {
    text: String,
    bounds: Rect,
    size: f64,
    baseline: f64,
    axis: [f64; 2],
    along: f64,
    normal: f64,
    advance: f64,
    diagonal: bool,
}
struct Word {
    text: String,
    bounds: Rect,
}
struct Line {
    words: Vec<Word>,
    bounds: Rect,
    baseline: f64,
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
    blocks: Vec<Block>,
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
        let mut glyphs = Vec::new();
        let (mut mask, mut forms) = (false, vec![]);
        let mut bytes = 0usize;
        self.draw_page(&page, false, |event, _| {
            match &event {
                Draw::BeginForm(_, _, _, soft) => {
                    forms.push(mask);
                    mask |= soft.is_some();
                }
                Draw::EndForm => mask = forms.pop()?,
                _ => {}
            }
            if mask {
                return Some(());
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
                let advance = bounds[2] - bounds[0];
                // Draw carries unrotated font metrics. Orient them along the
                // text baseline before applying the page's displayed rotation.
                let bounds = if matrix[1] != 0. || matrix[0] < 0. {
                    let (ux, uy) = (matrix[0] / norm, matrix[1] / norm);
                    let reflected = matrix[0] * matrix[3] - matrix[1] * matrix[2] < 0.;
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
                let bounds = transform_box(bounds);
                let matrix = concat(matrix, page_transform);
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
                let axis = if diagonal {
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
                let text = if let Some(value)=unicode {std::borrow::Cow::Borrowed(value)}
                    else if matches!(program,super::pdf_text_layout::Program::CidTrueType{..}) {return None;}
                    else {std::borrow::Cow::Owned(super::super::text(&[u8::try_from(code).ok()?]))};
                if !options.raw && diagonal && (text == " " || text == "\t") {
                    return Some(());
                }
                bytes = bytes.checked_add(std::mem::size_of::<Glyph>() + text.len())?;
                if bytes > options.limit {
                    return None;
                }
                glyphs.push(Glyph {
                    text: text.into_owned(),
                    bounds,
                    size,
                    baseline: y,
                    axis,
                    along: x * axis[0] + y * axis[1],
                    normal: -x * axis[1] + y * axis[0],
                    advance: advance * (ux * axis[0] + uy * axis[1]),
                    diagonal,
                });
            }
            Some(())
        })?;
        let same = |a: &Glyph, b: &Glyph| {
            let tolerance = a.size.max(b.size) * if a.diagonal || b.diagonal { 0.5 } else { 0.45 };
            a.axis[0] * b.axis[0] + a.axis[1] * b.axis[1] > 0.85
                && (a.normal - b.normal).abs() <= tolerance
        };
        if !options.raw {
            glyphs.sort_by(|a, b| {
                let tolerance =
                    a.size.max(b.size) * if a.diagonal || b.diagonal { 0.5 } else { 0.45 };
                if a.axis[0] * b.axis[0] + a.axis[1] * b.axis[1] > 0.85 {
                    if (a.normal - b.normal).abs() > tolerance {
                        b.normal.total_cmp(&a.normal)
                    } else {
                        a.along.total_cmp(&b.along)
                    }
                } else if (a.baseline - b.baseline).abs() > tolerance {
                    b.baseline.total_cmp(&a.baseline)
                } else {
                    a.bounds[0].total_cmp(&b.bounds[0])
                }
            });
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
                    && (options.raw
                        || glyph.along - piece.last()?.along - piece.last()?.advance
                            <= glyph.size.max(piece.last()?.size) * 4. * options.colspacing / 0.7)
                {
                    piece.push(glyph);
                } else {
                    pieces.push(vec![glyph]);
                }
            }
            for piece in pieces {
                let first = piece.first()?;
                let (baseline, size) = (first.baseline, first.size);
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
                        glyph.along - p.along - p.advance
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
                        size,
                    });
                }
            }
        }
        if !options.raw && !options.layout && lines.len() > 2 {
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
                let gap = last.baseline - line.baseline;
                let same_kind = kind(last) == kind(&line)
                    && (kind(&line) == 2
                        || (!options.raw && kind(&line) == 0 && last.size == line.size));
                if same_kind
                    && gap > 0.
                    && gap <= last.size * 1.9
                    && (line.bounds[0] - last.bounds[0]).abs() < last.size * 5.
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
        // Select whole words by their centers, then rebuild every enclosing box.
        for block in &mut blocks {
            for line in &mut block.lines {
                line.words.retain(|w| {
                    !cropping || {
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
            blocks,
        })
    }
}
impl TextPage {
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
        for block in &self.blocks {
            if layout {
                out.push_str(&format!(
                    "    <flow>\n      <block {}>\n",
                    coords(block.bounds)
                ));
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
                out.push_str("      </block>\n    </flow>\n");
            }
        }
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
        for (b, block) in self.blocks.iter().enumerate() {
            out.push_str(&format!(
                "3\t{pno}\t{b}\t0\t0\t0\t{}\t-1\t###FLOW###\n",
                coords(block.bounds, 6)
            ));
            for (l, line) in block.lines.iter().enumerate() {
                out.push_str(&format!(
                    "4\t{pno}\t{b}\t0\t{l}\t0\t{}\t-1\t###LINE###\n",
                    coords(line.bounds, 6)
                ));
                for (w, word) in line.words.iter().enumerate() {
                    out.push_str(&format!(
                        "5\t{pno}\t{b}\t0\t{l}\t{w}\t{}\t100\t{}\n",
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
    ) -> String {
        if layout && !raw {
            let mut lines: Vec<_> = self.blocks.iter().flat_map(|b| &b.lines).collect();
            lines.sort_by(|a, b| {
                if (a.baseline - b.baseline).abs() > 4. {
                    b.baseline.total_cmp(&a.baseline)
                } else {
                    a.bounds[0].total_cmp(&b.bounds[0])
                }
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
            let mut horizontal: Vec<_> = (0..lines.len()).collect();
            horizontal.sort_by(|&a, &b| lines[a].bounds[0].total_cmp(&lines[b].bounds[0]));
            let mut columns = vec![0usize; lines.len()];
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
                    out.push_str(&"\n".repeat(1 + blanks.clamp(0., 4.) as usize));
                }
                let mut text = String::new();
                let mut length = 0;
                for &segment in row {
                    let spaces = columns[segment]
                        .saturating_sub(length)
                        .max(usize::from(length > 0))
                        .min(40);
                    text.push_str(&" ".repeat(spaces));
                    text.push_str(&texts[segment]);
                    length += spaces + lengths[segment];
                }
                out.push_str(text.trim_end());
            }
            return out;
        }
        let mut out = String::new();
        for (b, block) in self.blocks.iter().enumerate() {
            if b > 0 {
                out.push_str(if raw || layout { "\n" } else { "\n\n" });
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
        out
    }
}

#[cfg(test)]
mod tests {
    use super::{Block, Line, TextPage, Word};


    fn options() -> super::TextOptions {
        super::TextOptions {
            resolution: 72., crop: [None; 4], cropbox: false, spatial: true,
            raw: false, layout: false, colspacing: 0.7, nodiag: false, limit: 1 << 20,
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
        super::PageSource::open(bytes.as_bytes(), "", false).unwrap()
            .spatial_text(1, options).unwrap()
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
                        assert_eq!(page.plain(raw, false, "none"), "BodyInsideCropBox");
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
                        assert_eq!(extract(&content, &attributes, &options).plain(raw, false, "none"), "BodyInsideCropBox");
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
                assert_eq!(page.plain(raw, layout, "none"), if raw { "A B C" } else { "ABC" });
                let words = &page.blocks[0].lines[0].words;
                assert_eq!(words.len(), if raw { 3 } else { 1 });
                assert!((words.last().unwrap().bounds[2] - 52.672).abs() < 1e-9);
            }
        }
        // Existing adjacent characters prevent a wider gap from joining words.
        let mixed = "BT /F1 12 Tf 20 130 Td [(AB) -333.3333333333333 (C)] TJ ET";
        assert_eq!(extract(mixed, "/MediaBox [0 0 200 200]", &options()).plain(false, false, "none"), "AB C");
        let wide = "BT /F1 12 Tf 20 130 Td 6 Tc (ABC) Tj ET";
        assert_eq!(extract(wide, "/MediaBox [0 0 200 200]", &options()).plain(false, false, "none"), "A B C");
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
            assert_eq!(extract(content, "/MediaBox [0 0 200 200]", &options).plain(raw, false, "none"), "Axis");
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
                            bounds: [0.; 4], baseline: 0., size: 12.,
                        };
                        let mut first = Block { lines: vec![line(format!("hyphen{hyphen}"))], bounds: [0.; 4] };
                        let second = line(next.to_owned());
                        let blocks = if separate_blocks {
                            vec![first, Block { lines: vec![second], bounds: [0.; 4] }]
                        } else {
                            first.lines.push(second);
                            vec![first]
                        };
                        let page = TextPage { width: 100., height: 100., display_height: 100., blocks };
                        let joined = !separate_blocks && next == "ation" && (mode == "all" || (mode == "soft" && hyphen == "\u{ad}"));
                        let expected = if joined { "hyphenation".to_owned() }
                            else { format!("hyphen{hyphen}{}{next}", if separate_blocks { "\n\n" } else { "\n" }) };
                        assert_eq!(page.plain(false, false, mode), expected, "{hyphen:?} {mode} {next} blocks={separate_blocks}");
                    }
                }
            }
        }
    }
}
