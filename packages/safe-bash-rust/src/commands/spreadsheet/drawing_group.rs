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

fn coordinate_space(node: &Element, [w, h]: [f64; 2]) -> Result<([f64; 4], [f64; 2]), String> {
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
    Ok((interior, [sx, sy]))
}

fn local_point(
    node: &Element,
    [x, y, w, h]: [f64; 4],
    [px, py]: [f64; 2],
) -> Result<[f64; 2], String> {
    let transform = xfrm(node);
    let rotation = transform.map_or(Ok(0.), |node| number(node, "rot", 0.))? / 60000.;
    let (sin, cos) = rotation.to_radians().sin_cos();
    let horizontal = if flag(transform, "flipH") { -1. } else { 1. };
    let vertical = if flag(transform, "flipV") { -1. } else { 1. };
    let (dx, dy) = (px - x - w / 2., py - y - h / 2.);
    let point = [
        (dx * cos + dy * sin) * horizontal + w / 2.,
        (-dx * sin + dy * cos) * vertical + h / 2.,
    ];
    if point.iter().any(|n| !n.is_finite()) {
        return Err("Invalid drawing point".into());
    }
    Ok(point)
}

fn hit<'a>(
    node: &'a Element,
    mut scopes: Vec<&'a Element>,
    bounds: [f64; 4],
    point: [f64; 2],
    depth: usize,
    work: &mut usize,
) -> Result<Option<(&'a Element, Vec<&'a Element>)>, String> {
    pay(work, 256)?;
    if depth > 64 {
        return Err("Drawing group nesting limit exceeded".into());
    }
    if hidden(node) {
        return Ok(None);
    }
    let point = local_point(node, bounds, point)?;
    if node.tag.rsplit(':').next() == Some("grpSp") {
        let (interior, [sx, sy]) = coordinate_space(node, [bounds[2], bounds[3]])?;
        if sx == 0. || sy == 0. {
            return Ok(None);
        }
        let point = [point[0] / sx + interior[0], point[1] / sy + interior[1]];
        scopes.push(node);
        let mut children = Vec::new();
        collect(node, &mut scopes, &mut children, 0, work)?;
        // Last-painted objects own overlapping points. A shape or unavailable
        // chart must not allow clicks through to an earlier chart.
        for (child, scopes) in children.into_iter().rev() {
            if hidden(child) {
                continue;
            }
            let transform = xfrm(child).ok_or("Missing grouped drawing transform")?;
            let off =
                super::child(transform, MAIN, "off").ok_or("Missing grouped drawing position")?;
            let ext = super::child(transform, MAIN, "ext").ok_or("Missing grouped drawing size")?;
            if let Some(found) = hit(child, scopes, rectangle(off, ext)?, point, depth + 1, work)? {
                return Ok(Some(found));
            }
        }
        Ok(None)
    } else {
        Ok((bounds[2] > 0.
            && bounds[3] > 0.
            && (0. ..=bounds[2]).contains(&point[0])
            && (0. ..=bounds[3]).contains(&point[1]))
        .then_some((node, scopes)))
    }
}

impl Drawing {
    /// Resolve a standard chart at a sheet-pixel point within one retained
    /// anchor, including nested groups. Group transforms, visibility and
    /// alternate selection match rendering. Leaf objects use their authored
    /// frames; foreground nonchart objects block the hit.
    pub fn chart_at(
        &self,
        sheet: &crate::commands::spreadsheet::Sheet<String>,
        coordinates: &crate::commands::spreadsheet::DrawingCoordinates,
        ordinal: usize,
        point: [f64; 2],
        work: &mut usize,
    ) -> Result<Option<String>, String> {
        if point.iter().any(|n| !n.is_finite()) {
            return Err("Invalid drawing point".into());
        }
        let (_, bytes) = self.parts.get(&self.root).ok_or("Missing drawing root")?;
        let nodes =
            crate::commands::spreadsheet::drawings::parse(&office_xml::decode(bytes)?, work)?;
        let mut visible = Vec::new();
        anchors(&nodes, &mut Vec::new(), true, &mut 0, &mut visible, work)?;
        let Some((_, mut scopes)) = visible.into_iter().find(|(index, _)| *index == ordinal) else {
            return Ok(None);
        };
        let anchor = *scopes.last().ok_or("Missing drawing anchor")?;
        let bounds = coordinates.bounds(
            &crate::commands::spreadsheet::drawings::anchor_api::read(anchor, sheet, work)?,
        )?;
        let Some(node) = anchor_object(anchor, &mut scopes, work)? else {
            return Ok(None);
        };
        let Some((node, mut scopes)) = hit(node, scopes, bounds, point, 0, work)? else {
            return Ok(None);
        };
        let relationships = self
            .parts
            .get(&rel_path(&self.root))
            .map(|(_, bytes)| {
                crate::commands::spreadsheet::drawings::parse(&office_xml::decode(bytes)?, work)
            })
            .transpose()?
            .unwrap_or_default();
        self.chart_frame_path(node, &mut scopes, &relationships, work)
    }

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
        let (interior, [sx, sy]) = coordinate_space(node, [w, h])?;
        if sx == 0. || sy == 0. {
            return Ok(None);
        }
        let child_area = if let Some(area) = area {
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
                let [px, py] = local_point(node, [x, y, w, h], [ax, ay])?;
                let point = [px / sx + interior[0], py / sy + interior[1]];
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

#[cfg(test)]
mod chart_hit_tests {
    use super::*;
    const BUDGET: usize = 4 * 1024 * 1024;
    fn transform(bounds: [i64; 4], interior: Option<[i64; 4]>, flags: &str) -> String {
        let [x, y, w, h] = bounds.map(|n| n * 9525);
        let interior = interior
            .map(|bounds| {
                let [x, y, w, h] = bounds.map(|n| n * 9525);
                format!(r#"<a:chOff x="{x}" y="{y}"/><a:chExt cx="{w}" cy="{h}"/>"#)
            })
            .unwrap_or_default();
        format!(
            r#"<a:xfrm {flags}><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/>{interior}</a:xfrm>"#
        )
    }
    fn frame(id: &str, bounds: [i64; 4]) -> String {
        let transform = transform(bounds, None, "").replace("a:xfrm", "xdr:xfrm");
        format!(
            r#"<xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="1" name="{id}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>{transform}<a:graphic><a:graphicData uri="{CHART}"><c:chart r:id="{id}"/></a:graphicData></a:graphic></xdr:graphicFrame>"#
        )
    }
    fn group(body: &str, bounds: [i64; 4], interior: [i64; 4], flags: &str) -> String {
        format!(
            r#"<xdr:grpSp><xdr:nvGrpSpPr><xdr:cNvPr id="4" name="Group"/><xdr:cNvGrpSpPr/><xdr:nvPr/></xdr:nvGrpSpPr><xdr:grpSpPr>{}</xdr:grpSpPr>{body}</xdr:grpSp>"#,
            transform(bounds, Some(interior), flags)
        )
    }
    fn fixture(body: &str, flags: &str, interior: [i64; 4]) -> Drawing {
        let group = group(body, [100, 50, 400, 200], interior, flags);
        let xml = format!(
            r#"<xdr:wsDr xmlns:xdr="{DRAWING}" xmlns:a="{MAIN}" xmlns:c="{CHART}" xmlns:r="{REL}" xmlns:mc="{MC}"><xdr:absoluteAnchor><xdr:pos x="952500" y="476250"/><xdr:ext cx="3810000" cy="1905000"/>{group}<xdr:clientData/></xdr:absoluteAnchor></xdr:wsDr>"#
        );
        let relationships = ["first", "second", "third"]
            .map(|id| {
                format!(
                    r#"<Relationship Id="{id}" Type="{REL}/chart" Target="../charts/{id}.xml"/>"#
                )
            })
            .join("");
        let mut parts = BTreeMap::from([
            ("xl/drawings/drawing1.xml".into(), ("application/vnd.openxmlformats-officedocument.drawing+xml".into(), Arc::new(xml.into_bytes()))),
            ("xl/drawings/_rels/drawing1.xml.rels".into(), ("application/vnd.openxmlformats-package.relationships+xml".into(), Arc::new(format!(r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{relationships}</Relationships>"#).into_bytes()))),
        ]);
        for id in ["first", "second", "third"] {
            parts.insert(
                format!("xl/charts/{id}.xml"),
                (
                    "application/vnd.openxmlformats-officedocument.drawingml.chart+xml".into(),
                    Arc::new(format!(r#"<c:chartSpace xmlns:c="{CHART}"/>"#).into_bytes()),
                ),
            );
        }
        Drawing {
            root: "xl/drawings/drawing1.xml".into(),
            parts,
        }
    }
    fn hit(drawing: &Drawing, point: [f64; 2]) -> Option<String> {
        let book = Spreadsheet::new();
        let coordinates = crate::commands::spreadsheet::DrawingCoordinates::new(
            &BTreeMap::new(),
            &BTreeMap::new(),
            [48., 15.],
            &BTreeSet::new(),
            &mut { BUDGET },
        )
        .unwrap();
        drawing
            .chart_at(&book.sheets[0], &coordinates, 0, point, &mut { BUDGET })
            .unwrap()
    }
    #[test]
    fn grouped_chart_hits_follow_nested_rotations_flips_and_scales() {
        let nested = group(
            &format!(
                "{}{}",
                frame("second", [0, 0, 100, 40]),
                frame("third", [0, 60, 100, 40])
            ),
            [110, 20, 100, 100],
            [0, 0, 100, 100],
            r#"rot="5400000""#,
        );
        let body = format!("{}{nested}", frame("first", [10, 20, 80, 100]));
        for (flags, points) in [
            ("", [[140., 150.], [460., 150.], [340., 150.]]),
            (r#"flipH="1""#, [[460., 150.], [140., 150.], [260., 150.]]),
            (
                r#"rot="5400000""#,
                [[300., 50.], [300., 310.], [300., 190.]],
            ),
        ] {
            let drawing = fixture(&body, flags, [10, 20, 200, 100]);
            for (id, point) in ["first", "second", "third"].into_iter().zip(points) {
                assert_eq!(
                    hit(&drawing, point),
                    Some(format!("xl/charts/{id}.xml")),
                    "{flags}: {point:?}"
                );
            }
        }
    }
    #[test]
    fn grouped_chart_hits_respect_foreground_objects_hidden_shapes_and_alternates() {
        let first = frame("first", [10, 20, 80, 100]);
        let shape = format!(
            r#"<xdr:sp><xdr:nvSpPr><xdr:cNvPr id="8" name="Cover"/><xdr:cNvSpPr/></xdr:nvSpPr><xdr:spPr>{}</xdr:spPr></xdr:sp>"#,
            transform([10, 20, 80, 100], None, "")
        );
        assert_eq!(
            hit(
                &fixture(&format!("{first}{shape}"), "", [10, 20, 200, 100]),
                [140., 150.]
            ),
            None
        );
        assert_eq!(
            hit(
                &fixture(&format!("{shape}{first}"), "", [10, 20, 200, 100]),
                [140., 150.]
            ),
            Some("xl/charts/first.xml".into())
        );
        let hidden = shape.replace(r#"name="Cover""#, r#"name="Cover" hidden="1""#);
        assert_eq!(
            hit(
                &fixture(&format!("{first}{hidden}"), "", [10, 20, 200, 100]),
                [140., 150.]
            ),
            Some("xl/charts/first.xml".into())
        );
        let alternate = format!(
            r#"<mc:AlternateContent><mc:Choice xmlns:unknown="urn:unknown" Requires="unknown">{shape}</mc:Choice><mc:Fallback>{first}</mc:Fallback></mc:AlternateContent>"#
        );
        assert_eq!(
            hit(&fixture(&alternate, "", [10, 20, 200, 100]), [140., 150.]),
            Some("xl/charts/first.xml".into())
        );
        assert_eq!(
            hit(
                &fixture(&frame("missing", [10, 20, 80, 100]), "", [10, 20, 200, 100]),
                [140., 150.]
            ),
            None
        );
    }
    #[test]
    fn grouped_chart_hits_keep_zero_interior_scaling_and_bounded_read_only_behavior() {
        let drawing = fixture(&frame("first", [10, 20, 80, 100]), "", [10, 20, 0, 100]);
        assert_eq!(
            hit(&drawing, [140., 150.]),
            Some("xl/charts/first.xml".into())
        );
        assert_eq!(hit(&drawing, [220., 150.]), None);
        let book = Spreadsheet::new();
        let coordinates = crate::commands::spreadsheet::DrawingCoordinates::new(
            &BTreeMap::new(),
            &BTreeMap::new(),
            [48., 15.],
            &BTreeSet::new(),
            &mut { BUDGET },
        )
        .unwrap();
        let before = drawing.json();
        assert!(
            drawing
                .chart_at(&book.sheets[0], &coordinates, 0, [f64::NAN, 0.], &mut {
                    BUDGET
                })
                .is_err()
        );
        assert!(
            drawing
                .chart_at(&book.sheets[0], &coordinates, 0, [140., 150.], &mut 0)
                .is_err()
        );
        assert_eq!(drawing.json(), before);
    }
}
