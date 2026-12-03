//! Display retained worksheet assets as bounded SVG without changing their XML.
use super::super::drawings::anchor_api::prints_with_sheet;
use super::super::{DrawingCoordinates, RenderedDrawing, Spreadsheet};
use super::*;
use std::fmt::Write;
#[path = "drawing_group.rs"]
mod group;
#[path = "drawing_shape.rs"]
pub(in crate::commands::spreadsheet) mod shape;

const DRAWING: &str = super::super::drawings::DRAWING;
const MAIN: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const CHART: &str = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MC: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const LIMIT: &str = "Drawing exceeds its rendering limit";

fn pay(work: &mut usize, amount: usize) -> Result<(), String> {
    let Some(remaining) = work.checked_sub(amount) else {
        *work = 0;
        return Err(LIMIT.into());
    };
    *work = remaining;
    Ok(())
}
fn child<'a>(node: &'a Element, namespace: &str, name: &str) -> Option<&'a Element> {
    children(node).find(|e| e.namespace == namespace && e.tag.rsplit(':').next() == Some(name))
}
fn namespace<'a>(scopes: &[&'a Element], prefix: &str) -> Option<&'a str> {
    let name = format!("xmlns:{prefix}");
    scopes.iter().rev().find_map(|e| attr(e, &name))
}
fn relation<'a>(node: &'a Element, scopes: &[&Element], name: &str) -> Option<&'a str> {
    node.attrs.iter().find_map(|(key, value)| {
        let (prefix, local) = key.split_once(':')?;
        (local == name && namespace(scopes, prefix) == Some(REL)).then_some(value.as_str())
    })
}
fn anchors<'a>(
    nodes: &'a [Node],
    scopes: &mut Vec<&'a Element>,
    active: bool,
    ordinal: &mut usize,
    found: &mut Vec<(usize, Vec<&'a Element>)>,
    work: &mut usize,
) -> Result<(), String> {
    for node in nodes {
        let Node::Element(node) = node else { continue };
        scopes.push(node);
        if is_anchor(node) {
            if active {
                pay(work, scopes.len().saturating_mul(16).saturating_add(128))?;
                found.push((*ordinal, scopes.clone()));
            }
            *ordinal += 1;
        } else if node.namespace == MC && node.tag.rsplit(':').next() == Some("AlternateContent") {
            let chosen = alternate(node, scopes);
            for branch in children(node) {
                scopes.push(branch);
                anchors(
                    &branch.children,
                    scopes,
                    active && chosen.is_some_and(|e| std::ptr::eq(e, branch)),
                    ordinal,
                    found,
                    work,
                )?;
                scopes.pop();
            }
        } else {
            anchors(&node.children, scopes, active, ordinal, found, work)?;
        }
        scopes.pop();
    }
    Ok(())
}
fn alternate<'a>(node: &'a Element, scopes: &mut Vec<&'a Element>) -> Option<&'a Element> {
    children(node)
        .find(|branch| {
            if branch.namespace != MC || branch.tag.rsplit(':').next() != Some("Choice") {
                return false;
            }
            let Some(requires) = attr(branch, "Requires").filter(|s| !s.trim().is_empty()) else {
                return false;
            };
            scopes.push(branch);
            let supported = requires
                .split_whitespace()
                .all(|prefix| matches!(namespace(scopes, prefix), Some(DRAWING | MAIN | CHART)));
            scopes.pop();
            supported
        })
        .or_else(|| child(node, MC, "Fallback"))
}
fn object(node: &Element) -> bool {
    node.namespace == DRAWING
        && matches!(
            node.tag.rsplit(':').next(),
            Some("pic" | "sp" | "graphicFrame" | "grpSp" | "cxnSp")
        )
}
fn hidden(node: &Element) -> bool {
    flag(
        children(node).find_map(|e| child(e, DRAWING, "cNvPr")),
        "hidden",
    )
}
fn xfrm(node: &Element) -> Option<&Element> {
    match node.tag.rsplit(':').next() {
        Some("graphicFrame") => child(node, DRAWING, "xfrm"),
        Some("grpSp") => child(node, DRAWING, "grpSpPr").and_then(|n| child(n, MAIN, "xfrm")),
        _ => child(node, DRAWING, "spPr").and_then(|n| child(n, MAIN, "xfrm")),
    }
}
fn intersects([x, y, w, h]: [f64; 4], area: [f64; 4]) -> bool {
    w > 0.
        && h > 0.
        && x + w > area[0]
        && y + h > area[1]
        && x < area[0] + area[2]
        && y < area[1] + area[3]
}
fn number(node: &Element, key: &str, default: f64) -> Result<f64, String> {
    attr(node, key).map_or(Ok(default), |s| {
        s.parse::<f64>()
            .ok()
            .filter(|n| n.is_finite())
            .ok_or_else(|| "Invalid drawing number".into())
    })
}
fn percent(node: Option<&Element>, key: &str) -> Result<f64, String> {
    let Some(source) = node.and_then(|n| attr(n, key)) else {
        return Ok(0.);
    };
    let (source, scale) = source
        .strip_suffix('%')
        .map_or((source, 100000.), |s| (s, 100.));
    source
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite())
        .map(|n| n / scale)
        .ok_or_else(|| "Invalid image crop".into())
}
fn flag(node: Option<&Element>, key: &str) -> bool {
    matches!(node.and_then(|n| attr(n, key)), Some("1" | "true"))
}
fn transform(
    node: &Element,
    bounds: &mut [f64; 4],
    content: Option<[f64; 4]>,
    clip: Option<[f64; 4]>,
) -> Result<(String, String), String> {
    let xfrm = xfrm(node);
    let rotation = xfrm.map_or(Ok(0.), |n| number(n, "rot", 0.))? / 60000.;
    let [x, y, w, h] = *bounds;
    let (sin, cos) = rotation.to_radians().sin_cos();
    let horizontal = if flag(xfrm, "flipH") { -1 } else { 1 };
    let vertical = if flag(xfrm, "flipV") { -1 } else { 1 };
    let [left, top, right, bottom] = content.unwrap_or([0., 0., w, h]);
    let mut low = [f64::INFINITY; 2];
    let mut high = [f64::NEG_INFINITY; 2];
    for [px, py] in [[left, top], [right, top], [right, bottom], [left, bottom]] {
        let dx = (px - w / 2.) * horizontal as f64;
        let dy = (py - h / 2.) * vertical as f64;
        let point = [dx * cos - dy * sin, dx * sin + dy * cos];
        for axis in 0..2 {
            low[axis] = low[axis].min(point[axis]);
            high[axis] = high[axis].max(point[axis]);
        }
    }
    if low.iter().chain(&high).any(|n| !n.is_finite()) {
        return Err("Invalid drawing transform".into());
    }
    if let Some(area) = clip {
        for axis in 0..2 {
            let center = [x + w / 2., y + h / 2.][axis];
            low[axis] = low[axis].max(area[axis] - center);
            high[axis] = high[axis].min(area[axis] + area[axis + 2] - center);
        }
    }
    let width = (high[0] - low[0]).max(0.);
    let height = (high[1] - low[1]).max(0.);
    *bounds = [x + w / 2. + low[0], y + h / 2. + low[1], width, height];
    Ok((
        format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{width:.3}" height="{height:.3}" viewBox="0 0 {width:.3} {height:.3}"><g transform="translate({:.3} {:.3}) rotate({rotation:.3}) scale({horizontal} {vertical}) translate({:.3} {:.3})">"#,
            -low[0],
            -low[1],
            -w / 2.,
            -h / 2.
        ),
        "</g></svg>".into(),
    ))
}

impl Drawing {
    /// Visible placements use the renderer's alternate-content selection and
    /// object visibility. Printing also excludes anchors whose clientData disables printing.
    pub fn visible_anchors(
        &self,
        sheet: &super::super::Sheet<String>,
        printing: bool,
        work: &mut usize,
    ) -> Result<Vec<super::super::DrawingAnchor>, String> {
        let (_, bytes) = self.parts.get(&self.root).ok_or("Missing drawing root")?;
        let nodes = super::super::drawings::parse(&office_xml::decode(bytes)?, work)?;
        let mut visible = Vec::new();
        anchors(&nodes, &mut Vec::new(), true, &mut 0, &mut visible, work)?;
        visible
            .into_iter()
            .filter_map(|(_, scopes)| {
                let anchor = scopes.last().copied()?;
                (!children(anchor).find(|e| object(e)).is_some_and(hidden)
                    && (!printing || prints_with_sheet(anchor)))
                .then(|| super::super::drawings::anchor_api::read(anchor, sheet, work))
            })
            .collect()
    }

    /// Measure printable visual bounds through the renderer's geometry path.
    /// No images, chart data, text or SVG bodies are evaluated. Unsupported
    /// geometry retains the same bounded placeholder as ordinary rendering.
    pub(in crate::commands::spreadsheet) fn print_bounds(
        &self,
        book: &Spreadsheet,
        sheet: usize,
        coordinates: &DrawingCoordinates,
        work: &mut usize,
    ) -> Result<Vec<[f64; 4]>, String> {
        let source = book.sheets.get(sheet).ok_or("Unknown drawing worksheet")?;
        let (_, bytes) = self.parts.get(&self.root).ok_or("Missing drawing root")?;
        let nodes = super::super::drawings::parse(&office_xml::decode(bytes)?, work)?;
        let mut visible = Vec::new();
        anchors(&nodes, &mut Vec::new(), true, &mut 0, &mut visible, work)?;
        let mut output = Vec::new();
        let mut theme = None;
        for (_, mut scopes) in visible {
            let anchor = *scopes.last().ok_or("Missing drawing anchor")?;
            let object = children(anchor).find(|e| object(e));
            if !prints_with_sheet(anchor) || object.is_some_and(hidden) {
                continue;
            }
            let position = super::super::drawings::anchor_api::read(anchor, source, work)?;
            let mut bounds = coordinates.bounds(&position)?;
            if let Some(node) = object {
                if matches!(node.tag.rsplit(':').next(), Some("sp" | "cxnSp" | "grpSp"))
                    && theme.is_none()
                {
                    theme = Some(
                        book.options
                            .theme
                            .as_ref()
                            .map(|source| super::super::drawings::parse(source, work))
                            .transpose()
                            .map(Option::unwrap_or_default),
                    );
                }
                // Object errors occupy their renderer's placeholder; exhausted
                // work is fatal and cannot silently shrink the print range.
                let _ = self.render_object(
                    book,
                    sheet,
                    node,
                    &mut scopes,
                    &[],
                    &theme,
                    &mut bounds,
                    None,
                    0,
                    &mut 0,
                    0,
                    work,
                );
                if *work == 0 {
                    return Err(LIMIT.into());
                }
            }
            pay(work, 32)?;
            output.push(bounds);
        }
        Ok(output)
    }

    /// Display visible images, text boxes and mixed charts in authored stacking order.
    /// The same sparse coordinates can be shared with frozen panes and previews.
    /// Unsupported objects return a per-object error; source parts stay intact.
    /// Printing skips nonprinting anchors before evaluating their content.
    pub fn render(
        &self,
        book: &Spreadsheet,
        sheet: usize,
        coordinates: &DrawingCoordinates,
        area: [f64; 4],
        printing: bool,
        work: &mut usize,
    ) -> Result<Vec<RenderedDrawing>, String> {
        let sheet_source = book.sheets.get(sheet).ok_or("Unknown drawing worksheet")?;
        if area.iter().any(|n| !n.is_finite()) || area[2] <= 0. || area[3] <= 0. {
            return Err("Invalid drawing viewport".into());
        }
        let (_, bytes) = self.parts.get(&self.root).ok_or("Missing drawing root")?;
        let nodes = super::super::drawings::parse(&office_xml::decode(bytes)?, work)?;
        let mut visible = Vec::new();
        anchors(&nodes, &mut Vec::new(), true, &mut 0, &mut visible, work)?;
        let relationships = self
            .parts
            .get(&rel_path(&self.root))
            .map(|(_, bytes)| super::super::drawings::parse(&office_xml::decode(bytes)?, work))
            .transpose()?
            .unwrap_or_default();
        // Grouped charts share an anchor, but each refreshes its own cell ranges.
        let charts = super::super::drawings::walk(&nodes)
            .filter(|node| {
                node.namespace == DRAWING && node.tag.rsplit(':').next() == Some("graphicFrame")
            })
            .count();
        let render_budget = *work / 2 / visible.len().max(charts).max(1);
        let mut output = Vec::new();
        let mut theme = None;
        let mut next = 0;
        for (ordinal, mut scopes) in visible {
            let anchor = *scopes.last().ok_or("Missing drawing anchor")?;
            if printing && !prints_with_sheet(anchor) {
                continue;
            }
            let position = super::super::drawings::anchor_api::read(anchor, sheet_source, work)?;
            let mut bounds = coordinates.bounds(&position)?;
            let object = children(anchor).find(|e| object(e));
            let properties =
                object.and_then(|e| children(e).find_map(|e| child(e, DRAWING, "cNvPr")));
            if object.is_some_and(hidden) || (object.is_none() && !intersects(bounds, area)) {
                continue;
            }
            let label = properties
                .and_then(|n| attr(n, "descr").or_else(|| attr(n, "name")))
                .unwrap_or("Spreadsheet drawing")
                .to_owned();
            if object.is_some_and(|node| {
                matches!(node.tag.rsplit(':').next(), Some("sp" | "cxnSp" | "grpSp"))
            }) && theme.is_none()
            {
                theme = Some(
                    book.options
                        .theme
                        .as_ref()
                        .map(|source| super::super::drawings::parse(source, work))
                        .transpose()
                        .map(|value| value.unwrap_or_default()),
                );
            }
            let svg = object
                .ok_or_else(|| "Unsupported drawing object".to_owned())
                .and_then(|node| {
                    self.render_object(
                        book,
                        sheet,
                        node,
                        &mut scopes,
                        &relationships,
                        &theme,
                        &mut bounds,
                        Some(area),
                        render_budget,
                        &mut next,
                        0,
                        work,
                    )
                });
            if *work == 0 {
                return Err(LIMIT.into());
            }
            let svg = match svg {
                Ok(Some(svg)) => Ok(svg),
                Ok(None) => continue,
                Err(error) => Err(error),
            };
            output.push(RenderedDrawing {
                id: format!("drawing:{ordinal}"),
                label,
                bounds,
                svg,
            });
        }
        Ok(output)
    }
    #[allow(clippy::too_many_arguments)]
    fn render_object<'a>(
        &self,
        book: &Spreadsheet,
        sheet: usize,
        node: &'a Element,
        scopes: &mut Vec<&'a Element>,
        relationships: &[Node],
        theme: &Option<Result<Vec<Node>, String>>,
        bounds: &mut [f64; 4],
        area: Option<[f64; 4]>,
        render_budget: usize,
        next: &mut usize,
        depth: usize,
        work: &mut usize,
    ) -> Result<Option<String>, String> {
        pay(work, 256)?;
        if depth > 64 {
            return Err("Drawing group nesting limit exceeded".into());
        }
        if hidden(node) {
            return Ok(None);
        }
        let ordinal = *next;
        *next += 1;
        let previous = scopes.len();
        scopes.push(node);
        let result = (|| {
            if node.tag.rsplit(':').next() == Some("grpSp") {
                return self.group(
                    book,
                    sheet,
                    node,
                    scopes,
                    relationships,
                    theme,
                    bounds,
                    area,
                    render_budget,
                    next,
                    depth,
                    work,
                );
            }
            let [_, _, width, height] = *bounds;
            let geometry = matches!(node.tag.rsplit(':').next(), Some("sp" | "cxnSp")).then(|| {
                let theme = theme
                    .as_ref()
                    .ok_or("Missing drawing theme")?
                    .as_ref()
                    .map_err(Clone::clone)?;
                shape::prepare(node, theme, [width, height], work)
            });
            let extent = geometry
                .as_ref()
                .and_then(|g| g.as_ref().ok())
                .map(|g| g.geometry.bounds.map(|n| n * 4. / 3.))
                .or_else(|| {
                    geometry
                        .as_ref()
                        .map(|_| [0., 0., width.max(48.), height.max(48.)])
                });
            // Bound raster dimensions to the visible area, preserving the
            // authored geometry and its rotation/flip inside that window.
            let framing = transform(node, bounds, extent, area);
            let Some(area) = area else {
                framing?;
                return Ok(None);
            };
            if !intersects(*bounds, area) {
                return Ok(None);
            }
            let (prefix, suffix) = framing?;
            let body = match node.tag.rsplit(':').next() {
                Some("sp" | "cxnSp") => shape::render(
                    book,
                    sheet,
                    node,
                    [width, height],
                    geometry
                        .as_ref()
                        .ok_or("Missing drawing shape geometry")?
                        .as_ref()
                        .map_err(Clone::clone)?,
                    theme.as_ref().unwrap().as_ref().map_err(Clone::clone)?,
                    ordinal,
                    work,
                )?,
                Some("pic") => {
                    self.image(node, scopes, relationships, [width, height], ordinal, work)?
                }
                Some("graphicFrame") => {
                    let mut node = node;
                    for (ns, name) in [(MAIN, "graphic"), (MAIN, "graphicData"), (CHART, "chart")] {
                        node = child(node, ns, name).ok_or("Unsupported drawing graphic")?;
                        scopes.push(node);
                    }
                    let id = relation(node, scopes, "id").ok_or("Missing chart relationship")?;
                    let (kind, bytes) = self.related(relationships, id, "chart")?;
                    if !kind.ends_with("drawingml.chart+xml") {
                        return Err("Invalid chart content type".into());
                    }
                    let nodes = book.chart_nodes(
                        sheet,
                        &office_xml::decode(bytes)?,
                        true,
                        render_budget,
                        work,
                    )?;
                    super::super::drawings::render::svg::render(
                        &nodes,
                        book.options.theme.as_deref(),
                        book.options.date1904,
                        [width, height],
                        &format!("drawing-{sheet}-{ordinal}"),
                        work,
                    )?
                }
                _ => return Err("Drawing object cannot be displayed yet".into()),
            };
            pay(
                work,
                prefix
                    .len()
                    .saturating_add(body.len())
                    .saturating_add(suffix.len()),
            )?;
            Ok(Some(format!("{prefix}{body}{suffix}")))
        })();
        scopes.truncate(previous);
        result
    }
    pub(super) fn related<'a>(
        &'a self,
        relationships: &[Node],
        id: &str,
        kind: &str,
    ) -> Result<(&'a str, &'a [u8]), String> {
        let relationship = super::super::drawings::walk(relationships)
            .find(|e| attr(e, "Id") == Some(id))
            .ok_or("Missing drawing relationship")?;
        if attr(relationship, "TargetMode") == Some("External") {
            return Err("External drawing content is unavailable offline".into());
        }
        if attr(relationship, "Type") != Some(format!("{REL}/{kind}").as_str()) {
            return Err("Invalid drawing relationship type".into());
        }
        let target = resolve(
            &self.root,
            attr(relationship, "Target").ok_or("Missing drawing target")?,
        );
        self.parts
            .get(&target)
            .map(|(kind, bytes)| (kind.as_str(), bytes.as_slice()))
            .ok_or_else(|| "Missing drawing asset".into())
    }
    fn image(
        &self,
        node: &Element,
        scopes: &[&Element],
        relationships: &[Node],
        size: [f64; 2],
        ordinal: usize,
        work: &mut usize,
    ) -> Result<String, String> {
        let fill = child(node, DRAWING, "blipFill").ok_or("Missing image fill")?;
        let blip = child(fill, MAIN, "blip").ok_or("Missing image data")?;
        // Keep every namespace scope; prefixes are not required to be named r.
        pay(work, scopes.len().saturating_add(2).saturating_mul(16))?;
        let mut image_scopes = scopes.to_vec();
        image_scopes.extend([fill, blip]);
        let id = relation(blip, &image_scopes, "embed")
            .ok_or("External image is unavailable offline")?;
        let (kind, bytes) = self.related(relationships, id, "image")?;
        if !matches!(
            kind,
            "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/bmp"
        ) {
            return Err("Image format cannot be displayed yet".into());
        }
        if child(fill, MAIN, "tile").is_some() {
            return Err("Tiled image fill cannot be displayed yet".into());
        }
        let crop = child(fill, MAIN, "srcRect");
        let [left, top, right, bottom] = [
            percent(crop, "l")?,
            percent(crop, "t")?,
            percent(crop, "r")?,
            percent(crop, "b")?,
        ];
        if left + right >= 1. || top + bottom >= 1. {
            return Err("Invalid image crop".into());
        }
        let destination = child(fill, MAIN, "stretch").and_then(|n| child(n, MAIN, "fillRect"));
        let [l, t, r, b] = [
            percent(destination, "l")?,
            percent(destination, "t")?,
            percent(destination, "r")?,
            percent(destination, "b")?,
        ];
        if l + r >= 1. || t + b >= 1. {
            return Err("Invalid image fill rectangle".into());
        }
        let [w, h] = size;
        let [x, y, dw, dh] = [l * w, t * h, (1. - l - r) * w, (1. - t - b) * h];
        let iw = dw / (1. - left - right);
        let ih = dh / (1. - top - bottom);
        if [x, y, dw, dh, iw, ih].iter().any(|n| !n.is_finite()) {
            return Err("Invalid image dimensions".into());
        }
        pay(work, bytes.len().saturating_mul(4).saturating_add(1024))?;
        let mut svg = format!(
            r#"<defs><clipPath id="image-{ordinal}" clipPathUnits="userSpaceOnUse"><rect x="{x:.3}" y="{y:.3}" width="{dw:.3}" height="{dh:.3}"/></clipPath></defs><g clip-path="url(#image-{ordinal})">"#
        );
        write!(svg,r#"<image x="{:.3}" y="{:.3}" width="{iw:.3}" height="{ih:.3}" preserveAspectRatio="none" xlink:href="data:{kind};base64,{}"/></g>"#,x-left*iw,y-top*ih,base64_encode(bytes)).unwrap();
        Ok(svg)
    }
}
