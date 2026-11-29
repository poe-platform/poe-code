//! Display retained worksheet assets as bounded SVG without changing their XML.
use super::super::{DrawingCoordinates, RenderedDrawing, Spreadsheet};
use super::*;
use std::fmt::Write;
#[path = "drawing_shape.rs"]
mod shape;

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
            let chosen = children(node)
                .find(|branch| {
                    if branch.namespace != MC || branch.tag.rsplit(':').next() != Some("Choice") {
                        return false;
                    }
                    let Some(requires) = attr(branch, "Requires").filter(|s| !s.trim().is_empty())
                    else {
                        return false;
                    };
                    scopes.push(branch);
                    let supported = requires.split_whitespace().all(|prefix| {
                        matches!(namespace(scopes, prefix), Some(DRAWING | MAIN | CHART))
                    });
                    scopes.pop();
                    supported
                })
                .or_else(|| child(node, MC, "Fallback"));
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
) -> Result<(String, String), String> {
    let xfrm = child(node, DRAWING, "spPr").and_then(|n| child(n, MAIN, "xfrm"));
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
    let width = high[0] - low[0];
    let height = high[1] - low[1];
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
    /// Display visible images, text boxes and mixed charts in authored stacking order.
    /// The same sparse coordinates can be shared with frozen panes and previews.
    /// Unsupported objects return a per-object error; source parts stay intact.
    pub fn render(
        &self,
        book: &Spreadsheet,
        sheet: usize,
        coordinates: &DrawingCoordinates,
        area: [f64; 4],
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
        let render_budget = *work / 2 / visible.len().max(1);
        let mut output = Vec::new();
        let mut theme = None;
        for (ordinal, mut scopes) in visible {
            let anchor = *scopes.last().ok_or("Missing drawing anchor")?;
            let position = super::super::drawings::anchor_api::read(anchor, sheet_source, work)?;
            let mut bounds = coordinates.bounds(&position)?;
            let object = children(anchor).find(|e| {
                e.namespace == DRAWING
                    && matches!(
                        e.tag.rsplit(':').next(),
                        Some("pic" | "sp" | "graphicFrame" | "grpSp" | "cxnSp")
                    )
            });
            let properties =
                object.and_then(|e| children(e).find_map(|e| child(e, DRAWING, "cNvPr")));
            if flag(properties, "hidden") {
                continue;
            }
            let label = properties
                .and_then(|n| attr(n, "descr").or_else(|| attr(n, "name")))
                .unwrap_or("Spreadsheet drawing")
                .to_owned();
            let [_, _, width, height] = bounds;
            let geometry = object
                .filter(|node| node.tag.rsplit(':').next() == Some("sp"))
                .map(|node| {
                    let properties =
                        child(node, DRAWING, "spPr").ok_or("Missing drawing shape properties")?;
                    let source = child(properties, MAIN, "custGeom")
                        .or_else(|| child(properties, MAIN, "prstGeom"))
                        .ok_or("Missing drawing shape geometry")?;
                    office_package_rust::geometry::read(source, width * 0.75, height * 0.75, work)
                });
            if *work == 0 {
                return Err(LIMIT.into());
            }
            let extent = geometry
                .as_ref()
                .and_then(|g| g.as_ref().ok())
                .map(|g| g.bounds.map(|n| n * 4. / 3.));
            let framing = object
                .map(|e| transform(e, &mut bounds, extent))
                .transpose();
            let [x, y, w, h] = bounds;
            if w <= 0.
                || h <= 0.
                || x + w <= area[0]
                || y + h <= area[1]
                || x >= area[0] + area[2]
                || y >= area[1] + area[3]
            {
                continue;
            }
            let svg = (|| {
                let object = object.ok_or("Unsupported drawing object")?;
                scopes.push(object);
                let (prefix, suffix) = framing?.ok_or("Missing drawing geometry")?;
                let body = match object.tag.rsplit(':').next() {
                    Some("sp") => {
                        if theme.is_none() {
                            theme = Some(
                                book.options
                                    .theme
                                    .as_ref()
                                    .map(|source| super::super::drawings::parse(source, work))
                                    .transpose()?
                                    .unwrap_or_default(),
                            );
                        }
                        shape::render(
                            book,
                            sheet,
                            object,
                            [width, height],
                            geometry
                                .as_ref()
                                .ok_or("Missing drawing shape geometry")?
                                .as_ref()
                                .map_err(Clone::clone)?,
                            theme.as_deref().unwrap(),
                            ordinal,
                            work,
                        )?
                    }
                    Some("pic") => self.image(
                        object,
                        &scopes,
                        &relationships,
                        [width, height],
                        ordinal,
                        work,
                    )?,
                    Some("graphicFrame") => {
                        let mut node = object;
                        for (ns, name) in
                            [(MAIN, "graphic"), (MAIN, "graphicData"), (CHART, "chart")]
                        {
                            node = child(node, ns, name).ok_or("Unsupported drawing graphic")?;
                            scopes.push(node);
                        }
                        let id =
                            relation(node, &scopes, "id").ok_or("Missing chart relationship")?;
                        let (kind, bytes) = self.related(&relationships, id, "chart")?;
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
                Ok(format!("{prefix}{body}{suffix}"))
            })();
            if *work == 0 {
                return Err(LIMIT.into());
            }
            output.push(RenderedDrawing {
                id: format!("drawing:{ordinal}"),
                label,
                bounds,
                svg,
            });
        }
        Ok(output)
    }
    fn related<'a>(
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
