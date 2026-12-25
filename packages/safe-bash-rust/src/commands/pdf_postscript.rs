// Ordinary opaque PDF painting, using the same decoded events as the rasterizer.
// Unsupported painting discards this page and keeps the bounded raster fallback.
use super::super::pdf_text_layout::Program;
use super::{BlendMode, Draw, PageSource, RasterOptions, Value, device_cmyk, pdf_glyph};
use std::collections::BTreeMap;

struct Writer {
    text: String,
    limit: usize,
    work: usize,
    tokens: super::super::Tokens,
}
impl Writer {
    fn push(&mut self, text: &str) -> Option<()> {
        if text.len() > self.limit.checked_sub(self.text.len())? {
            return None;
        }
        self.tokens.reserve(text.len().checked_mul(2)?)?;
        self.text.push_str(text);
        Some(())
    }
    fn path(&mut self, path: &mut String, points: &[f64], op: &str) -> Option<()> {
        self.work = self.work.checked_sub(points.len() + 1)?;
        if !points.iter().all(|n| n.is_finite()) {
            return None;
        }
        let line = format!(
            "{} {op}\n",
            points
                .iter()
                .map(f64::to_string)
                .collect::<Vec<_>>()
                .join(" ")
        );
        if line.len() > self.limit.checked_sub(path.len())? {
            return None;
        }
        self.tokens.reserve(line.len().checked_mul(2)?)?;
        path.push_str(&line);
        Some(())
    }
    fn paint(&mut self, path: &str, rgb: [f64; 3], op: &str) -> Option<()> {
        let [r, g, b] = rgb.map(|v| v.clamp(0., 1.));
        self.push(&format!("gsave\n{r} {g} {b} setrgbcolor\nnewpath\n"))?;
        self.push(path)?;
        self.push(op)?;
        self.push("\ngrestore\n")
    }
}
#[derive(Clone, Copy)]
struct Colors {
    fill: [f64; 3],
    stroke: [f64; 3],
    fill_space: usize,
    stroke_space: usize,
}

impl<'a> PageSource<'a> {
    pub(super) fn postscript_vectors(
        &mut self,
        page: &Value<'a>,
        viewport: [f64; 6],
        size: [f64; 2],
        opt: &RasterOptions<'_>,
    ) -> Option<Vec<u8>> {
        let [width, height] = size;
        if !size.iter().chain(viewport.iter()).all(|n| n.is_finite()) || width <= 0. || height <= 0.
        {
            return None;
        }
        let [pw, ph] = opt
            .paper
            .map_or(size, |[w, h]| if width > height { [h, w] } else { [w, h] });
        let scale = 1_f64.min(pw / width).min(ph / height);
        let (left, bottom) = ((pw - width * scale) / 2., (ph - height * scale) / 2.);
        let mut out = Writer {
            text: String::new(),
            limit: opt.limit,
            work: opt.limit.saturating_mul(4),
            tokens: self.objects.tokens.clone(),
        };
        out.push(&format!("<< /PageSize [{pw} {ph}] >> setpagedevice\ngsave\n{left} {bottom} translate\n{scale} {scale} scale\n0 0 {width} {height} rectclip\n[{}] concat\n", viewport.map(|v| v.to_string()).join(" ")))?;
        let mut colors = Colors {
            fill: [0.; 3],
            stroke: [0.; 3],
            fill_space: 1,
            stroke_space: 1,
        };
        let mut stack = Vec::new();
        let mut path = String::new();
        let mut current = None;
        let mut start = None;
        let mut clip = None;
        let mut faces = BTreeMap::new();
        self.draw_page(page, !opt.hide_annotations, false, |event, objects| {
            out.work = out.work.checked_sub(1)?;
            let (op, args, ctm) = match event {
                Draw::Transparency {
                    fill,
                    stroke,
                    blend,
                    ..
                } => {
                    return (fill.is_none_or(|a| a == 1.)
                        && stroke.is_none_or(|a| a == 1.)
                        && blend.is_none_or(|b| b == BlendMode::Normal))
                    .then_some(());
                }
                Draw::ClearMask => return Some(()),
                Draw::Overprint { fill, stroke, .. } => {
                    return (!fill.unwrap_or(false) && !stroke.unwrap_or(false)).then_some(());
                }
                Draw::Glyph {
                    code,
                    family,
                    program,
                    matrix: tm,
                    mode,
                    ..
                } => {
                    if mode == 3 || opt.hide_text {
                        return Some(());
                    }
                    if mode != 0 || !matches!(program, Program::Standard) {
                        return None;
                    }
                    let outline = pdf_glyph::outline(
                        &mut faces,
                        family,
                        program,
                        code,
                        objects,
                        &mut out.work,
                        |x, y| [x * tm[0] + y * tm[2] + tm[4], x * tm[1] + y * tm[3] + tm[5]],
                    )?;
                    let mut glyph = String::new();
                    for contour in outline {
                        for (i, point) in contour.iter().enumerate() {
                            out.path(&mut glyph, point, if i == 0 { "moveto" } else { "lineto" })?;
                        }
                        out.path(&mut glyph, &[], "closepath")?;
                    }
                    return out.paint(&glyph, colors.fill, "fill");
                }
                Draw::Operator(op, args, ctm) => (op, args, ctm),
                _ => return None,
            };
            let n = |i: usize| {
                let n = args.get(i)?.poppler_number()?;
                n.is_finite().then_some(n)
            };
            let point = |x, y| {
                [
                    x * ctm[0] + y * ctm[2] + ctm[4],
                    x * ctm[1] + y * ctm[3] + ctm[5],
                ]
            };
            match op {
                b"q" => {
                    out.tokens.reserve(std::mem::size_of::<Colors>())?;
                    stack.push(colors);
                    out.push("gsave\n")?;
                }
                b"Q" => {
                    if let Some(saved) = stack.pop() {
                        colors = saved;
                        out.push("grestore\n")?;
                    }
                }
                b"cs" | b"CS" => {
                    let space = match args.first()?.word()? {
                        b"/DeviceGray" => 1,
                        b"/DeviceRGB" => 3,
                        b"/DeviceCMYK" => 4,
                        _ => return None,
                    };
                    if op == b"cs" {
                        colors.fill_space = space;
                        colors.fill = if space == 4 {
                            device_cmyk([0., 0., 0., 1.])
                        } else {
                            [0.; 3]
                        };
                    } else {
                        colors.stroke_space = space;
                        colors.stroke = if space == 4 {
                            device_cmyk([0., 0., 0., 1.])
                        } else {
                            [0.; 3]
                        };
                    }
                }
                b"rg" | b"RG" | b"g" | b"G" | b"k" | b"K" | b"sc" | b"SC" | b"scn" | b"SCN" => {
                    let fill = op[0].is_ascii_lowercase();
                    let space = match op {
                        b"g" | b"G" => 1,
                        b"rg" | b"RG" => 3,
                        b"k" | b"K" => 4,
                        _ => {
                            if fill {
                                colors.fill_space
                            } else {
                                colors.stroke_space
                            }
                        }
                    };
                    let rgb = match space {
                        4 => device_cmyk([n(0)?, n(1)?, n(2)?, n(3)?]),
                        3 => [n(0)?, n(1)?, n(2)?],
                        _ => [n(0)?; 3],
                    };
                    if fill {
                        colors.fill = rgb;
                        colors.fill_space = space;
                    } else {
                        colors.stroke = rgb;
                        colors.stroke_space = space;
                    }
                }
                b"w" | b"J" | b"j" | b"M" => {
                    let value = n(0)?;
                    if value < 0.
                        || (matches!(op, b"J" | b"j") && ![0., 1., 2.].contains(&value))
                        || (op == b"M" && value < 1.)
                    {
                        return None;
                    }
                    let name = match op {
                        b"w" => "setlinewidth",
                        b"J" => "setlinecap",
                        b"j" => "setlinejoin",
                        _ => "setmiterlimit",
                    };
                    out.push(&format!("{value} {name}\n"))?;
                }
                b"d" => {
                    let Value::Array(dash) = args.first()? else {
                        return None;
                    };
                    let mut values = String::new();
                    let mut positive = false;
                    for v in dash {
                        let v = v.poppler_number()?;
                        if !v.is_finite() || v < 0. {
                            return None;
                        }
                        positive |= v > 0.;
                        out.path(&mut values, &[v], "")?;
                    }
                    if !dash.is_empty() && !positive {
                        return None;
                    }
                    out.push(&format!("[{values}] {} setdash\n", n(1)?))?;
                }
                b"m" | b"l" => {
                    let p = point(n(0)?, n(1)?);
                    if op == b"m" {
                        start = Some(p);
                    } else {
                        current?;
                    }
                    out.path(&mut path, &p, if op == b"m" { "moveto" } else { "lineto" })?;
                    current = Some(p);
                }
                b"re" => {
                    let (x, y, w, h) = (n(0)?, n(1)?, n(2)?, n(3)?);
                    for (i, p) in [
                        point(x, y),
                        point(x + w, y),
                        point(x + w, y + h),
                        point(x, y + h),
                    ]
                    .iter()
                    .enumerate()
                    {
                        out.path(&mut path, p, if i == 0 { "moveto" } else { "lineto" })?;
                    }
                    out.path(&mut path, &[], "closepath")?;
                    start = Some(point(x, y));
                    current = start;
                }
                b"h" => {
                    if current.is_some() {
                        out.path(&mut path, &[], "closepath")?;
                        current = start;
                    }
                }
                b"c" | b"v" | b"y" => {
                    current?;
                    let a = if op == b"v" {
                        current?
                    } else {
                        point(n(0)?, n(1)?)
                    };
                    let b = if op == b"v" {
                        point(n(0)?, n(1)?)
                    } else {
                        point(n(2)?, n(3)?)
                    };
                    let end = if op == b"c" {
                        point(n(4)?, n(5)?)
                    } else {
                        point(n(2)?, n(3)?)
                    };
                    out.path(
                        &mut path,
                        &[a[0], a[1], b[0], b[1], end[0], end[1]],
                        "curveto",
                    )?;
                    current = Some(end);
                }
                b"W" | b"W*" => clip = Some(op == b"W*"),
                b"n" | b"f" | b"F" | b"f*" | b"B" | b"B*" | b"b" | b"b*" | b"S" | b"s" => {
                    if matches!(op, b"s" | b"b" | b"b*") && current.is_some() {
                        out.path(&mut path, &[], "closepath")?;
                    }
                    if !matches!(op, b"n" | b"S" | b"s") {
                        out.paint(
                            &path,
                            colors.fill,
                            if op.ends_with(b"*") { "eofill" } else { "fill" },
                        )?;
                    }
                    if matches!(op, b"S" | b"s" | b"B" | b"B*" | b"b" | b"b*") {
                        if !ctm.iter().all(|n| n.is_finite())
                            || ctm[0] * ctm[3] - ctm[1] * ctm[2] == 0.
                        {
                            return None;
                        }
                        // The path is already in page space; only the pen uses this CTM.
                        out.paint(
                            &path,
                            colors.stroke,
                            &format!("[{}] concat\nstroke", ctm.map(|v| v.to_string()).join(" ")),
                        )?;
                    }
                    if let Some(even) = clip.take() {
                        out.push("newpath\n")?;
                        out.push(&path)?;
                        out.push(if even {
                            "eoclip\nnewpath\n"
                        } else {
                            "clip\nnewpath\n"
                        })?;
                    }
                    path.clear();
                    current = None;
                    start = None;
                }
                // Text positioning and font selection are handled by draw_page.
                b"cm" | b"gs" | b"BT" | b"ET" | b"Tf" | b"Tm" | b"Td" | b"TD" | b"T*" | b"Tc"
                | b"Tw" | b"Tz" | b"TL" | b"Ts" | b"Tr" | b"Tj" | b"TJ" | b"'" | b"\"" => {}
                _ => return None,
            }
            Some(())
        })?;
        if clip.is_some() || !stack.is_empty() {
            return None;
        }
        out.push("grestore\nshowpage\n")?;
        Some(out.text.into_bytes())
    }
}
