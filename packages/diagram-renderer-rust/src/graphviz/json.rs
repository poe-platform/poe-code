//! Graphviz JSON/xdot uses graph-wide object IDs and bottom-left point coordinates.
use super::*;
use document_ast_rust::vector::{Node, NodeKind, PathSegment};
use std::collections::{BTreeMap, BTreeSet};

// Values in these maps are already JSON-encoded; attributes remain strings.
fn attributes(attrs: &GvAttrs) -> BTreeMap<String, String> {
    attrs
        .entries
        .iter()
        .map(|(k, v)| (k.clone(), gv_json_str(v)))
        .collect()
}
fn object(fields: BTreeMap<String, String>) -> String {
    format!(
        "{{{}}}",
        fields
            .into_iter()
            .map(|(k, v)| format!("{}:{v}", gv_json_str(&k)))
            .collect::<Vec<_>>()
            .join(",")
    )
}
fn color(color: [u8; 4]) -> String {
    let [r, g, b, a] = color;
    if a == 255 {
        format!("#{r:02x}{g:02x}{b:02x}")
    } else {
        format!("#{r:02x}{g:02x}{b:02x}{a:02x}")
    }
}
fn point([x, y]: [f64; 2], height: f64) -> String {
    format!("[{},{}]", gv_fmt(x), gv_fmt(height - y))
}

/// Convert the renderer's paths to xdot polygons, polylines and cubic Beziers.
/// Straight segments in a mixed cubic path become collinear cubic segments.
fn path_points(segments: &[PathSegment], height: f64) -> Vec<(bool, bool, Vec<String>)> {
    let curved = segments
        .iter()
        .any(|s| matches!(s, PathSegment::CurveTo(_)));
    let mut paths = Vec::new();
    let mut points = Vec::new();
    let mut previous = [0.; 2];
    let mut start = previous;
    for segment in segments {
        match segment {
            PathSegment::MoveTo(p) => {
                if !points.is_empty() {
                    paths.push((curved, false, std::mem::take(&mut points)));
                }
                points.push(point(*p, height));
                start = *p;
                previous = *p;
            }
            PathSegment::CurveTo(p) => {
                points.extend(p.chunks_exact(2).map(|p| point([p[0], p[1]], height)));
                previous = [p[4], p[5]];
            }
            PathSegment::LineTo(_) | PathSegment::Close => {
                let p = if let PathSegment::LineTo(p) = segment {
                    *p
                } else {
                    start
                };
                if curved {
                    points.push(point(
                        [
                            (2. * previous[0] + p[0]) / 3.,
                            (2. * previous[1] + p[1]) / 3.,
                        ],
                        height,
                    ));
                    points.push(point(
                        [
                            (previous[0] + 2. * p[0]) / 3.,
                            (previous[1] + 2. * p[1]) / 3.,
                        ],
                        height,
                    ));
                }
                if curved || !matches!(segment, PathSegment::Close) {
                    points.push(point(p, height));
                }
                previous = p;
                if matches!(segment, PathSegment::Close) {
                    paths.push((curved, true, std::mem::take(&mut points)));
                }
            }
        }
    }
    if !points.is_empty() {
        paths.push((curved, false, points));
    }
    paths
}

fn drawing(nodes: &[Node], height: f64) -> (Vec<String>, Vec<String>) {
    let mut draw = Vec::new();
    let mut labels = Vec::new();
    for node in nodes {
        match &node.kind {
            NodeKind::Text(t) => {
                labels.push(format!(
                    r#"{{"op":"F","size":{},"face":{}}}"#,
                    gv_fmt(t.font_size),
                    gv_json_str(&t.font_family)
                ));
                labels.push(format!(
                    r#"{{"op":"c","grad":"none","color":"{}"}}"#,
                    color(t.color)
                ));
                labels.push(format!(
                    r#"{{"op":"T","pt":{},"align":"l","width":{},"text":{}}}"#,
                    point(t.baseline, height),
                    gv_fmt(t.width),
                    gv_json_str(&t.text)
                ));
            }
            NodeKind::Path { path, fill, stroke } => {
                draw.push(format!(
                    r#"{{"op":"c","grad":"none","color":"{}"}}"#,
                    color(stroke.as_ref().map_or([0; 4], |s| s.color))
                ));
                if let Some(fill) = fill {
                    draw.push(format!(
                        r#"{{"op":"C","grad":"none","color":"{}"}}"#,
                        color(*fill)
                    ));
                }
                if let Some(stroke) = stroke {
                    draw.push(format!(
                        r#"{{"op":"S","style":"setlinewidth({})"}}"#,
                        gv_fmt(stroke.width)
                    ));
                    if !stroke.dash.is_empty() {
                        draw.push(format!(
                            r#"{{"op":"S","style":"{}"}}"#,
                            if stroke.dash == [1., 3.] {
                                "dotted"
                            } else {
                                "dashed"
                            }
                        ));
                    }
                }
                for (curved, closed, points) in path_points(&path.segments, height) {
                    let op = if curved {
                        if fill.is_some() { "B" } else { "b" }
                    } else if closed {
                        if fill.is_some() { "P" } else { "p" }
                    } else {
                        "L"
                    };
                    draw.push(format!(
                        r#"{{"op":"{op}","points":[{}]}}"#,
                        points.join(",")
                    ));
                }
            }
            NodeKind::Group(children) => {
                let (d, l) = drawing(children, height);
                draw.extend(d);
                labels.extend(l);
            }
            NodeKind::Raster(_) => unreachable!("Graphviz scenes contain only vector geometry"),
        }
    }
    (draw, labels)
}
fn draw_fields(fields: &mut BTreeMap<String, String>, nodes: &[Node], height: f64) {
    let (draw, labels) = drawing(nodes, height);
    for (key, ops) in [("_draw_", draw), ("_ldraw_", labels)] {
        if !ops.is_empty() {
            fields.insert(key.into(), format!("[{}]", ops.join(",")));
        }
    }
}
fn label_fields(fields: &mut BTreeMap<String, String>, nodes: &[Node], height: f64) {
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for node in nodes {
        let [x, y, w, h] = node.bounds;
        bounds[0] = bounds[0].min(x);
        bounds[1] = bounds[1].min(y);
        bounds[2] = bounds[2].max(x + w);
        bounds[3] = bounds[3].max(y + h);
    }
    if bounds[0].is_finite() {
        fields.insert(
            "lp".into(),
            gv_json_str(&format!(
                "{},{}",
                gv_fmt((bounds[0] + bounds[2]) / 2.),
                gv_fmt(height - (bounds[1] + bounds[3]) / 2.)
            )),
        );
        fields.insert(
            "lwidth".into(),
            gv_json_str(&gv_fmt((bounds[2] - bounds[0]) / 72.)),
        );
        fields.insert(
            "lheight".into(),
            gv_json_str(&gv_fmt((bounds[3] - bounds[1]) / 72.)),
        );
    }
}

struct Scope {
    name: String,
    parent: usize,
    attributes: GvAttrs,
    nodes: Vec<String>,
    edges: BTreeSet<usize>,
}

// Layout retains only clusters. Walk the parsed DOT as well so rank subgraphs,
// reopened named scopes, edge products and strict-edge membership keep their IDs.
fn scopes(ast: &GvDotGraph) -> Vec<Scope> {
    fn walk(
        statements: &[GvStatement],
        index: usize,
        scopes: &mut Vec<Scope>,
        ast: &GvDotGraph,
        edges: &mut Vec<(String, String)>,
    ) -> Vec<String> {
        let mut visited = Vec::new();
        for statement in statements {
            let ends = match statement {
                GvStatement::Attributes { target, attributes } => {
                    if target == "graph" {
                        scopes[index].attributes.extend_from(attributes);
                    }
                    continue;
                }
                GvStatement::Node { node, .. } => {
                    if !visited.contains(&node.id) {
                        visited.push(node.id.clone());
                    }
                    if !scopes[index].nodes.contains(&node.id) {
                        scopes[index].nodes.push(node.id.clone());
                    }
                    continue;
                }
                GvStatement::Subgraph(sub) => vec![GvEndpoint::Subgraph(sub.clone())],
                GvStatement::Edge { endpoints, .. } => endpoints.clone(),
            };
            let mut resolved = Vec::new();
            for end in ends {
                let ids = match end {
                    GvEndpoint::Node(node) => vec![node.id],
                    GvEndpoint::Subgraph(sub) => {
                        let child = sub
                            .id
                            .as_ref()
                            .and_then(|id| {
                                scopes
                                    .iter()
                                    .position(|s| s.parent == index && &s.name == id)
                            })
                            .unwrap_or_else(|| {
                                let child = scopes.len();
                                scopes.push(Scope {
                                    name: sub
                                        .id
                                        .clone()
                                        .unwrap_or_else(|| format!("%{}", child * 2 + 3)),
                                    parent: index,
                                    attributes: scopes[index].attributes.clone(),
                                    nodes: Vec::new(),
                                    edges: BTreeSet::new(),
                                });
                                child
                            });
                        let visited = walk(&sub.statements, child, scopes, ast, edges);
                        let nested = scopes[child].edges.clone();
                        scopes[index].edges.extend(nested);
                        visited
                    }
                };
                for id in &ids {
                    if !visited.contains(id) {
                        visited.push(id.clone());
                    }
                    if !scopes[index].nodes.contains(id) {
                        scopes[index].nodes.push(id.clone());
                    }
                }
                resolved.push(ids);
            }
            if matches!(statement, GvStatement::Edge { .. }) {
                for pair in resolved.windows(2) {
                    for tail in &pair[0] {
                        for head in &pair[1] {
                            let key = if ast.directed || tail <= head {
                                (tail.clone(), head.clone())
                            } else {
                                (head.clone(), tail.clone())
                            };
                            let existing = if ast.strict {
                                edges.iter().position(|e| e == &key)
                            } else {
                                None
                            };
                            let edge = existing.unwrap_or_else(|| {
                                edges.push(key);
                                edges.len() - 1
                            });
                            scopes[index].edges.insert(edge);
                        }
                    }
                }
            }
        }
        visited
    }
    let mut result = vec![Scope {
        name: ast.id.clone().unwrap_or_else(|| "%3".into()),
        parent: usize::MAX,
        attributes: GvAttrs::new(),
        nodes: Vec::new(),
        edges: BTreeSet::new(),
    }];
    walk(&ast.statements, 0, &mut result, ast, &mut Vec::new());
    result
}

pub(super) fn serialize(
    ast: &GvDotGraph,
    graph: &GvGraphLayout,
    layout: &str,
) -> Result<String, String> {
    let scopes = scopes(ast);
    let count = scopes.len() - 1;
    let indices: BTreeMap<_, _> = graph
        .nodes
        .iter()
        .enumerate()
        .map(|(i, n)| (n.id.as_str(), i + count))
        .collect();
    let mut edge_order: Vec<_> = (0..graph.edges.len()).collect();
    edge_order.sort_by_key(|&i| {
        (
            indices[graph.edges[i].tail.id.as_str()],
            indices[graph.edges[i].head.id.as_str()],
        )
    });
    let mut edge_ids = vec![0; graph.edges.len()];
    for (id, &i) in edge_order.iter().enumerate() {
        edge_ids[i] = id;
    }
    let height = graph.height;
    let pos = |p: GvPoint| format!("{},{}", gv_fmt(p.x), gv_fmt(height - p.y));
    let bb = |x, y, w, h| {
        gv_json_str(&format!(
            "{},{},{},{}",
            gv_fmt(x),
            gv_fmt(height - y - h),
            gv_fmt(x + w),
            gv_fmt(height - y)
        ))
    };
    let mut fields = attributes(&graph.attributes);
    fields.insert("name".into(), gv_json_str(&scopes[0].name));
    fields.insert("directed".into(), graph.directed.to_string());
    fields.insert("strict".into(), graph.strict.to_string());
    fields.insert("xdotversion".into(), gv_json_str("1.7"));
    fields.insert("_subgraph_cnt".into(), count.to_string());
    fields.insert("bb".into(), bb(0., 0., graph.width, height));
    let background = crate::geometry::rect(
        [0., 0., graph.width, height],
        0.,
        Some(crate::geometry::color(
            graph.attributes.get("bgcolor").unwrap_or("white"),
        )?),
        None,
    );
    let mut root_nodes = vec![background];
    if let Some(label) = graph.attributes.get("label") {
        let labels = scene::text(label, graph.width / 2., height - 12., &graph.attributes, "")?;
        label_fields(&mut fields, &labels, height);
        root_nodes.extend(labels);
    }
    draw_fields(&mut fields, &root_nodes, height);
    let mut objects = Vec::new();
    for (i, scope) in scopes.iter().enumerate().skip(1) {
        let mut obj = attributes(&scope.attributes);
        obj.insert("name".into(), gv_json_str(&scope.name));
        obj.insert("_gvid".into(), (i - 1).to_string());
        let children: Vec<_> = scopes
            .iter()
            .enumerate()
            .skip(1)
            .filter(|(_, s)| s.parent == i)
            .map(|(i, _)| (i - 1).to_string())
            .collect();
        if !children.is_empty() {
            obj.insert("subgraphs".into(), format!("[{}]", children.join(",")));
        }
        let nodes: Vec<_> = graph
            .nodes
            .iter()
            .filter(|n| scope.nodes.contains(&n.id))
            .map(|n| indices[n.id.as_str()].to_string())
            .collect();
        if !nodes.is_empty() {
            obj.insert("nodes".into(), format!("[{}]", nodes.join(",")));
        }
        let is_cluster = scope.name.starts_with("cluster");
        let mut edges: Vec<_> = if is_cluster && layout == "dot" {
            graph
                .edges
                .iter()
                .enumerate()
                .filter(|(_, e)| {
                    scope.nodes.contains(&e.tail.id) && scope.nodes.contains(&e.head.id)
                })
                .map(|(i, _)| edge_ids[i])
                .collect()
        } else {
            scope.edges.iter().map(|&i| edge_ids[i]).collect()
        };
        edges.sort_unstable();
        if !edges.is_empty() {
            obj.insert(
                "edges".into(),
                format!(
                    "[{}]",
                    edges
                        .iter()
                        .map(usize::to_string)
                        .collect::<Vec<_>>()
                        .join(",")
                ),
            );
        }
        if let Some(cluster) = graph.clusters.iter().find(|c| c.id == scope.name) {
            obj.insert(
                "bb".into(),
                bb(cluster.x, cluster.y, cluster.width, cluster.height),
            );
            let (fill, stroke) = scene::style(&cluster.attributes, false)?;
            let mut nodes = vec![crate::geometry::rect(
                [cluster.x, cluster.y, cluster.width, cluster.height],
                0.,
                fill,
                stroke,
            )];
            if let Some(label) = cluster.attributes.get("label") {
                let labels = scene::text(
                    label,
                    cluster.x + cluster.width / 2.,
                    cluster.y + 12.,
                    &cluster.attributes,
                    "",
                )?;
                label_fields(&mut obj, &labels, height);
                nodes.extend(labels);
            }
            draw_fields(&mut obj, &nodes, height);
        }
        objects.push(object(obj));
    }
    for node in &graph.nodes {
        let mut obj = attributes(&node.attributes);
        obj.entry("label".into())
            .or_insert_with(|| gv_json_str("\\N"));
        obj.insert("name".into(), gv_json_str(&node.id));
        obj.insert("_gvid".into(), indices[node.id.as_str()].to_string());
        obj.insert(
            "pos".into(),
            gv_json_str(&pos(GvPoint {
                x: node.x,
                y: node.y,
            })),
        );
        obj.insert("width".into(), gv_json_str(&gv_fmt(node.width / 72.)));
        obj.insert("height".into(), gv_json_str(&gv_fmt(node.height / 72.)));
        if !node
            .attributes
            .get("style")
            .is_some_and(|s| s.contains("invis"))
        {
            let mut nodes = scene::shape(node)?;
            if matches!(node.attributes.get("shape"), Some("record" | "Mrecord")) {
                nodes.extend(scene::record(node)?);
            } else {
                nodes.extend(scene::text(
                    node.attributes.get("label").unwrap_or(&node.id),
                    node.x,
                    node.y,
                    &node.attributes,
                    &node.id,
                )?);
            }
            draw_fields(&mut obj, &nodes, height);
        }
        objects.push(object(obj));
    }
    if !objects.is_empty() {
        fields.insert("objects".into(), format!("[{}]", objects.join(",")));
    }
    let mut edges = Vec::new();
    let edge_has_label = graph
        .edges
        .iter()
        .any(|e| e.attributes.get("label").is_some());
    for (i, edge) in graph.edges.iter().enumerate() {
        let id = edge_ids[i];
        let mut obj = attributes(&edge.attributes);
        if edge_has_label {
            obj.entry("label".into()).or_insert_with(|| gv_json_str(""));
        }
        obj.insert("_gvid".into(), id.to_string());
        for (key, endpoint) in [("tail", &edge.tail), ("head", &edge.head)] {
            obj.insert(key.into(), indices[endpoint.id.as_str()].to_string());
            let port = [endpoint.port.as_deref(), endpoint.compass.as_deref()]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join(":");
            if !port.is_empty() {
                obj.insert(format!("{key}port"), gv_json_str(&port));
            }
        }
        let hidden = edge
            .attributes
            .get("style")
            .is_some_and(|s| s.contains("invis"));
        let mut nodes = Vec::new();
        if !edge.path.is_empty() {
            let path = crate::svg::parse_path(&edge.path)?;
            let (_, stroke) = scene::style(&edge.attributes, false)?;
            let mut positions = Vec::new();
            let dir = edge.attributes.get("dir").unwrap_or("");
            let head = ((graph.directed && dir != "none" && dir != "back")
                || matches!(dir, "both" | "forward"))
                && edge.attributes.get("arrowhead") != Some("none");
            let tail =
                matches!(dir, "back" | "both") && edge.attributes.get("arrowtail") != Some("none");
            if edge.points.len() >= 2 {
                let last = edge.points.len() - 1;
                for (enabled, key, prefix, p, previous) in [
                    (
                        head,
                        "_hdraw_",
                        "e",
                        edge.points[last],
                        edge.points[last - 1],
                    ),
                    (tail, "_tdraw_", "s", edge.points[0], edge.points[1]),
                ] {
                    if enabled {
                        positions.push(format!("{prefix},{}", pos(p)));
                        if !hidden {
                            let (draw, _) =
                                drawing(&[scene::arrow(p, previous, &edge.attributes)?], height);
                            obj.insert(key.into(), format!("[{}]", draw.join(",")));
                        }
                    }
                }
            }
            // Graphviz's pos grammar always describes cubic splines, even for lines.
            let mut segments = path.segments.clone();
            if !segments
                .iter()
                .any(|s| matches!(s, PathSegment::CurveTo(_)))
            {
                let mut previous = [0.; 2];
                for segment in &mut segments {
                    match segment {
                        PathSegment::MoveTo(p) => previous = *p,
                        PathSegment::LineTo(p) => {
                            let end = *p;
                            *segment = PathSegment::CurveTo([
                                previous[0],
                                previous[1],
                                end[0],
                                end[1],
                                end[0],
                                end[1],
                            ]);
                            previous = end;
                        }
                        _ => {}
                    }
                }
            }
            for (_, _, points) in path_points(&segments, height) {
                positions.extend(points.into_iter().map(|s| s[1..s.len() - 1].to_string()));
            }
            obj.insert("pos".into(), gv_json_str(&positions.join(" ")));
            nodes.push(crate::geometry::path(segments, None, stroke));
        }
        if let Some(label) = edge.attributes.get("label").filter(|s| !s.is_empty()) {
            obj.insert("lp".into(), gv_json_str(&pos(edge.label)));
            nodes.extend(scene::text(
                label,
                edge.label.x,
                edge.label.y,
                &edge.attributes,
                "",
            )?);
        }
        if !hidden {
            draw_fields(&mut obj, &nodes, height);
        }
        edges.push(object(obj));
    }
    if !edges.is_empty() {
        fields.insert("edges".into(), format!("[{}]", edges.join(",")));
    }
    Ok(object(fields) + "\n")
}
