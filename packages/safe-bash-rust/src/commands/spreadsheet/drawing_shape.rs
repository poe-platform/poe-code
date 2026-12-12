//! Worksheet text boxes. XML is data; only generated SVG leaves this module.
#[path = "drawing_line.rs"]
mod line_geometry;
use super::*;
#[path = "drawing_gradient.rs"]
mod gradient;
#[path = "drawing_shape_text.rs"]
pub(in crate::commands::spreadsheet) mod text;

fn local(node: &Element) -> &str {
    node.tag.rsplit(':').next().unwrap_or("")
}

// Apache POI DrawPaint: shade/tint operate in linear scRGB; HSL modulation
// operates in sRGB. Keep intermediate channels unrounded for placeholder colors.
fn srgb(value: f64) -> f64 {
    if value <= 0.0031308 {
        value * 12.92
    } else {
        1.055 * value.powf(1. / 2.4) - 0.055
    }
}
fn linear(value: f64) -> f64 {
    if value <= 0.04045 {
        value / 12.92
    } else {
        ((value + 0.055) / 1.055).powf(2.4)
    }
}
fn color_components(
    node: &Element,
    theme: &[Node],
    placeholder: Option<&Element>,
) -> Result<([f64; 3], f64), String> {
    let source = children(node)
        .find(|e| {
            e.namespace == MAIN
                && matches!(local(e), "srgbClr" | "sysClr" | "schemeClr" | "scrgbClr")
        })
        .ok_or("Missing drawing color")?;
    let inherited = if local(source) == "schemeClr" && attr(source, "val") == Some("phClr") {
        Some(color_components(
            placeholder.ok_or("Missing drawing placeholder color")?,
            theme,
            None,
        )?)
    } else {
        None
    };
    let mut alpha = inherited.as_ref().map_or(1., |(_, alpha)| *alpha);
    let mut channels = if let Some((channels, _)) = inherited {
        channels
    } else {
        match local(source) {
            "scrgbClr" => {
                let channel = |key| -> Result<f64, String> {
                    let n = number(source, key, 0.)? / 100000.;
                    // scRGB components are linear, whereas SVG sRGB is gamma encoded.
                    Ok(srgb(n.clamp(0., 1.)))
                };
                [channel("r")?, channel("g")?, channel("b")?]
            }
            _ => {
                let value = if local(source) == "schemeClr" {
                    let name = match attr(source, "val").ok_or("Missing theme color")? {
                        "bg1" => "lt1",
                        "tx1" => "dk1",
                        "bg2" => "lt2",
                        "tx2" => "dk2",
                        name => name,
                    };
                    let scheme = super::super::super::drawings::walk(theme)
                        .find(|e| e.namespace == MAIN && local(e) == "clrScheme");
                    scheme
                        .and_then(|scheme| child(scheme, MAIN, name))
                        .and_then(|entry| children(entry).find(|e| e.namespace == MAIN))
                        .and_then(|entry| {
                            attr(
                                entry,
                                if local(entry) == "sysClr" {
                                    "lastClr"
                                } else {
                                    "val"
                                },
                            )
                        })
                        .or(match name {
                            "lt1" => Some("FFFFFF"),
                            "dk1" => Some("000000"),
                            _ => None,
                        })
                        .ok_or("Unsupported drawing theme color")?
                } else {
                    attr(
                        source,
                        if local(source) == "sysClr" {
                            "lastClr"
                        } else {
                            "val"
                        },
                    )
                    .ok_or("Missing RGB color")?
                };
                if value.len() != 6 || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err("Invalid drawing color".into());
                }
                [0, 2, 4].map(|i| u8::from_str_radix(&value[i..i + 2], 16).unwrap() as f64 / 255.)
            }
        }
    };
    for change in children(source).filter(|e| e.namespace == MAIN) {
        let n = number(change, "val", 100000.)? / 100000.;
        match local(change) {
            "alpha" => alpha = n,
            "alphaMod" => alpha *= n,
            "alphaOff" => alpha += n,
            "shade" => channels
                .iter_mut()
                .for_each(|c| *c = srgb((linear(*c) * n).clamp(0., 1.))),
            "tint" => channels
                .iter_mut()
                .for_each(|c| *c = srgb((linear(*c) * n + 1. - n).clamp(0., 1.))),
            // DrawingML luminance is HSL, not independent RGB components.
            "lumMod" | "lumOff" | "satMod" => {
                let low = channels.iter().copied().fold(1., f64::min);
                let high = channels.iter().copied().fold(0., f64::max);
                let luminance = (high + low) / 2.;
                let next = if local(change) == "lumMod" {
                    luminance * n
                } else if local(change) == "lumOff" {
                    luminance + n
                } else {
                    luminance
                }
                .clamp(0., 1.);
                let old_chroma = high - low;
                let saturation = if old_chroma == 0. {
                    0.
                } else {
                    old_chroma / (1. - (2. * luminance - 1.).abs())
                };
                let saturation = if local(change) == "satMod" {
                    (saturation * n).clamp(0., 1.)
                } else {
                    saturation
                };
                let chroma = (1. - (2. * next - 1.).abs()) * saturation;
                for c in &mut channels {
                    *c = if old_chroma == 0. {
                        next
                    } else {
                        (*c - luminance) * chroma / old_chroma + next
                    };
                }
            }
            _ => return Err("Drawing color transform cannot be displayed yet".into()),
        }
    }
    Ok((channels, alpha.clamp(0., 1.)))
}
pub(in crate::commands::spreadsheet) fn color(
    node: &Element,
    theme: &[Node],
    placeholder: Option<&Element>,
) -> Result<(String, f64), String> {
    let (channels, alpha) = color_components(node, theme, placeholder)?;
    let [r, g, b] = channels.map(|c| (c.clamp(0., 1.) * 255.).round() as u8);
    Ok((format!("#{r:02X}{g:02X}{b:02X}"), alpha))
}

#[allow(clippy::too_many_arguments)]
pub(in crate::commands::spreadsheet) fn fill(
    node: Option<&Element>,
    theme: &[Node],
    placeholder: Option<&Element>,
    id: &str,
    [left, top, width, height]: [f64; 4],
    paint_bounds: [f64; 4],
    defs: &mut String,
    work: &mut usize,
) -> Result<(String, f64), String> {
    let Some(node) = node else {
        return Ok(("none".into(), 1.));
    };
    if local(node) == "noFill" {
        return Ok(("none".into(), 1.));
    }
    if local(node) == "solidFill" {
        return color(node, theme, placeholder);
    }
    if local(node) == "gradFill" {
        let gradient = node;
        let source = child(gradient, MAIN, "gsLst").ok_or("Missing gradient stops")?;
        let mut stops = Vec::new();
        for stop in children(source).filter(|e| e.namespace == MAIN && local(e) == "gs") {
            pay(work, 256)?;
            let (paint, alpha) = color(stop, theme, placeholder)?;
            stops.push((percent(Some(stop), "pos")?.clamp(0., 1.), paint, alpha));
        }
        // Office accepts out-of-order stops. Stable sorting preserves hard
        // edges at equal offsets, including numerically equal signed zeros.
        stops.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
        let mut stops_xml = String::new();
        for (offset, paint, alpha) in &stops {
            write!(stops_xml, r#"<stop offset="{offset:.6}" stop-color="{paint}" stop-opacity="{alpha:.6}"/>"#).unwrap();
        }
        if let Some(path) = child(gradient, MAIN, "path").filter(|p| attr(p, "path") == Some("rect")) {
            if stops.is_empty() { return Ok(("none".into(), 1.)); }
            pay(work, stops_xml.len().saturating_mul(8).saturating_add(8192))?;
            gradient::rectangular(gradient, path, [left, top, width, height], paint_bounds,
                &stops, id, defs)?;
            return Ok((format!("url(#{id})"), 1.));
        }
        let kind = if let Some(linear) = child(gradient, MAIN, "lin") {
            let angle = number(linear, "ang", 0.)? / 60000.;
            let (dy, dx) = angle.to_radians().sin_cos();
            let extent = dx.abs() + dy.abs();
            let [x, y] = [dx * extent / 2., dy * extent / 2.];
            write!(
                defs,
                r#"<linearGradient id="{id}" gradientUnits="userSpaceOnUse" x1="{:.6}" y1="{:.6}" x2="{:.6}" y2="{:.6}">"#,
                left + (0.5 - x) * width,
                top + (0.5 - y) * height,
                left + (0.5 + x) * width,
                top + (0.5 + y) * height
            )
            .unwrap();
            "linearGradient"
        } else if let Some(path) =
            child(gradient, MAIN, "path").filter(|path| attr(path, "path") == Some("circle"))
        {
            // DrawingML uses a circle circumscribing tileRect, in logical shape
            // coordinates. Scaling a unit circle to the bounding box would
            // incorrectly produce an ellipse on non-square shapes.
            let tile = child(gradient, MAIN, "tileRect");
            let x = left + percent(tile, "l")? * width;
            let y = top + percent(tile, "t")? * height;
            let w = (1. - percent(tile, "r")? - percent(tile, "l")?) * width;
            let h = (1. - percent(tile, "b")? - percent(tile, "t")?) * height;
            let (cx, cy, r) = (x + w / 2., y + h / 2., w.hypot(h) / 2.);
            // Microsoft's published focus algorithm: P = X' + D'*(X'-X)/(D-D').
            // Empty/inverted focus rectangles keep their origin on that axis.
            // Use logical bounds, unaffected by strokes, shadows or glow.
            let focus = child(path, MAIN, "fillToRect");
            let axis = |origin: f64, size: f64, near, far| -> Result<f64, String> {
                let inset = percent(focus, near)? * size;
                let inner = (1. - percent(focus, near)? - percent(focus, far)?) * size;
                let difference = size - inner;
                let shift = if inner > 0. && difference.abs() > 2. * f64::EPSILON {
                    inner * (inset / difference)
                } else {
                    0.
                };
                Ok(origin + inset + shift)
            };
            let fx = axis(left, width, "l", "r")?;
            let fy = axis(top, height, "t", "b")?;
            if w <= 0.
                || h <= 0.
                || r <= 0.
                || ![w, h, cx, cy, r, fx, fy].iter().all(|v| v.is_finite())
            {
                return Err("Invalid circular gradient bounds".into());
            }
            write!(defs, r#"<radialGradient id="{id}" gradientUnits="userSpaceOnUse" cx="{cx:.6}" cy="{cy:.6}" r="{r:.6}" fx="{fx:.6}" fy="{fy:.6}">"#).unwrap();
            "radialGradient"
        } else {
            return Err("Drawing gradient path cannot be displayed yet".into());
        };
        defs.push_str(&stops_xml);
        write!(defs, "</{kind}>").unwrap();
        return Ok((format!("url(#{id})"), 1.));
    }
    Err("Drawing fill cannot be displayed yet".into())
}

pub(in crate::commands::spreadsheet) fn paint_source(node: &Element) -> Option<&Element> {
    children(node).find(|e| {
        e.namespace == MAIN
            && matches!(
                local(e),
                "noFill" | "solidFill" | "gradFill" | "pattFill" | "blipFill" | "grpFill"
            )
    })
}

fn theme_entry<'a>(
    reference: Option<&Element>,
    theme: &'a [Node],
    mut list: &str,
    work: &mut usize,
) -> Result<Option<&'a Element>, String> {
    let Some(reference) = reference else {
        return Ok(None);
    };
    let mut index = attr(reference, "idx")
        .ok_or("Missing drawing style index")?
        .parse::<u32>()
        .map_err(|_| "Invalid drawing style index")?;
    if index == 0 || (list == "fillStyleLst" && index == 1000) {
        return Ok(None);
    }
    if list == "fillStyleLst" && index > 1000 {
        list = "bgFillStyleLst";
        index -= 1000;
    }
    for node in super::super::super::drawings::walk(theme) {
        pay(work, 64)?;
        if node.namespace == MAIN && local(node) == "fmtScheme" {
            return child(node, MAIN, list)
                .and_then(|items| {
                    children(items)
                        .filter(|e| e.namespace == MAIN)
                        .nth(index as usize - 1)
                })
                .map(Some)
                .ok_or_else(|| "Missing drawing theme style".into());
        }
    }
    Err("Missing drawing theme style".into())
}

pub(super) struct Shape<'a> {
    pub geometry: office_package_rust::geometry::Geometry,
    outlines: Vec<office_package_rust::geometry::PaintedPath>,
    line: Option<&'a Element>,
    inherited_line: Option<&'a Element>,
    stroke: document_ast_rust::vector::Stroke,
}

pub(super) fn prepare<'a>(
    node: &'a Element,
    theme: &'a [Node],
    [width, height]: [f64; 2],
    work: &mut usize,
) -> Result<Shape<'a>, String> {
    let properties = child(node, DRAWING, "spPr").ok_or("Missing drawing shape properties")?;
    let source = child(properties, MAIN, "custGeom")
        .or_else(|| child(properties, MAIN, "prstGeom"))
        .ok_or("Missing drawing shape geometry")?;
    let mut geometry =
        office_package_rust::geometry::read(source, width * 0.75, height * 0.75, work)?;
    let line = child(properties, MAIN, "ln");
    let line_ref = child(node, DRAWING, "style").and_then(|e| child(e, MAIN, "lnRef"));
    let complete_line = line.is_some_and(|line| {
        child(line, MAIN, "noFill").is_some()
            || (paint_source(line).is_some()
                && attr(line, "w").is_some()
                && (child(line, MAIN, "prstDash").is_some()
                    || child(line, MAIN, "custDash").is_some()))
    });
    let inherited_line = if line.is_some_and(|line| child(line, MAIN, "noFill").is_some()) {
        None
    } else if complete_line {
        // Fully authored paint does not require a valid theme. If a style is
        // available, its unspecified decorations still participate in inheritance.
        theme_entry(line_ref, theme, "lnStyleLst", work).unwrap_or(None)
    } else {
        theme_entry(line_ref, theme, "lnStyleLst", work)?
    };
    let stroke_width = line
        .filter(|e| attr(e, "w").is_some())
        .or(inherited_line)
        .or(line)
        .map(|e| number(e, "w", 9525.))
        .transpose()?
        .unwrap_or(0.)
        / 9525.;
    if !(0. ..=1e6).contains(&stroke_width) {
        return Err("Invalid drawing outline width".into());
    }
    let ends = ["headEnd", "tailEnd"].map(|name| {
        line.and_then(|e| child(e, MAIN, name))
            .or_else(|| inherited_line.and_then(|e| child(e, MAIN, name)))
    });
    let visible = line
        .and_then(paint_source)
        .or_else(|| inherited_line.and_then(paint_source))
        .is_some_and(|paint| local(paint) != "noFill");
    let stroke = if visible {
        line_geometry::read(&[line, inherited_line], stroke_width * 0.75, work)?
    } else {
        document_ast_rust::vector::Stroke {
            width: stroke_width * 0.75,
            ..Default::default()
        }
    };
    let mut outlines = Vec::new();
    let mut markers = Vec::new();
    if visible {
        let compound = line
            .and_then(|e| attr(e, "cmpd"))
            .or_else(|| inherited_line.and_then(|e| attr(e, "cmpd")))
            .unwrap_or("sng");
        for path in geometry.paths.iter_mut().filter(|p| p.stroke) {
            markers.extend(office_package_rust::geometry::line_ends(
                &path.path,
                stroke.width,
                ends,
                work,
            )?);
            if let Some(contour) =
                office_package_rust::geometry::compound_line(&path.path, &stroke, compound, work)?
            {
                outlines.push(office_package_rust::geometry::PaintedPath {
                    path: contour,
                    fill: office_package_rust::geometry::Fill::Normal,
                    stroke: false,
                });
                path.stroke = false;
            }
        }
    }
    // Compound bands fit inside the existing stroke envelope. Only line ends
    // can extend it; counting the filled bands here would pad the stroke twice.
    for marker in &markers {
        for segment in &marker.path.segments {
            use document_ast_rust::vector::PathSegment;
            pay(work, 64)?;
            let points: &[f64] = match segment {
                PathSegment::MoveTo(p) | PathSegment::LineTo(p) => p,
                PathSegment::CurveTo(p) => p,
                PathSegment::Close => continue,
            };
            for point in points.as_chunks::<2>().0 {
                for axis in 0..2 {
                    geometry.bounds[axis] = geometry.bounds[axis].min(point[axis]);
                    geometry.bounds[axis + 2] = geometry.bounds[axis + 2].max(point[axis]);
                }
            }
        }
    }
    outlines.extend(markers);
    if visible {
        // The raster bounds include caps and the chosen join's maximum reach.
        let mut reach = if stroke.line_join == document_ast_rust::vector::LineJoin::Miter {
            stroke.miter_limit
        } else {
            1.
        };
        if stroke.line_cap == document_ast_rust::vector::LineCap::Square {
            reach = reach.max(std::f64::consts::SQRT_2);
        }
        // Keep an antialiasing pixel around the stroke. SVG intrinsic dimensions
        // round down, so this also keeps zero-axis hairline images nonempty.
        let padding = stroke.width * reach / 2. + 0.75;
        for axis in 0..2 {
            geometry.bounds[axis] -= padding;
            geometry.bounds[axis + 2] += padding;
        }
    }
    Ok(Shape {
        geometry,
        outlines,
        line,
        inherited_line,
        stroke,
    })
}

#[allow(clippy::too_many_arguments)]
pub(super) fn render(
    book: &Spreadsheet,
    sheet: usize,
    node: &Element,
    [width, height]: [f64; 2],
    prepared: &Shape<'_>,
    theme: &[Node],
    ordinal: usize,
    work: &mut usize,
) -> Result<String, String> {
    let shape = child(node, DRAWING, "spPr").ok_or("Missing drawing shape properties")?;
    let style = child(node, DRAWING, "style");
    let fill_ref = style.and_then(|e| child(e, MAIN, "fillRef"));
    let line_ref = style.and_then(|e| child(e, MAIN, "lnRef"));
    let explicit_fill = paint_source(shape);
    let inherited_fill = if explicit_fill.is_none() {
        theme_entry(fill_ref, theme, "fillStyleLst", work)?
    } else {
        None
    };
    let geometry = &prepared.geometry;
    let line = prepared.line;
    let inherited_line = prepared.inherited_line;
    let stroke_width = prepared.stroke.width * 4. / 3.;
    let mut defs = String::new();
    let (paint, alpha) = fill(
        explicit_fill.or(inherited_fill),
        theme,
        fill_ref,
        &format!("shape-fill-{ordinal}"),
        [0., 0., width, height],
        geometry.bounds.map(|v| v * 4. / 3.),
        &mut defs,
        work,
    )?;
    let (stroke, stroke_alpha) = fill(
        line.and_then(paint_source)
            .or_else(|| inherited_line.and_then(paint_source)),
        theme,
        line_ref,
        &format!("shape-line-{ordinal}"),
        [0., 0., width, height],
        geometry.bounds.map(|v| v * 4. / 3.),
        &mut defs,
        work,
    )?;
    use document_ast_rust::vector::{LineCap, LineJoin};
    let cap = match prepared.stroke.line_cap {
        LineCap::Butt => "butt",
        LineCap::Round => "round",
        LineCap::Square => "square",
    };
    let join = match prepared.stroke.line_join {
        LineJoin::Miter => "miter",
        LineJoin::Round => "round",
        LineJoin::Bevel => "bevel",
    };
    let miter = prepared.stroke.miter_limit;
    pay(work, prepared.stroke.dash.len().saturating_mul(64))?;
    let dash = prepared
        .stroke
        .dash
        .iter()
        .map(|v| format!("{:.3}", v * 4. / 3.))
        .collect::<Vec<_>>()
        .join(" ");
    let mut paths = String::new();
    for (index, (part, marker)) in geometry
        .paths
        .iter()
        .map(|p| (p, false))
        .chain(prepared.outlines.iter().map(|p| (p, true)))
        .enumerate()
    {
        use office_package_rust::geometry::Fill;
        let data = path_data(&part.path, work)?;
        let fill = if part.fill == Fill::None {
            "none"
        } else if marker {
            &stroke
        } else {
            &paint
        };
        let alpha = if marker { stroke_alpha } else { alpha };
        let rule = if part.path.rule == document_ast_rust::vector::FillRule::EvenOdd {
            "evenodd"
        } else {
            "nonzero"
        };
        let dash = if marker { "" } else { &dash };
        let stroke = if part.stroke { &stroke } else { "none" };
        let shade = match part.fill {
            Fill::Darken => Some((0.6, 0.)),
            Fill::DarkenLess => Some((0.8, 0.)),
            Fill::Lighten => Some((0.6, 0.4)),
            Fill::LightenLess => Some((0.8, 0.2)),
            _ => None,
        };
        let outline = format!(
            r#"stroke="{stroke}" stroke-opacity="{stroke_alpha:.6}" stroke-width="{stroke_width:.3}" stroke-dasharray="{dash}" stroke-linecap="{cap}" stroke-linejoin="{join}" stroke-miterlimit="{miter:.3}""#
        );
        if let Some((slope, intercept)) = shade.filter(|_| fill != "none") {
            pay(work, 1024 + data.len().saturating_mul(2))?;
            let id = format!("shape-shade-{ordinal}-{index}");
            write!(
                defs,
                r#"<filter id="{id}" color-interpolation-filters="linearRGB"><feComponentTransfer>"#
            )
            .unwrap();
            for channel in ["R", "G", "B"] {
                write!(
                    defs,
                    r#"<feFunc{channel} type="linear" slope="{slope}" intercept="{intercept}"/>"#
                )
                .unwrap();
            }
            defs.push_str("</feComponentTransfer></filter>");
            write!(paths,r#"<path d="{data}" fill="{fill}" fill-rule="{rule}" fill-opacity="{alpha:.6}" stroke="none" filter="url(#{id})"/>"#).unwrap();
            if stroke != "none" {
                write!(paths, r#"<path d="{data}" fill="none" {outline}/>"#).unwrap();
            }
        } else {
            pay(work, 512 + data.len())?;
            write!(paths,r#"<path d="{data}" fill="{fill}" fill-rule="{rule}" fill-opacity="{alpha:.6}" {outline}/>"#).unwrap();
        }
    }
    let body = text::render(
        book,
        sheet,
        node,
        theme,
        geometry.text_bounds.map(|n| n * 4. / 3.),
        &ordinal.to_string(),
        work,
    )?;
    pay(
        work,
        defs.len()
            .saturating_add(paths.len())
            .saturating_add(body.len())
            .saturating_add(1024),
    )?;
    Ok(format!(r#"<defs>{defs}</defs>{paths}{body}"#))
}

fn path_data(path: &document_ast_rust::vector::Path, work: &mut usize) -> Result<String, String> {
    use document_ast_rust::vector::PathSegment;
    let mut data = String::new();
    for segment in &path.segments {
        pay(work, 256)?;
        match segment {
            PathSegment::MoveTo([x, y]) => {
                write!(data, "M{:.6} {:.6}", x * 4. / 3., y * 4. / 3.).unwrap()
            }
            PathSegment::LineTo([x, y]) => {
                write!(data, "L{:.6} {:.6}", x * 4. / 3., y * 4. / 3.).unwrap()
            }
            PathSegment::CurveTo([a, b, c, d, x, y]) => write!(
                data,
                "C{:.6} {:.6} {:.6} {:.6} {:.6} {:.6}",
                a * 4. / 3.,
                b * 4. / 3.,
                c * 4. / 3.,
                d * 4. / 3.,
                x * 4. / 3.,
                y * 4. / 3.
            )
            .unwrap(),
            PathSegment::Close => data.push('Z'),
        }
    }
    Ok(data)
}

// Render chart strokes with the same DrawingML paint and line geometry as shapes.
#[derive(Default)]
pub(in crate::commands::spreadsheet) struct ChartOutline {
    pub defs: String,
    pub attributes: String,
    pub geometry: document_ast_rust::vector::Stroke,
    pub paint: String,
}

#[allow(clippy::too_many_arguments)]
pub(in crate::commands::spreadsheet) fn chart_outline(
    line: [Option<&Element>; 2],
    automatic: Option<(&Element, &Element, f64)>,
    fallback: &str,
    theme: &[Node],
    id: &str,
    bounds: [f64; 4],
    work: &mut usize,
) -> Result<ChartOutline, String> {
    pay(work, 256)?;
    let lines = [line[0], line[1], automatic.map(|(line, _, _)| line)];
    let mut defs = String::new();
    let width_pt = if let Some(line) = line.iter().flatten().find(|e| attr(e, "w").is_some()) {
        number(line, "w", 9525.)? / 12700.
    } else if let Some((line, _, multiplier)) = automatic {
        number(line, "w", 9525.)? * multiplier / 12700.
    } else {
        line.iter().flatten().next().map(|e| number(e, "w", 9525.)).transpose()?.unwrap_or(0.) / 12700.
    };
    if !(0. ..=750000.).contains(&width_pt) { return Err("Invalid chart outline width".into()); }
    let source = lines.iter().flatten().find_map(|e| paint_source(e));
    let no_fill = source.map_or(fallback == "none", |p| local(p) == "noFill");
    let outline = if no_fill { Default::default() }
        else { line_geometry::read(&lines, width_pt, work)? };
    let mut ends_geometry = Vec::new();
    if !no_fill {
        use document_ast_rust::vector::{Path, PathSegment};
        use office_package_rust::geometry::line_ends;
        for (index, name) in ["headEnd", "tailEnd"].into_iter().enumerate() {
            let Some(end) = lines.iter().flatten().find_map(|e| child(e, MAIN, name)) else { continue };
            // Each marker's tip is at the origin; SVG supplies the real endpoint
            // and tangent, so horizontal, vertical and curved paths share geometry.
            let path = Path {
                segments: vec![PathSegment::MoveTo([-(index as f64), 0.]),
                    PathSegment::LineTo([1. - index as f64, 0.])],
                ..Default::default()
            };
            let mut ends = [None; 2];
            ends[index] = Some(end);
            let Some(part) = line_ends(&path, outline.width, ends, work)?.into_iter().next() else { continue };
            ends_geometry.push((index, name, part));
        }
    }
    let reach = if outline.line_join == document_ast_rust::vector::LineJoin::Miter {
        outline.miter_limit
    } else { 1. };
    let padding = outline.width * reach.max(std::f64::consts::SQRT_2) * 2. / 3. + 1.;
    let mut paint_bounds = [bounds[0] - padding, bounds[1] - padding,
        bounds[0] + bounds[2] + padding, bounds[1] + bounds[3] + padding];
    for (_, _, part) in &ends_geometry {
        use document_ast_rust::vector::PathSegment;
        for segment in &part.path.segments {
            let points: &[f64] = match segment {
                PathSegment::MoveTo(p) | PathSegment::LineTo(p) => p,
                PathSegment::CurveTo(p) => p,
                PathSegment::Close => continue,
            };
            for point in points.as_chunks::<2>().0 {
                for axis in 0..2 {
                    paint_bounds[axis] = paint_bounds[axis].min(point[axis] * 4. / 3. - padding);
                    paint_bounds[axis+2] = paint_bounds[axis+2].max(point[axis] * 4. / 3. + padding);
                }
            }
        }
    }
    let (stroke, stroke_alpha) = if let Some(paint) = lines.iter().flatten().find_map(|e| paint_source(e)) {
        fill(Some(paint), theme, automatic.map(|(_, color, _)| color), &format!("outline-{id}"), bounds, paint_bounds, &mut defs, work)?
    } else { (fallback.to_owned(), 1.) };
    use document_ast_rust::vector::{LineCap, LineJoin};
    let cap = match outline.line_cap { LineCap::Butt => "butt", LineCap::Round => "round", LineCap::Square => "square" };
    let join = match outline.line_join { LineJoin::Miter => "miter", LineJoin::Round => "round", LineJoin::Bevel => "bevel" };
    pay(work, outline.dash.len().saturating_mul(64))?;
    let dash = outline.dash.iter().map(|v| format!("{:.3}", v * 4. / 3.)).collect::<Vec<_>>().join(" ");
    let mut markers = String::new();
    if stroke != "none" {
        use office_package_rust::geometry::Fill;
        for (index, name, part) in ends_geometry {
            pay(work, 1024 + stroke.len().saturating_mul(2) + id.len().saturating_mul(2))?;
            let data = path_data(&part.path, work)?;
            let marker_id = format!("outline-{id}-{name}");
            let fill = if part.fill == Fill::None { "none" } else { &stroke };
            let paint = if part.stroke { &stroke } else { "none" };
            write!(defs, r#"<marker id="{marker_id}" markerUnits="userSpaceOnUse" markerWidth="1" markerHeight="1" refX="0" refY="0" orient="auto" overflow="visible"><path d="{data}" fill="{fill}" fill-opacity="{stroke_alpha:.6}" stroke="{paint}" stroke-opacity="{stroke_alpha:.6}" stroke-width="{:.3}" stroke-linecap="{cap}" stroke-linejoin="{join}" stroke-miterlimit="{:.3}"/></marker>"#,
                outline.width * 4. / 3., outline.miter_limit).unwrap();
            write!(markers, r#" marker-{}="url(#{marker_id})""#, if index == 0 { "start" } else { "end" }).unwrap();
        }
    }
    Ok(ChartOutline { defs, attributes: format!(r#"stroke="{stroke}" stroke-opacity="{stroke_alpha:.6}" stroke-width="{:.3}" stroke-dasharray="{dash}" stroke-linecap="{cap}" stroke-linejoin="{join}" stroke-miterlimit="{:.3}"{markers}"#,
        outline.width * 4. / 3., outline.miter_limit),
        geometry: outline,
        // Glow uses only coverage and alpha; retain unrounded source opacity.
        paint: if stroke == "none" || stroke_alpha == 1. { stroke }
            else { format!("rgba(0,0,0,{stroke_alpha})") },
    })
}

// Glow expands the painted contour by half its radius, then blurs the other
// half (LibreOffice CreateGlowAlphaMask uses sigma = radius / 6). Round strokes
// on filled contours keep diagonal widths, original caps and miter corners.
pub(in crate::commands::spreadsheet) fn chart_glow(
    glow: &Element,
    paths: &[(&document_ast_rust::vector::Path, &str)],
    theme: &[Node],
    id: &str,
    work: &mut usize,
) -> Result<String, String> {
    use document_ast_rust::vector::PathSegment;
    let radius = number(glow, "rad", 0.)? / 9525.;
    if radius < 0. {
        return Err("Invalid chart glow radius".into());
    }
    if radius == 0. {
        return Ok(String::new());
    }
    let (color, alpha) = color(glow, theme, None)?;
    if alpha == 0. {
        return Ok(String::new());
    }
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for (path, _) in paths.iter().filter(|(_, paint)| *paint != "none") {
        for segment in &path.segments {
            pay(work, 64)?;
            let points: &[f64] = match segment {
                PathSegment::MoveTo(p) | PathSegment::LineTo(p) => p,
                PathSegment::CurveTo(p) => p,
                PathSegment::Close => continue,
            };
            for p in points.as_chunks::<2>().0 {
                bounds[0] = bounds[0].min(p[0] * 4. / 3.);
                bounds[1] = bounds[1].min(p[1] * 4. / 3.);
                bounds[2] = bounds[2].max(p[0] * 4. / 3.);
                bounds[3] = bounds[3].max(p[1] * 4. / 3.);
            }
        }
    }
    if !bounds.iter().all(|v| v.is_finite()) {
        return Ok(String::new());
    }
    let x = bounds[0] - radius;
    let y = bounds[1] - radius;
    let width = bounds[2] - bounds[0] + radius * 2.;
    let height = bounds[3] - bounds[1] + radius * 2.;
    // Charge the filter's raster surface as well as its bounded SVG output.
    pay(work, (width * height * 4.).ceil() as usize)?;
    pay(work, 1024 + id.len().saturating_mul(2))?;
    let mut body = String::new();
    for (path, paint) in paths.iter().filter(|(_, paint)| *paint != "none") {
        let data = path_data(path, work)?;
        // These are generated chart paints, never authored CSS. Keep the source
        // alpha once over the combined fill/stroke, including their overlap.
        let opacity = paint
            .strip_prefix("rgba(")
            .and_then(|s| s.strip_suffix(')'))
            .and_then(|s| s.rsplit(',').next())
            .unwrap_or("1");
        let rule = if path.rule == document_ast_rust::vector::FillRule::EvenOdd {
            "evenodd"
        } else {
            "nonzero"
        };
        pay(work, 256 + data.len() + opacity.len())?;
        write!(body, r#"<path d="{data}" fill="black" fill-rule="{rule}" stroke="black" stroke-width="{radius:.6}" stroke-linejoin="round" stroke-linecap="round" opacity="{opacity}"/>"#).unwrap();
    }
    Ok(format!(
        r#"<defs><filter id="{id}" filterUnits="userSpaceOnUse" x="{x:.6}" y="{y:.6}" width="{width:.6}" height="{height:.6}" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceAlpha" stdDeviation="{:.6}" result="blur"/><feFlood flood-color="{color}" flood-opacity="{alpha:.6}"/><feComposite in2="blur" operator="in"/></filter></defs><g filter="url(#{id})">{body}</g>"#,
        radius / 6.
    ))
}
