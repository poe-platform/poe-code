//! Group coordinate spaces share the ordinary shape, image and chart renderers.
use super::*;

fn collect<'a>(
    node: &'a Element,
    scopes: &mut Vec<&'a Element>,
    found: &mut Vec<(&'a Element, Vec<&'a Element>)>,
    depth: usize,
    work: &mut usize,
) -> Result<(), String> {
    if depth > 64 {
        return Err("Drawing group nesting limit exceeded".into());
    }
    for node in children(node) {
        pay(work, 128)?;
        if object(node) {
            pay(work, scopes.len().saturating_mul(16))?;
            found.push((node, scopes.clone()));
        } else if node.namespace == MC && node.tag.rsplit(':').next() == Some("AlternateContent") {
            scopes.push(node);
            if let Some(branch) = alternate(node, scopes) {
                scopes.push(branch);
                collect(branch, scopes, found, depth + 1, work)?;
                scopes.pop();
            }
            scopes.pop();
        } else if node.namespace == DRAWING
            && !matches!(
                node.tag.rsplit(':').next(),
                Some("nvGrpSpPr" | "grpSpPr" | "extLst")
            )
        {
            return Err("Unsupported grouped drawing object".into());
        }
    }
    Ok(())
}

fn rectangle(off: &Element, ext: &Element) -> Result<[f64; 4], String> {
    let values = [
        number(off, "x", 0.)?,
        number(off, "y", 0.)?,
        number(ext, "cx", 0.)?,
        number(ext, "cy", 0.)?,
    ]
    .map(|n| n / 9525.);
    if values[2] < 0. || values[3] < 0. {
        return Err("Invalid drawing group size".into());
    }
    Ok(values)
}

impl Drawing {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn group<'a>(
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
        let [x, y, w, h] = *bounds;
        let transform = xfrm(node).ok_or("Missing drawing group transform")?;
        let interior = match (
            child(transform, MAIN, "chOff"),
            child(transform, MAIN, "chExt"),
        ) {
            (Some(off), Some(ext)) => rectangle(off, ext)?,
            (None, None) => [0., 0., w, h],
            _ => return Err("Incomplete drawing group coordinates".into()),
        };
        // Apache POI DrawGroupShape uses identity scale for a zero-size interior axis.
        let [sx, sy] = [
            if interior[2] == 0. {
                1.
            } else {
                w / interior[2]
            },
            if interior[3] == 0. {
                1.
            } else {
                h / interior[3]
            },
        ];
        if [sx, sy].iter().any(|n| !n.is_finite() || *n < 0.) {
            return Err("Invalid drawing group scale".into());
        }
        if sx == 0. || sy == 0. {
            return Ok(None);
        }
        let child_area = if let Some(area) = area {
            let rotation = number(transform, "rot", 0.)? / 60000.;
            let (sin, cos) = rotation.to_radians().sin_cos();
            let horizontal = if flag(Some(transform), "flipH") {
                -1.
            } else {
                1.
            };
            let vertical = if flag(Some(transform), "flipV") {
                -1.
            } else {
                1.
            };
            let mut low = [f64::INFINITY; 2];
            let mut high = [f64::NEG_INFINITY; 2];
            // Inverse-map the viewport to a conservative child-space rectangle, so
            // offscreen pictures never allocate their base64 data or decode pixels.
            for [ax, ay] in [
                [area[0], area[1]],
                [area[0] + area[2], area[1]],
                [area[0] + area[2], area[1] + area[3]],
                [area[0], area[1] + area[3]],
            ] {
                let [dx, dy] = [ax - x - w / 2., ay - y - h / 2.];
                let point = [
                    ((dx * cos + dy * sin) * horizontal + w / 2.) / sx + interior[0],
                    ((-dx * sin + dy * cos) * vertical + h / 2.) / sy + interior[1],
                ];
                for axis in 0..2 {
                    if !point[axis].is_finite() {
                        return Err("Invalid drawing group viewport".into());
                    }
                    low[axis] = low[axis].min(point[axis]);
                    high[axis] = high[axis].max(point[axis]);
                }
            }
            Some([low[0], low[1], high[0] - low[0], high[1] - low[1]])
        } else {
            None
        };
        let mut children = Vec::new();
        collect(node, scopes, &mut children, 0, work)?;
        let mut body = String::new();
        let mut extent = [0., 0., w, h];
        for (child, mut child_scopes) in children {
            if hidden(child) {
                continue;
            }
            let transform = xfrm(child).ok_or("Missing grouped drawing transform")?;
            let off =
                super::child(transform, MAIN, "off").ok_or("Missing grouped drawing position")?;
            let ext = super::child(transform, MAIN, "ext").ok_or("Missing grouped drawing size")?;
            let mut child_bounds = rectangle(off, ext)?;
            let svg = self.render_object(
                book,
                sheet,
                child,
                &mut child_scopes,
                relationships,
                theme,
                &mut child_bounds,
                child_area,
                render_budget,
                next,
                depth + 1,
                work,
            )?;
            for axis in 0..2 {
                let from = (child_bounds[axis] - interior[axis]) * [sx, sy][axis];
                let to = from + child_bounds[axis + 2] * [sx, sy][axis];
                if !from.is_finite() || !to.is_finite() {
                    return Err("Invalid drawing group bounds".into());
                }
                extent[axis] = extent[axis].min(from);
                extent[axis + 2] = extent[axis + 2].max(to);
            }
            if let Some(svg) = svg {
                pay(work, svg.len().saturating_add(128))?;
                write!(
                    body,
                    r#"<g transform="translate({:.3} {:.3})">{svg}</g>"#,
                    child_bounds[0], child_bounds[1]
                )
                .unwrap();
            }
        }
        let (prefix, suffix) = super::transform(node, bounds, Some(extent), area)?;
        let Some(area) = area else { return Ok(None) };
        if !intersects(*bounds, area) {
            return Ok(None);
        }
        pay(
            work,
            body.len()
                .saturating_add(prefix.len())
                .saturating_add(suffix.len())
                .saturating_add(256),
        )?;
        Ok(Some(format!(
            r#"{prefix}<g transform="scale({sx:.6} {sy:.6}) translate({:.6} {:.6})">{body}</g>{suffix}"#,
            -interior[0], -interior[1]
        )))
    }
}
