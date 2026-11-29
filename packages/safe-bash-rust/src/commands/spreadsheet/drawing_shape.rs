//! Worksheet text boxes. XML is data; only generated SVG leaves this module.
use super::*;
#[path = "drawing_shape_text.rs"]
mod text;

fn local(node: &Element) -> &str {
    node.tag.rsplit(':').next().unwrap_or("")
}

fn color(node: &Element, theme: &[Node]) -> Result<(String, f64), String> {
    let source = children(node)
        .find(|e| {
            e.namespace == MAIN
                && matches!(local(e), "srgbClr" | "sysClr" | "schemeClr" | "scrgbClr")
        })
        .ok_or("Missing drawing color")?;
    let mut channels = match local(source) {
        "scrgbClr" => {
            let channel = |key| -> Result<f64, String> {
                let n = number(source, key, 0.)? / 100000.;
                // scRGB components are linear, whereas SVG sRGB is gamma encoded.
                Ok(if n <= 0.0031308 {
                    n * 12.92
                } else {
                    1.055 * n.powf(1. / 2.4) - 0.055
                })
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
    };
    let mut alpha = 1.;
    for change in children(source).filter(|e| e.namespace == MAIN) {
        let n = number(change, "val", 100000.)? / 100000.;
        match local(change) {
            "alpha" => alpha = n,
            "alphaMod" => alpha *= n,
            "alphaOff" => alpha += n,
            "shade" => channels.iter_mut().for_each(|c| *c *= n),
            "tint" => channels.iter_mut().for_each(|c| *c = *c * n + 1. - n),
            // DrawingML luminance is HSL, not independent RGB components.
            "lumMod" | "lumOff" => {
                let low = channels.iter().copied().fold(1., f64::min);
                let high = channels.iter().copied().fold(0., f64::max);
                let luminance = (high + low) / 2.;
                let next = if local(change) == "lumMod" {
                    luminance * n
                } else {
                    luminance + n
                }
                .clamp(0., 1.);
                let old_chroma = high - low;
                let saturation = if old_chroma == 0. {
                    0.
                } else {
                    old_chroma / (1. - (2. * luminance - 1.).abs())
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
    let [r, g, b] = channels.map(|c| (c.clamp(0., 1.) * 255.).round() as u8);
    Ok((format!("#{r:02X}{g:02X}{b:02X}"), alpha.clamp(0., 1.)))
}

fn fill(
    node: &Element,
    theme: &[Node],
    fallback: &str,
    id: &str,
    [width, height]: [f64; 2],
    defs: &mut String,
    work: &mut usize,
) -> Result<(String, f64), String> {
    if child(node, MAIN, "noFill").is_some() {
        return Ok(("none".into(), 1.));
    }
    if let Some(solid) = child(node, MAIN, "solidFill") {
        return color(solid, theme);
    }
    if let Some(gradient) = child(node, MAIN, "gradFill") {
        let linear = child(gradient, MAIN, "lin")
            .ok_or("Nonlinear drawing gradient cannot be displayed yet")?;
        let angle = number(linear, "ang", 0.)? / 60000.;
        let (dy, dx) = angle.to_radians().sin_cos();
        let extent = dx.abs() + dy.abs();
        let [x, y] = [dx * extent / 2., dy * extent / 2.];
        write!(
            defs,
            r#"<linearGradient id="{id}" gradientUnits="userSpaceOnUse" x1="{:.6}" y1="{:.6}" x2="{:.6}" y2="{:.6}">"#,
            (0.5 - x) * width,
            (0.5 - y) * height,
            (0.5 + x) * width,
            (0.5 + y) * height
        )
        .unwrap();
        let stops = child(gradient, MAIN, "gsLst").ok_or("Missing gradient stops")?;
        for stop in children(stops).filter(|e| e.namespace == MAIN && local(e) == "gs") {
            pay(work, 256)?;
            let offset = number(stop, "pos", 0.)? / 100000.;
            let (paint, alpha) = color(stop, theme)?;
            write!(
                defs,
                r#"<stop offset="{:.6}" stop-color="{paint}" stop-opacity="{alpha:.6}"/>"#,
                offset.clamp(0., 1.)
            )
            .unwrap();
        }
        defs.push_str("</linearGradient>");
        return Ok((format!("url(#{id})"), 1.));
    }
    if child(node, MAIN, "pattFill").is_some() || child(node, MAIN, "blipFill").is_some() {
        return Err("Drawing fill cannot be displayed yet".into());
    }
    Ok((fallback.into(), 1.))
}

#[allow(clippy::too_many_arguments)]
pub(super) fn render(
    book: &Spreadsheet,
    sheet: usize,
    node: &Element,
    [width, height]: [f64; 2],
    geometry: &office_package_rust::geometry::Geometry,
    theme: &[Node],
    ordinal: usize,
    work: &mut usize,
) -> Result<String, String> {
    let shape = child(node, DRAWING, "spPr").ok_or("Missing drawing shape properties")?;
    let mut defs = String::new();
    let (paint, alpha) = fill(
        shape,
        theme,
        "none",
        &format!("shape-fill-{ordinal}"),
        [width, height],
        &mut defs,
        work,
    )?;
    let line = child(shape, MAIN, "ln");
    let (stroke, stroke_alpha) = line
        .map(|line| {
            fill(
                line,
                theme,
                "none",
                &format!("shape-line-{ordinal}"),
                [width, height],
                &mut defs,
                work,
            )
        })
        .transpose()?
        .unwrap_or(("none".into(), 1.));
    let stroke_width = line
        .map(|line| number(line, "w", 9525.))
        .transpose()?
        .unwrap_or(0.)
        / 9525.;
    if stroke_width < 0. {
        return Err("Invalid drawing outline width".into());
    }
    let dash = line
        .and_then(|e| child(e, MAIN, "prstDash"))
        .and_then(|e| attr(e, "val"))
        .unwrap_or("solid");
    let pattern: &[f64] = match dash {
        "solid" => &[],
        "dot" | "sysDot" => &[1., 1.],
        "dash" => &[4., 3.],
        "sysDash" => &[3., 1.],
        "lgDash" => &[8., 3.],
        "dashDot" => &[4., 3., 1., 3.],
        "lgDashDot" => &[8., 3., 1., 3.],
        "lgDashDotDot" => &[8., 3., 1., 3., 1., 3.],
        "sysDashDot" => &[3., 1., 1., 1.],
        "sysDashDotDot" => &[3., 1., 1., 1., 1., 1.],
        _ => return Err("Unsupported drawing outline dash".into()),
    };
    let dash = pattern
        .iter()
        .map(|value| format!("{:.3}", value * stroke_width))
        .collect::<Vec<_>>()
        .join(" ");
    let mut paths = String::new();
    for (index, part) in geometry.paths.iter().enumerate() {
        use document_ast_rust::vector::PathSegment;
        use office_package_rust::geometry::Fill;
        let mut data = String::new();
        for segment in &part.path.segments {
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
        let fill = if part.fill == Fill::None {
            "none"
        } else {
            &paint
        };
        let stroke = if part.stroke { &stroke } else { "none" };
        let shade = match part.fill {
            Fill::Darken => Some((0.6, 0.)),
            Fill::DarkenLess => Some((0.8, 0.)),
            Fill::Lighten => Some((0.6, 0.4)),
            Fill::LightenLess => Some((0.8, 0.2)),
            _ => None,
        };
        let outline = format!(
            r#"stroke="{stroke}" stroke-opacity="{stroke_alpha:.6}" stroke-width="{stroke_width:.3}" stroke-dasharray="{dash}""#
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
            write!(paths,r#"<path d="{data}" fill="{fill}" fill-rule="evenodd" fill-opacity="{alpha:.6}" stroke="none" filter="url(#{id})"/>"#).unwrap();
            if stroke != "none" {
                write!(paths, r#"<path d="{data}" fill="none" {outline}/>"#).unwrap();
            }
        } else {
            pay(work, 512 + data.len())?;
            write!(paths,r#"<path d="{data}" fill="{fill}" fill-rule="evenodd" fill-opacity="{alpha:.6}" {outline}/>"#).unwrap();
        }
    }
    let body = text::render(
        book,
        sheet,
        node,
        theme,
        geometry.text_bounds.map(|n| n * 4. / 3.),
        ordinal,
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
