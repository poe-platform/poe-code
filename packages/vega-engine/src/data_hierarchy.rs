use super::*;
#[derive(Clone, Debug)]
pub struct Hierarchy {
    pub key: String,
    pub parent_key: Option<String>,
    pub ids: Vec<R>,
    pub nodes: Vec<R>,
    pub parents: Vec<Option<usize>>,
    pub children: Vec<Vec<usize>>,
    pub root: usize,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::fixtures::transform;
    fn parse(s: &str) -> Value {
        mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap()
    }
    fn rows(s: &str) -> Vec<Value> {
        if let Value::Array(v) = parse(s) {
            v
        } else {
            panic!()
        }
    }
    fn run(rows: Vec<Value>, ops: &str, c: &mut RenderContext) -> Result<Vec<Value>> {
        transform(
            rows,
            &self::rows(ops),
            c,
            &mut Budget::new(1_000_000, 10000),
        )
    }
    #[test]
    fn stratify_validates_and_tree_links_follow_reordered_ids() {
        let mut c = RenderContext {
            active_dataset: "tree".into(),
            ..Default::default()
        };
        let input = rows(r#"[{"id":"r"},{"id":"a","p":"r"},{"id":"b","p":"r"}]"#);
        let output=run(input,r#"[{"type":"stratify","key":"id","parentKey":"p"},{"type":"collect","sort":{"field":"id","order":"descending"}},{"type":"tree","size":[100,80]}]"#,&mut c).unwrap();
        let root = output
            .iter()
            .find(|r| field(r, "id") == string("r"))
            .unwrap();
        assert_eq!(field(root, "x"), Value::Number(50.));
        assert_eq!(field(root, "y"), Value::Number(0.));
        assert_eq!(field(root, "children"), Value::Number(2.));
        let links = crate::data::transform(
            c.hierarchies["tree"].nodes.clone(),
            &[parse(r#"{"type":"treelinks"}"#)],
            &mut c,
            &mut Budget::new(10000, 1000),
        )
        .unwrap()
        .iter()
        .map(crate::data::fixtures::json)
        .collect::<Vec<_>>();
        assert_eq!(links.len(), 2);
        for link in links {
            assert_eq!(field(&link, "source.id"), string("r"));
            assert_eq!(field(&link, "target.y"), Value::Number(80.));
        }
        for invalid in [
            r#"[{"id":"a"},{"id":"a"}]"#,
            r#"[{"id":"a","p":"z"}]"#,
            r#"[{"id":"a","p":"b"},{"id":"b","p":"a"}]"#,
            r#"[{"id":"a"},{"id":"b"}]"#,
        ] {
            assert!(
                run(
                    rows(invalid),
                    r#"[{"type":"stratify","key":"id","parentKey":"p"}]"#,
                    &mut c
                )
                .is_err()
            );
        }
    }
    #[test]
    fn hierarchy_layouts_preserve_weight_and_bounds() {
        for kind in ["treemap", "partition", "pack"] {
            let mut c = RenderContext {
                active_dataset: kind.into(),
                ..Default::default()
            };
            let output=run(rows(r#"[{"id":0},{"id":1,"p":0,"n":1},{"id":2,"p":0,"n":3}]"#),&format!(r#"[{{"type":"stratify","key":"id","parentKey":"p"}},{{"type":"{kind}","field":"n","size":[200,100]}}]"#),&mut c).unwrap();
            let root = &output[0];
            if kind == "pack" {
                assert_eq!(field(root, "x"), Value::Number(100.));
                assert!((number(&field(root, "r")) - 50.).abs() < 1e-10);
                for row in &output[1..] {
                    let d = (number(&field(row, "x")) - 100.).hypot(number(&field(row, "y")) - 50.);
                    assert!(d + number(&field(row, "r")) <= 50. + 1e-8);
                }
            } else {
                for row in &output {
                    assert!(number(&field(row, "x0")) >= 0.);
                    assert!(number(&field(row, "x1")) <= 200.);
                    assert!(number(&field(row, "y1")) <= 100.);
                }
                let area = |row: &Value| {
                    (number(&field(row, "x1")) - number(&field(row, "x0")))
                        * (number(&field(row, "y1")) - number(&field(row, "y0")))
                };
                assert!((area(&output[2]) / area(&output[1]) - 3.).abs() < 1e-8);
            }
        }
    }
    #[test]
    fn hierarchy_state_is_scoped_to_dataset() {
        let mut c = RenderContext {
            active_dataset: "a".into(),
            ..Default::default()
        };
        run(
            rows(r#"[{"id":1}]"#),
            r#"[{"type":"stratify","key":"id","parentKey":"parent"}]"#,
            &mut c,
        )
        .unwrap();
        c.active_dataset = "b".into();
        assert!(
            run(rows(r#"[{"id":1}]"#), r#"[{"type":"tree"}]"#, &mut c)
                .unwrap_err()
                .contains("hierarchy")
        );
    }
}

pub(super) fn stratify(
    rows: &[R],
    op: &Value,
    context: &mut RenderContext,
    budget: &mut Budget,
) -> Result<()> {
    let key_name = text(get(op, "key"));
    let parent_name = text(get(op, "parentKey"));
    if rows.is_empty() {
        return Err("Cannot stratify empty data".into());
    }
    let mut index = BTreeMap::new();
    let mut ids = Vec::with_capacity(rows.len());
    for (i, row) in rows.iter().enumerate() {
        budget.charge(1)?;
        let id = (row).field(&key_name);
        id.coercion_work(budget)?;
        let id_string = id.text();
        if index.insert(id_string.clone(), i).is_some() {
            return Err(format!("Duplicate hierarchy id: {id_string}"));
        }
        ids.push(id);
    }
    let mut parents = vec![None; rows.len()];
    let mut children = vec![vec![]; rows.len()];
    let mut root = None;
    for (i, row) in rows.iter().enumerate() {
        budget.charge(1)?;
        let parent = (row).field(&parent_name);
        parent.coercion_work(budget)?;
        if matches!(parent, R::Null | R::Undefined) || parent.text().is_empty() {
            if root.replace(i).is_some() {
                return Err("Hierarchy has multiple roots".into());
            }
        } else {
            let p = *index
                .get(&parent.text())
                .ok_or_else(|| format!("Missing hierarchy parent: {}", parent.text()))?;
            parents[i] = Some(p);
            children[p].push(i);
        }
    }
    let root = root.ok_or("Hierarchy has no root (cycle)")?;
    let mut stack = vec![root];
    let mut visited = 0;
    while let Some(i) = stack.pop() {
        budget.charge(1)?;
        visited += 1;
        stack.extend(&children[i]);
    }
    if visited != rows.len() {
        return Err("Hierarchy contains a cycle".into());
    }
    context.hierarchies.insert(
        context.active_dataset.clone(),
        Hierarchy {
            key: key_name,
            parent_key: Some(parent_name),
            ids,
            nodes: rows.to_vec(),
            parents,
            children,
            root,
        },
    );
    Ok(())
}
pub(super) fn links(rows: Vec<R>, context: &RenderContext, budget: &mut Budget) -> Result<Vec<R>> {
    let h = context
        .hierarchies
        .get(&context.active_dataset)
        .ok_or("Dataset has no hierarchy for treelinks")?;
    let present = rows
        .iter()
        .filter_map(|row| {
            if let R::Object(value) = row {
                Some(Rc::as_ptr(value))
            } else {
                None
            }
        })
        .collect::<std::collections::BTreeSet<_>>();
    budget.items(h.ids.len().saturating_sub(1))?;
    let mut out = Vec::new();
    let mut queue = vec![h.root];
    let mut pos = 0;
    while pos < queue.len() {
        let i = queue[pos];
        pos += 1;
        for &child in &h.children[i] {
            budget.charge(1)?;
            if [&h.nodes[i], &h.nodes[child]]
                .iter()
                .all(|node| matches!(node,R::Object(value) if present.contains(&Rc::as_ptr(value))))
            {
                out.push(R::object([
                    ("source".into(), h.nodes[i].clone()),
                    ("target".into(), h.nodes[child].clone()),
                ]));
            }
            queue.push(child);
        }
    }
    Ok(out)
}
fn param(op: &Value, name: &str, default: f64) -> f64 {
    op.get(name).map(number).unwrap_or(default)
}
fn pair(op: &Value, name: &str, default: [f64; 2]) -> [f64; 2] {
    if let Some(Value::Array(a)) = op.get(name) {
        [
            a.first().map(number).unwrap_or(default[0]),
            a.get(1).map(number).unwrap_or(default[1]),
        ]
    } else {
        default
    }
}

pub(super) fn layout(
    _rows: &mut [R],
    op: &Value,
    kind: &str,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<()> {
    let mut h = context
        .hierarchies
        .get(&context.active_dataset)
        .ok_or_else(|| format!("Dataset has no hierarchy for {kind}"))?
        .clone();
    let mut nodes = h.nodes.clone();
    let n = h.ids.len();
    let mut order = vec![h.root];
    let mut depth = vec![0; n];
    let mut height = vec![0; n];
    let mut weights = vec![0.; n];
    let field_name = op.get("field").map(text);
    let mut pos = 0;
    while pos < order.len() {
        let i = order[pos];
        pos += 1;
        for &c in &h.children[i] {
            depth[c] = depth[i] + 1;
            order.push(c);
        }
    }
    for &i in order.iter().rev() {
        budget.charge(1)?;
        weights[i] = field_name
            .as_ref()
            .map(|f| ((nodes[i]).field(f)).number())
            .unwrap_or(if h.children[i].is_empty() { 1. } else { 0. });
        if !weights[i].is_finite() {
            weights[i] = 0.;
        }
        weights[i] = weights[i].max(0.);
        for &c in &h.children[i] {
            weights[i] += weights[c];
            height[i] = height[i].max(height[c] + 1);
        }
    }
    if let Some(sort) = op.get("sort") {
        let fields = names(get(sort, "field"));
        let orders = names(get(sort, "order"));
        budget.charge(
            n.saturating_mul((n + 1).ilog2() as usize + 1)
                .saturating_mul(fields.len() + 1),
        )?;
        for children in &mut h.children {
            children.sort_by(|&a, &b| {
                for (j, f) in fields.iter().enumerate() {
                    let val = |i: usize| match f.as_str() {
                        "value" => R::Number(weights[i]),
                        "height" => R::Number(height[i] as f64),
                        "depth" => R::Number(depth[i] as f64),
                        _ => (nodes[i]).field(f.strip_prefix("data.").unwrap_or(f)),
                    };
                    let mut cmp = compare(&val(a), &val(b));
                    if orders.get(j).is_some_and(|s| s == "descending") {
                        cmp = cmp.reverse();
                    }
                    if cmp != Ordering::Equal {
                        return cmp;
                    }
                }
                Ordering::Equal
            });
        }
    }
    // Rebuild traversal after sorting; row order is deliberately preserved.
    order.clear();
    order.push(h.root);
    pos = 0;
    while pos < order.len() {
        let i = order[pos];
        pos += 1;
        order.extend(&h.children[i]);
    }
    let size = pair(op, "size", [1., 1.]);
    if size.iter().any(|v| !v.is_finite() || *v < 0.) {
        return Err("Invalid hierarchy layout size".into());
    }
    let fields = match kind {
        "tree" => vec!["x", "y", "depth", "children"],
        "pack" => vec!["x", "y", "r", "depth", "children"],
        _ => vec!["x0", "y0", "x1", "y1", "depth", "children"],
    };
    let names = as_names(op, &fields);
    let mut values = vec![[0.; 4]; n];
    match kind {
        "tree" => tree(&h, &order, (&depth, &height), op, size, &mut values, budget)?,
        "treemap" | "partition" => rectangles(
            &h,
            &order,
            (&depth, &height),
            &weights,
            op,
            &mut values,
            budget,
        )?,
        "pack" => {
            if let Some(radius) = op.get("radius") {
                let radius = text(radius);
                for i in 0..n {
                    if h.children[i].is_empty() {
                        let r = if let Some(fieldname) = radius.strip_prefix("data.") {
                            ((nodes[i]).field(fieldname)).number()
                        } else {
                            match radius.as_str() {
                                "value" => weights[i],
                                "depth" => depth[i] as f64,
                                _ => 0.,
                            }
                        };
                        weights[i] = if r.is_finite() { r.max(0.).powi(2) } else { 0. };
                    }
                }
            }
            pack(&h, &order, &weights, op, size, &mut values, budget)?;
        }
        _ => return Err(format!("Unsupported hierarchy layout: {kind}")),
    }
    let count = fields.len() - 2;
    for i in 0..n {
        budget.charge(fields.len())?;
        for (j, value) in values[i].iter().enumerate().take(count) {
            (nodes[i]).set_field(output_name(&names, j)?, R::Number(*value), budget)?;
        }
        (nodes[i]).set_field(
            output_name(&names, count)?,
            R::Number(depth[i] as f64),
            budget,
        )?;
        (nodes[i]).set_field(
            output_name(&names, count + 1)?,
            R::Number(h.children[i].len() as f64),
            budget,
        )?;
    }
    Ok(())
}

fn tree(
    h: &Hierarchy,
    order: &[usize],
    dimensions: (&[usize], &[usize]),
    op: &Value,
    size: [f64; 2],
    out: &mut [[f64; 4]],
    budget: &mut Budget,
) -> Result<()> {
    let (depth, height) = dimensions;
    let method = op.get("method").map(text).unwrap_or("tidy".into());
    if !["tidy", "cluster"].contains(&method.as_str()) {
        return Err(format!("Unknown tree method: {method}"));
    }
    let separation = get(op, "separation") != &Value::Bool(false);
    let sep = |a: usize, b: usize| {
        if !separation || h.parents[a] == h.parents[b] {
            1.
        } else {
            2.
        }
    };
    let mut leaves = Vec::new();
    let mut dfs = vec![h.root];
    while let Some(i) = dfs.pop() {
        if h.children[i].is_empty() {
            leaves.push(i)
        } else {
            dfs.extend(h.children[i].iter().rev());
        }
    }
    if method == "cluster" {
        let mut x = 0.;
        for (j, &i) in leaves.iter().enumerate() {
            if j > 0 {
                x += sep(leaves[j - 1], i);
            }
            out[i][0] = x;
        }
        for &i in order.iter().rev() {
            if !h.children[i].is_empty() {
                out[i][0] = h.children[i].iter().map(|&c| out[c][0]).sum::<f64>()
                    / h.children[i].len() as f64;
            }
        }
    } else {
        // Merge subtree contours from the leaves upward. All contour work is metered.
        let mut contours: Vec<Vec<(f64, f64, usize, usize)>> = vec![vec![]; out.len()];
        for &i in order.iter().rev() {
            budget.charge(1)?;
            let mut merged: Vec<(f64, f64, usize, usize)> = Vec::new();
            let mut centers = Vec::new();
            let mut owner = vec![0; h.ids.len()];
            for (j, &child) in h.children[i].iter().enumerate() {
                let mut stack = vec![child];
                while let Some(node) = stack.pop() {
                    budget.charge(1)?;
                    owner[node] = j;
                    stack.extend(&h.children[node]);
                }
            }
            for (child_index, &c) in h.children[i].iter().enumerate() {
                let contour = std::mem::take(&mut contours[c]);
                let mut shift: f64 = centers.last().copied().unwrap_or(-1.) + 1.;
                for (d, &(left, _, li, _)) in contour.iter().enumerate() {
                    budget.charge(1)?;
                    if let Some(&(_, right, _, ri)) = merged.get(d) {
                        let amount = right - left + sep(ri, li) - shift;
                        if amount > 0. {
                            let first = owner[ri];
                            let span = child_index - first;
                            if span > 1 {
                                for (j, center) in centers.iter_mut().enumerate().skip(first + 1) {
                                    let delta = amount * (j - first) as f64 / span as f64;
                                    *center += delta;
                                    out[h.children[i][j]][0] += delta;
                                }
                                for (left, right, li, ri) in &mut merged {
                                    budget.charge(1)?;
                                    if owner[*li] > first {
                                        *left += amount * (owner[*li] - first) as f64 / span as f64;
                                    }
                                    if owner[*ri] > first {
                                        *right +=
                                            amount * (owner[*ri] - first) as f64 / span as f64;
                                    }
                                }
                            }
                            shift += amount;
                        }
                    }
                }
                out[c][0] = shift;
                centers.push(shift);
                for (d, (left, right, li, ri)) in contour.into_iter().enumerate() {
                    if d == merged.len() {
                        merged.push((left + shift, right + shift, li, ri));
                    } else {
                        let previous = &mut merged[d];
                        if left + shift < previous.0 {
                            previous.0 = left + shift;
                            previous.2 = li;
                        }
                        if right + shift > previous.1 {
                            previous.1 = right + shift;
                            previous.3 = ri;
                        }
                    }
                }
            }
            let center = if centers.is_empty() {
                0.
            } else {
                (centers[0] + centers[centers.len() - 1]) / 2.
            };
            for &c in &h.children[i] {
                out[c][0] -= center;
            }
            let mut own = vec![(0., 0., i, i)];
            own.extend(
                merged
                    .into_iter()
                    .map(|(l, r, li, ri)| (l - center, r - center, li, ri)),
            );
            budget.items(own.len())?;
            contours[i] = own;
        }
        for &i in order {
            for &c in &h.children[i] {
                out[c][0] += out[i][0];
            }
        }
    }
    let root_x = out[h.root][0];
    if op.get("nodeSize").is_some() {
        let node = pair(op, "nodeSize", [1., 1.]);
        for &i in order {
            out[i][0] = (out[i][0] - root_x) * node[0];
            out[i][1] = if method == "cluster" {
                (height[h.root] - height[i]) as f64 * node[1]
            } else {
                depth[i] as f64 * node[1]
            };
        }
    } else {
        let indices = if method == "cluster" {
            leaves.clone()
        } else {
            order.to_vec()
        };
        let left = indices
            .iter()
            .copied()
            .reduce(|a, b| if out[b][0] < out[a][0] { b } else { a })
            .unwrap();
        let right = indices
            .iter()
            .copied()
            .reduce(|a, b| if out[b][0] > out[a][0] { b } else { a })
            .unwrap();
        let margin = sep(left, right) / 2.;
        let min = out[left][0] - margin;
        let width = out[right][0] + margin - min;
        let max_depth = *depth.iter().max().unwrap_or(&0);
        for &i in order {
            out[i][0] = (out[i][0] - min) / width * size[0];
            out[i][1] = if method == "cluster" {
                if height[h.root] == 0 {
                    0.
                } else {
                    (1. - height[i] as f64 / height[h.root] as f64) * size[1]
                }
            } else {
                depth[i] as f64 / (max_depth.max(1)) as f64 * size[1]
            };
        }
    }
    Ok(())
}

fn rectangles(
    h: &Hierarchy,
    order: &[usize],
    dimensions: (&[usize], &[usize]),
    weights: &[f64],
    op: &Value,
    out: &mut [[f64; 4]],
    budget: &mut Budget,
) -> Result<()> {
    let (depth, height) = dimensions;
    let size = pair(op, "size", [1., 1.]);
    let kind = text(get(op, "type"));
    let padding = param(op, "padding", 0.).max(0.);
    let inner = param(op, "paddingInner", padding).max(0.);
    let outer = param(op, "paddingOuter", padding).max(0.);
    let round = truthy(get(op, "round"));
    let method = op.get("method").map(text).unwrap_or("squarify".into());
    if ![
        "squarify",
        "resquarify",
        "binary",
        "dice",
        "slice",
        "slicedice",
    ]
    .contains(&method.as_str())
    {
        return Err(format!("Unknown treemap method: {method}"));
    }
    let levels = (height[h.root] + 1) as f64;
    let mut inset = vec![0.; out.len()];
    out[h.root] = if kind == "partition" {
        [padding, padding, size[0], size[1] / levels]
    } else {
        [0., 0., size[0], size[1]]
    };
    for &i in order {
        budget.charge(h.children[i].len() + 1)?;
        let mut node = out[i];
        if kind != "partition" {
            node[0] += inset[i];
            node[1] += inset[i];
            node[2] -= inset[i];
            node[3] -= inset[i];
            for axis in 0..2 {
                if node[axis] > node[axis + 2] {
                    let center = (node[axis] + node[axis + 2]) / 2.;
                    node[axis] = center;
                    node[axis + 2] = center;
                }
            }
            out[i] = node;
        }
        if h.children[i].is_empty() {
            continue;
        }
        let mut rect = if kind == "partition" {
            [
                node[0],
                size[1] * (depth[i] + 1) as f64 / levels,
                node[2],
                size[1] * (depth[i] + 2) as f64 / levels,
            ]
        } else {
            [
                node[0] + param(op, "paddingLeft", outer) - inner / 2.,
                node[1] + param(op, "paddingTop", outer) - inner / 2.,
                node[2] - param(op, "paddingRight", outer) + inner / 2.,
                node[3] - param(op, "paddingBottom", outer) + inner / 2.,
            ]
        };
        for axis in 0..2 {
            if rect[axis] > rect[axis + 2] {
                let center = (rect[axis] + rect[axis + 2]) / 2.;
                rect[axis] = center;
                rect[axis + 2] = center;
            }
        }
        if kind == "partition" {
            strip(&h.children[i], weights, weights[i], rect, true, out);
        } else {
            for &c in &h.children[i] {
                inset[c] = inner / 2.;
            }
            match method.as_str() {
                "dice" => strip(&h.children[i], weights, weights[i], rect, true, out),
                "slice" => strip(&h.children[i], weights, weights[i], rect, false, out),
                "slicedice" => strip(
                    &h.children[i],
                    weights,
                    weights[i],
                    rect,
                    depth[i] % 2 == 0,
                    out,
                ),
                "binary" => binary(&h.children[i], weights, weights[i], rect, out, budget)?,
                _ => squarify(
                    &h.children[i],
                    weights,
                    weights[i],
                    rect,
                    param(op, "ratio", (1. + 5f64.sqrt()) / 2.).max(1.),
                    out,
                    budget,
                )?,
            };
        }
    }
    for rect in out {
        if kind == "partition" {
            rect[2] -= padding;
            rect[3] -= padding;
            for axis in 0..2 {
                if rect[axis + 2] < rect[axis] {
                    let middle = (rect[axis] + rect[axis + 2]) / 2.;
                    rect[axis] = middle;
                    rect[axis + 2] = middle;
                }
            }
        }
        if round {
            for value in rect {
                *value = value.round();
            }
        }
    }
    Ok(())
}

fn strip(
    children: &[usize],
    weights: &[f64],
    sum: f64,
    rect: [f64; 4],
    horizontal: bool,
    out: &mut [[f64; 4]],
) {
    let axis = if horizontal { 0 } else { 1 };
    let mut at = rect[axis];
    let factor = if sum > 0. {
        (rect[axis + 2] - at) / sum
    } else {
        0.
    };
    for &c in children {
        let mut r = rect;
        r[axis] = at;
        at += weights[c] * factor;
        r[axis + 2] = at;
        out[c] = r;
    }
}
fn binary(
    children: &[usize],
    weights: &[f64],
    total: f64,
    rect: [f64; 4],
    out: &mut [[f64; 4]],
    budget: &mut Budget,
) -> Result<()> {
    let mut pending = vec![(children, rect, total)];
    while let Some((children, rect, total)) = pending.pop() {
        budget.charge(children.len() + 1)?;
        if children.len() == 1 {
            out[children[0]] = rect;
            continue;
        }
        if children.is_empty() {
            continue;
        }
        let mut prefixes = Vec::with_capacity(children.len());
        let mut sum = 0.;
        for &child in children {
            sum += weights[child];
            prefixes.push(sum);
        }
        let target = total / 2.;
        let mut split = prefixes
            .partition_point(|value| *value < target)
            .saturating_add(1)
            .clamp(1, children.len() - 1);
        if split > 1 && target - prefixes[split - 2] < prefixes[split - 1] - target {
            split -= 1;
        }
        let left = prefixes[split - 1];
        let axis = if rect[2] - rect[0] > rect[3] - rect[1] {
            0
        } else {
            1
        };
        let middle = rect[axis]
            + (rect[axis + 2] - rect[axis])
                * if total > 0. {
                    left / total
                } else {
                    split as f64 / children.len() as f64
                };
        let mut a = rect;
        let mut b = rect;
        a[axis + 2] = middle;
        b[axis] = middle;
        pending.push((&children[split..], b, total - left));
        pending.push((&children[..split], a, left));
    }
    Ok(())
}
fn squarify(
    children: &[usize],
    weights: &[f64],
    mut total: f64,
    mut rect: [f64; 4],
    ratio: f64,
    out: &mut [[f64; 4]],
    budget: &mut Budget,
) -> Result<()> {
    let mut start = 0;
    while start < children.len() {
        let width = rect[2] - rect[0];
        let height = rect[3] - rect[1];
        let short = width.min(height);
        if short <= 0. && total > 0. {
            let children = &children[start..];
            let sum = children.iter().map(|&c| weights[c]).sum::<f64>();
            let mut band = rect;
            let axis = if width < height { 1 } else { 0 };
            band[axis + 2] = rect[axis] + (rect[axis + 2] - rect[axis]) * sum / total;
            strip(children, weights, sum, band, width < height, out);
            break;
        }
        if short <= 0. || total <= 0. {
            strip(
                &children[start..],
                weights,
                total,
                rect,
                width < height,
                out,
            );
            break;
        }
        let unit = width * height / total;
        let quality = |sum: f64, min: f64, max: f64| {
            if min <= 0. || sum <= 0. {
                f64::INFINITY
            } else {
                let sum = sum * unit;
                let min = min * unit;
                let max = max * unit;
                (short * short * max * ratio / (sum * sum))
                    .max(sum * sum / (short * short * min * ratio))
            }
        };
        let mut end = start + 1;
        let mut sum = weights[children[start]];
        while sum == 0. && end < children.len() {
            sum += weights[children[end]];
            end += 1;
        }
        let mut min = sum;
        let mut max = sum;
        let mut score = quality(sum, min, max);
        while end < children.len() {
            budget.charge(1)?;
            let value = weights[children[end]];
            let next_min = min.min(value);
            let next = quality(sum + value, next_min, max.max(value));
            if next > score && sum > 0. {
                break;
            }
            sum += value;
            min = next_min;
            max = max.max(value);
            score = next;
            end += 1;
        }
        let mut band = rect;
        if width < height {
            band[3] = rect[1] + if total > 0. { height * sum / total } else { 0. };
            strip(&children[start..end], weights, sum, band, true, out);
            rect[1] = band[3];
        } else {
            band[2] = rect[0] + if total > 0. { width * sum / total } else { 0. };
            strip(&children[start..end], weights, sum, band, false, out);
            rect[0] = band[2];
        }
        total -= sum;
        start = end;
    }
    Ok(())
}
fn pack(
    h: &Hierarchy,
    order: &[usize],
    weights: &[f64],
    op: &Value,
    size: [f64; 2],
    out: &mut [[f64; 4]],
    budget: &mut Budget,
) -> Result<()> {
    let explicit_radius = op.get("radius").is_some();
    let padding = param(op, "padding", 0.).max(0.);
    let mut padding_units = if explicit_radius { padding / 2. } else { 0. };
    for pass in 0..if padding > 0. && !explicit_radius {
        2
    } else {
        1
    } {
        for &i in order.iter().rev() {
            budget.charge(1)?;
            if h.children[i].is_empty() {
                out[i] = [0., 0., weights[i].sqrt(), 0.];
                continue;
            }
            let mut circles = h.children[i]
                .iter()
                .map(|&c| [0., 0., out[c][2] + padding_units])
                .collect::<Vec<_>>();
            let radius = super::pack::circles(&mut circles, budget)?;
            for (&c, circle) in h.children[i].iter().zip(circles) {
                out[c][0] = circle[0];
                out[c][1] = circle[1];
                out[c][2] = circle[2] - padding_units;
            }
            out[i] = [0., 0., radius + padding_units, 0.];
        }
        if pass == 0 && padding > 0. {
            padding_units = padding * out[h.root][2] / size[0].min(size[1]).max(f64::MIN_POSITIVE);
        }
    }
    let factor = if explicit_radius {
        1.
    } else if out[h.root][2] > 0. {
        size[0].min(size[1]) / (2. * out[h.root][2])
    } else {
        1.
    };
    out[h.root][0] = size[0] / 2.;
    out[h.root][1] = size[1] / 2.;
    out[h.root][2] *= factor;
    for &i in order {
        for &c in &h.children[i] {
            out[c][0] = out[i][0] + out[c][0] * factor;
            out[c][1] = out[i][1] + out[c][1] * factor;
            out[c][2] *= factor;
        }
    }
    Ok(())
}

pub fn expression_call(
    name: &str,
    args: &[R],
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<Option<R>> {
    if name != "treePath" && name != "treeAncestors" {
        return Ok(None);
    }
    let dataset = args.first().map(R::text).unwrap_or_default();
    let Some(h) = context.hierarchies.get(&dataset) else {
        return Ok(Some(R::Undefined));
    };
    let find = |arg: Option<&R>| {
        arg.and_then(|value| {
            h.ids
                .iter()
                .position(|id| !matches!(id, R::Undefined) && id.text() == value.text())
        })
    };
    budget.charge(h.ids.len())?;
    let Some(source) = find(args.get(1)) else {
        return Ok(Some(R::Undefined));
    };
    let ancestors = |mut node: usize| {
        let mut nodes = vec![node];
        while let Some(parent) = h.parents[node] {
            nodes.push(parent);
            node = parent;
        }
        nodes
    };
    let mut path = ancestors(source);
    if name == "treePath" {
        let Some(target) = find(args.get(2)) else {
            return Ok(Some(R::Undefined));
        };
        let target_path = ancestors(target);
        let mut a = path.len();
        let mut b = target_path.len();
        while a > 0 && b > 0 && path[a - 1] == target_path[b - 1] {
            a -= 1;
            b -= 1;
        }
        path.truncate((a + 1).min(path.len()));
        path.extend(target_path[..b].iter().rev());
    }
    budget.items(path.len())?;
    budget.charge(path.len())?;
    Ok(Some(R::array(
        path.iter().map(|&i| h.nodes[i].clone()).collect(),
    )))
}

#[cfg(test)]
mod path_tests {
    use super::*;
    use crate::data::fixtures::runtime;
    #[test]
    fn missing_tree_lookups_are_undefined() {
        let context = RenderContext::default();
        let mut budget = Budget::new(1000, 100);
        for name in ["treePath", "treeAncestors"] {
            assert_eq!(
                expression_call(
                    name,
                    &[R::string("missing"), R::string("node")],
                    &context,
                    &mut budget
                )
                .unwrap(),
                Some(R::Undefined)
            );
        }
    }
    #[test]
    fn tree_expression_paths_include_common_ancestor_once() {
        let parse =
            |s: &str| mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap();
        let Value::Array(rows) =
            parse(r#"[{"id":"root"},{"id":"a","parent":"root"},{"id":"b","parent":"root"}]"#)
        else {
            panic!()
        };
        let rows = rows.iter().map(runtime).collect::<Vec<_>>();
        let mut c = RenderContext {
            active_dataset: "tree".into(),
            ..Default::default()
        };
        let mut b = Budget::new(1000, 100);
        stratify(
            &rows,
            &parse(r#"{"key":"id","parentKey":"parent"}"#),
            &mut c,
            &mut b,
        )
        .unwrap();
        c.datasets.insert("tree".into(), rows);
        let R::Array(path) = expression_call(
            "treePath",
            &[R::string("tree"), R::string("a"), R::string("b")],
            &c,
            &mut b,
        )
        .unwrap()
        .unwrap() else {
            panic!()
        };
        assert_eq!(
            path.borrow()
                .values
                .iter()
                .map(|r| r.field("id"))
                .collect::<Vec<_>>(),
            vec![R::string("a"), R::string("root"), R::string("b")]
        );
    }
}

#[cfg(test)]
mod recorded_tests {
    use super::*;
    use crate::data::fixtures::transform;
    #[test]
    fn padded_treemaps_match_recorded_upstream() {
        let Value::Array(cases)=mcp_protocol_rust::json::parse(br#"[{"rows":[{"id":"r"},{"id":"a","p":"r","n":1},{"id":"b","p":"r","n":3}],"ops":[{"type":"stratify","key":"id","parentKey":"p"},{"field":"n","size":[200,100],"type":"treemap","method":"slicedice"}],"expected":[{"id":"r","x0":0,"y0":0,"x1":200,"y1":100,"depth":0,"children":2},{"id":"a","p":"r","n":1,"x0":0,"y0":0,"x1":50,"y1":100,"depth":1,"children":0},{"id":"b","p":"r","n":3,"x0":50,"y0":0,"x1":200,"y1":100,"depth":1,"children":0}]},{"rows":[{"id":"r"},{"id":"a","p":"r","n":1},{"id":"b","p":"r","n":3}],"ops":[{"type":"stratify","key":"id","parentKey":"p"},{"field":"n","size":[200,100],"type":"treemap","paddingInner":2,"paddingOuter":3,"paddingTop":10,"round":true}],"expected":[{"id":"r","x0":0,"y0":0,"x1":200,"y1":100,"depth":0,"children":2},{"id":"a","p":"r","n":1,"x0":3,"y0":10,"x1":50,"y1":97,"depth":1,"children":0},{"id":"b","p":"r","n":3,"x0":52,"y0":10,"x1":197,"y1":97,"depth":1,"children":0}]},{"rows":[{"id":"r"},{"id":"a","p":"r"},{"id":"b","p":"r"},{"id":"c","p":"r","n":4},{"id":"aa","p":"a","n":2},{"id":"ab","p":"a","n":3},{"id":"ba","p":"b","n":1},{"id":"baa","p":"ba","n":5}],"ops":[{"type":"stratify","key":"id","parentKey":"p"},{"field":"n","size":[200,100],"type":"treemap","paddingInner":2,"paddingOuter":3,"paddingTop":10,"round":true}],"expected":[{"id":"r","x0":0,"y0":0,"x1":200,"y1":100,"depth":0,"children":3},{"id":"a","p":"r","x0":3,"y0":10,"x1":145,"y1":48,"depth":1,"children":2},{"id":"b","p":"r","x0":3,"y0":50,"x1":145,"y1":97,"depth":1,"children":1},{"id":"c","p":"r","n":4,"x0":147,"y0":10,"x1":197,"y1":97,"depth":1,"children":0},{"id":"aa","p":"a","n":2,"x0":6,"y0":20,"x1":59,"y1":45,"depth":2,"children":0},{"id":"ab","p":"a","n":3,"x0":61,"y0":20,"x1":142,"y1":45,"depth":2,"children":0},{"id":"ba","p":"b","n":1,"x0":6,"y0":60,"x1":142,"y1":94,"depth":2,"children":1},{"id":"baa","p":"ba","n":5,"x0":9,"y0":70,"x1":117,"y1":91,"depth":3,"children":0}]}]"#,Default::default()).unwrap()else{panic!()};
        for case in cases {
            let Value::Array(rows) = field(&case, "rows") else {
                panic!()
            };
            let Value::Array(ops) = field(&case, "ops") else {
                panic!()
            };
            let mut context = RenderContext {
                active_dataset: "tree".into(),
                ..Default::default()
            };
            let actual =
                transform(rows, &ops, &mut context, &mut Budget::new(100000, 1000)).unwrap();
            let Value::Array(expected) = field(&case, "expected") else {
                panic!()
            };
            for (a, e) in actual.iter().zip(&expected) {
                for name in ["x0", "y0", "x1", "y1", "depth", "children"] {
                    assert_eq!(field(a, name), field(e, name), "{name}");
                }
            }
        }
    }
}

#[cfg(test)]
mod recorded_pack_tests {
    use super::*;
    use crate::data::fixtures::transform;
    #[test]
    fn packing_matches_recorded_upstream() {
        let Value::Array(cases)=mcp_protocol_rust::json::parse(br#"[{"rows":[{"id":"r"},{"id":"a","p":"r"},{"id":"b","p":"r"},{"id":"c","p":"r","n":4},{"id":"aa","p":"a","n":2},{"id":"ab","p":"a","n":3},{"id":"ba","p":"b","n":1},{"id":"baa","p":"ba","n":5}],"ops":[{"type":"stratify","key":"id","parentKey":"p"},{"field":"n","size":[200,100],"type":"pack"}],"expected":[{"id":"r","x":100,"y":50,"r":49.99999999999999,"depth":0,"children":3},{"id":"a","p":"r","x":79.5685224916687,"y":44.6785056738173,"r":28.88688618329729,"depth":1,"children":2},{"id":"b","p":"r","x":128.98548293739788,"y":44.6785056738173,"r":20.530074262431892,"depth":1,"children":1},{"id":"c","p":"r","n":4,"x":111.56068400224578,"y":79.44948351703863,"r":18.362656653566628,"depth":1,"children":0},{"id":"aa","p":"a","n":2,"x":63.665995348708655,"y":44.6785056738173,"r":12.984359040337239,"depth":2,"children":0},{"id":"ab","p":"a","n":3,"x":92.55288153200594,"y":44.6785056738173,"r":15.902527142960047,"depth":2,"children":0},{"id":"ba","p":"b","n":1,"x":128.98548293739788,"y":44.6785056738173,"r":20.530074262431892,"depth":2,"children":1},{"id":"baa","p":"ba","n":5,"x":128.98548293739788,"y":44.6785056738173,"r":20.530074262431892,"depth":3,"children":0}]},{"rows":[{"id":"r"},{"id":"a","p":"r"},{"id":"b","p":"r"},{"id":"c","p":"r","n":4},{"id":"aa","p":"a","n":2},{"id":"ab","p":"a","n":3},{"id":"ba","p":"b","n":1},{"id":"baa","p":"ba","n":5}],"ops":[{"type":"stratify","key":"id","parentKey":"p"},{"field":"n","size":[200,100],"type":"pack","padding":3}],"expected":[{"id":"r","x":100,"y":50,"r":50,"depth":0,"children":3},{"id":"a","p":"r","x":78.24324986115495,"y":50,"r":25.914670571444844,"depth":1,"children":2},{"id":"b","p":"r","x":127.07896021629989,"y":50,"r":20.59246049399,"depth":1,"children":1},{"id":"c","p":"r","n":4,"x":107.00241253252773,"y":81.28640340355533,"r":14.25296732918424,"depth":1,"children":0},{"id":"aa","p":"a","n":2,"x":64.7355284299167,"y":50,"r":10.078369850496493,"depth":2,"children":0},{"id":"ab","p":"a","n":3,"x":89.4859093565065,"y":50,"r":12.343431786383196,"depth":2,"children":0},{"id":"ba","p":"b","n":1,"x":127.07896021629989,"y":50,"r":18.263881204279897,"depth":2,"children":1},{"id":"baa","p":"ba","n":5,"x":127.07896021629989,"y":50,"r":15.935301914569795,"depth":3,"children":0}]},{"rows":[{"id":0},{"id":1,"p":0,"n":1},{"id":2,"p":0,"n":2},{"id":3,"p":0,"n":3},{"id":4,"p":0,"n":4},{"id":5,"p":0,"n":5},{"id":6,"p":0,"n":6},{"id":7,"p":0,"n":7},{"id":8,"p":0,"n":8},{"id":9,"p":0,"n":9},{"id":10,"p":0,"n":10},{"id":11,"p":0,"n":11},{"id":12,"p":0,"n":12},{"id":13,"p":0,"n":13},{"id":14,"p":0,"n":14},{"id":15,"p":0,"n":15}],"ops":[{"type":"stratify","key":"id","parentKey":"p"},{"field":"n","size":[200,100],"type":"pack"}],"expected":[{"id":0,"x":100,"y":50,"r":50,"depth":0,"children":15},{"id":1,"p":0,"n":1,"x":95.97161577030985,"y":52.52033847196704,"r":3.3932675452618395,"depth":1,"children":0},{"id":2,"p":0,"n":2,"x":104.16368829884144,"y":52.52033847196704,"r":4.798804983269754,"depth":1,"children":0},{"id":3,"p":0,"n":3,"x":98.35649603264345,"y":61.4789090825086,"r":5.8773117920680304,"depth":1,"children":0},{"id":4,"p":0,"n":4,"x":98.20049797707966,"y":42.587540990295984,"r":6.786535090523679,"depth":1,"children":0},{"id":5,"p":0,"n":5,"x":111.79786558076196,"y":62.274403948131585,"r":7.587576897049318,"depth":1,"children":0},{"id":6,"p":0,"n":6,"x":113.28984928441221,"y":43.10755630276217,"r":8.311774046637929,"depth":1,"children":0},{"id":7,"p":0,"n":7,"x":84.30920978175939,"y":56.64710053553434,"r":8.977742056669436,"depth":1,"children":0},{"id":8,"p":0,"n":8,"x":82.42377223247544,"y":38.16768420184342,"r":9.597609966539508,"depth":1,"children":0},{"id":9,"p":0,"n":9,"x":127.8050043261365,"y":54.56393803159141,"r":10.179802635785519,"depth":1,"children":0},{"id":10,"p":0,"n":10,"x":101.91874639853293,"y":77.7001378284669,"r":10.730454153355911,"depth":1,"children":0},{"id":11,"p":0,"n":11,"x":104.4368805821834,"y":25.659000485680743,"r":11.254195260923831,"depth":1,"children":0},{"id":12,"p":0,"n":12,"x":79.4515988042259,"y":76.80236289192649,"r":11.754623584136061,"depth":1,"children":0},{"id":13,"p":0,"n":13,"x":82.87574447676833,"y":16.34015299451606,"r":12.234600125809385,"depth":1,"children":0},{"id":14,"p":0,"n":14,"x":125.34335792932083,"y":77.37278678058902,"r":12.696444576029242,"depth":1,"children":0},{"id":15,"p":0,"n":15,"x":63.14274438437753,"y":50.223178825277884,"r":13.142068692025227,"depth":1,"children":0}]},{"rows":[{"id":0},{"id":1,"p":0,"n":1},{"id":2,"p":0,"n":2},{"id":3,"p":0,"n":3},{"id":4,"p":0,"n":4},{"id":5,"p":0,"n":5},{"id":6,"p":0,"n":6},{"id":7,"p":0,"n":7},{"id":8,"p":0,"n":8},{"id":9,"p":0,"n":9},{"id":10,"p":0,"n":10},{"id":11,"p":0,"n":11},{"id":12,"p":0,"n":12},{"id":13,"p":0,"n":13},{"id":14,"p":0,"n":14},{"id":15,"p":0,"n":15}],"ops":[{"type":"stratify","key":"id","parentKey":"p"},{"field":"n","size":[200,100],"type":"pack","padding":3}],"expected":[{"id":0,"x":100,"y":50,"r":50,"depth":0,"children":15},{"id":1,"p":0,"n":1,"x":94.69987594496263,"y":50.18043314800664,"r":2.889299416166551,"depth":1,"children":0},{"id":2,"p":0,"n":2,"x":104.2297017518118,"y":50.18043314800664,"r":4.086086420099403,"depth":1,"children":0},{"id":3,"p":0,"n":3,"x":98.07752707790307,"y":60.0675646435125,"r":5.004413387079561,"depth":1,"children":0},{"id":4,"p":0,"n":4,"x":97.98030231238347,"y":39.44825359530541,"r":5.778598832333103,"depth":1,"children":0},{"id":5,"p":0,"n":5,"x":112.08427224399547,"y":60.66599782903687,"r":6.460669901898864,"depth":1,"children":0},{"id":6,"p":0,"n":6,"x":113.38207894334964,"y":39.96216483414891,"r":7.077309283729392,"depth":1,"children":0},{"id":7,"p":0,"n":7,"x":83.28071054808481,"y":56.57583847012014,"r":7.64436771838081,"depth":1,"children":0},{"id":8,"p":0,"n":8,"x":81.51579280157115,"y":38.289833139514954,"r":8.172172840198805,"depth":1,"children":0},{"id":9,"p":0,"n":9,"x":127.36493493018403,"y":51.76711452394568,"r":8.667898248499654,"depth":1,"children":0},{"id":10,"p":0,"n":10,"x":102.59546652906185,"y":76.14027325631565,"r":9.136766997281027,"depth":1,"children":0},{"id":11,"p":0,"n":11,"x":104.67875459514809,"y":22.831839280357677,"r":9.582722070417367,"depth":1,"children":0},{"id":12,"p":0,"n":12,"x":80.90125444947694,"y":76.64289304397329,"r":10.008826774159122,"depth":1,"children":0},{"id":13,"p":0,"n":13,"x":82.84179089225972,"y":17.18732232275366,"r":10.41751719515667,"depth":1,"children":0},{"id":14,"p":0,"n":14,"x":63.36539252658984,"y":49.88387314796607,"r":10.810768503101214,"depth":1,"children":0},{"id":15,"p":0,"n":15,"x":125.47431408968309,"y":75.79747729251045,"r":11.190208521019866,"depth":1,"children":0}]}]"#,Default::default()).unwrap()else{panic!()};
        for case in cases {
            let Value::Array(rows) = field(&case, "rows") else {
                panic!()
            };
            let Value::Array(ops) = field(&case, "ops") else {
                panic!()
            };
            let mut context = RenderContext {
                active_dataset: "tree".into(),
                ..Default::default()
            };
            let actual =
                transform(rows, &ops, &mut context, &mut Budget::new(1000000, 1000)).unwrap();
            let Value::Array(expected) = field(&case, "expected") else {
                panic!()
            };
            for (a, e) in actual.iter().zip(&expected) {
                for name in ["x", "y", "r"] {
                    assert!(
                        (number(&field(a, name)) - number(&field(e, name))).abs() < 1e-7,
                        "{name}: {:?} != {:?}",
                        a,
                        e
                    );
                }
            }
        }
    }
}

#[cfg(test)]
mod varied_tests {
    use super::*;
    use crate::data::fixtures::transform;
    #[test]
    fn internal_weights_zero_leaves_and_apportionment_match_reference() {
        let Value::Array(cases)=mcp_protocol_rust::json::parse(br#"[{"rows":[{"id":0},{"id":1,"p":0,"n":2},{"id":2,"p":1,"n":3},{"id":3,"p":2,"n":2},{"id":4,"p":0,"n":1},{"id":5,"p":1,"n":4},{"id":6,"p":4,"n":7},{"id":7,"p":0,"n":4},{"id":8,"p":6,"n":6},{"id":9,"p":6,"n":0}],"ops":[{"type":"stratify","key":"id","parentKey":"p"},{"field":"n","size":[200,100],"type":"partition","padding":2,"round":true}],"expected":[{"id":0,"x0":2,"y0":2,"x1":198,"y1":23,"depth":0,"children":3},{"id":1,"p":0,"n":2,"x0":2,"y0":25,"x1":75,"y1":48,"depth":1,"children":2},{"id":2,"p":1,"n":3,"x0":2,"y0":50,"x1":34,"y1":73,"depth":2,"children":1},{"id":3,"p":2,"n":2,"x0":2,"y0":75,"x1":14,"y1":98,"depth":3,"children":0},{"id":4,"p":0,"n":1,"x0":77,"y0":25,"x1":171,"y1":48,"depth":1,"children":1},{"id":5,"p":1,"n":4,"x0":36,"y0":50,"x1":61,"y1":73,"depth":2,"children":0},{"id":6,"p":4,"n":7,"x0":77,"y0":50,"x1":164,"y1":73,"depth":2,"children":2},{"id":7,"p":0,"n":4,"x0":173,"y0":25,"x1":198,"y1":48,"depth":1,"children":0},{"id":8,"p":6,"n":6,"x0":77,"y0":75,"x1":116,"y1":98,"depth":3,"children":0},{"id":9,"p":6,"n":0,"x0":117,"y0":75,"x1":117,"y1":98,"depth":3,"children":0}]},{"rows":[{"id":0},{"id":1,"p":0,"n":2},{"id":2,"p":1,"n":3},{"id":3,"p":2,"n":2},{"id":4,"p":0,"n":1},{"id":5,"p":1,"n":4},{"id":6,"p":4,"n":7},{"id":7,"p":0,"n":4},{"id":8,"p":6,"n":6},{"id":9,"p":6,"n":0}],"ops":[{"type":"stratify","key":"id","parentKey":"p"},{"field":"n","size":[200,100],"type":"treemap","method":"binary"}],"expected":[{"id":0,"x0":0,"y0":0,"x1":200,"y1":100,"depth":0,"children":3},{"id":1,"p":0,"n":2,"x0":0,"y0":0,"x1":75.86206896551724,"y1":100,"depth":1,"children":2},{"id":2,"p":1,"n":3,"x0":0,"y0":0,"x1":75.86206896551724,"y1":45.45454545454545,"depth":2,"children":1},{"id":3,"p":2,"n":2,"x0":0,"y0":0,"x1":75.86206896551724,"y1":45.45454545454545,"depth":3,"children":0},{"id":4,"p":0,"n":1,"x0":75.86206896551724,"y0":0,"x1":172.41379310344826,"y1":100,"depth":1,"children":1},{"id":5,"p":1,"n":4,"x0":0,"y0":45.45454545454545,"x1":75.86206896551724,"y1":100,"depth":2,"children":0},{"id":6,"p":4,"n":7,"x0":75.86206896551724,"y0":0,"x1":172.41379310344826,"y1":100,"depth":2,"children":2},{"id":7,"p":0,"n":4,"x0":172.41379310344826,"y0":0,"x1":200,"y1":100,"depth":1,"children":0},{"id":8,"p":6,"n":6,"x0":75.86206896551724,"y0":0,"x1":172.41379310344826,"y1":46.15384615384615,"depth":3,"children":0},{"id":9,"p":6,"n":0,"x0":75.86206896551724,"y0":46.15384615384615,"x1":172.41379310344826,"y1":100,"depth":3,"children":0}]},{"rows":[{"id":0},{"id":1,"p":0,"n":2},{"id":2,"p":1,"n":1},{"id":3,"p":0,"n":5},{"id":4,"p":0,"n":7},{"id":5,"p":3,"n":9},{"id":6,"p":2,"n":4},{"id":7,"p":0,"n":3},{"id":8,"p":5,"n":4},{"id":9,"p":0,"n":6},{"id":10,"p":6,"n":6},{"id":11,"p":3,"n":9},{"id":12,"p":7,"n":5}],"ops":[{"type":"stratify","key":"id","parentKey":"p"},{"field":"n","size":[200,100],"type":"tree"}],"expected":[{"id":0,"x":100,"y":0,"depth":0,"children":5},{"id":1,"p":0,"n":2,"x":14.285714285714286,"y":25,"depth":1,"children":1},{"id":2,"p":1,"n":1,"x":14.285714285714286,"y":50,"depth":2,"children":1},{"id":3,"p":0,"n":5,"x":85.71428571428572,"y":25,"depth":1,"children":2},{"id":4,"p":0,"n":7,"x":121.42857142857143,"y":25,"depth":1,"children":0},{"id":5,"p":3,"n":9,"x":71.42857142857143,"y":50,"depth":2,"children":1},{"id":6,"p":2,"n":4,"x":14.285714285714286,"y":75,"depth":3,"children":1},{"id":7,"p":0,"n":3,"x":157.14285714285714,"y":25,"depth":1,"children":1},{"id":8,"p":5,"n":4,"x":71.42857142857143,"y":75,"depth":3,"children":0},{"id":9,"p":0,"n":6,"x":185.71428571428572,"y":25,"depth":1,"children":0},{"id":10,"p":6,"n":6,"x":14.285714285714286,"y":100,"depth":4,"children":0},{"id":11,"p":3,"n":9,"x":100,"y":50,"depth":2,"children":0},{"id":12,"p":7,"n":5,"x":157.14285714285714,"y":50,"depth":2,"children":0}]},{"rows":[{"id":0},{"id":1,"p":0,"n":9},{"id":2,"p":0,"n":3},{"id":3,"p":0,"n":3},{"id":4,"p":1,"n":7},{"id":5,"p":0,"n":4},{"id":6,"p":3,"n":3},{"id":7,"p":3,"n":6},{"id":8,"p":5,"n":4},{"id":9,"p":0,"n":0},{"id":10,"p":0,"n":3},{"id":11,"p":10,"n":3},{"id":12,"p":7,"n":1},{"id":13,"p":7,"n":0},{"id":14,"p":4,"n":4},{"id":15,"p":1,"n":7},{"id":16,"p":7,"n":3},{"id":17,"p":3,"n":2},{"id":18,"p":7,"n":7},{"id":19,"p":0,"n":0},{"id":20,"p":1,"n":6}],"ops":[{"type":"stratify","key":"id","parentKey":"p"},{"field":"n","size":[200,100],"type":"treemap","method":"squarify"}],"expected":[{"id":0,"x0":0,"y0":0,"x1":200,"y1":100,"depth":0,"children":7},{"id":1,"p":0,"n":9,"x0":0,"y0":0,"x1":88,"y1":100,"depth":1,"children":3},{"id":2,"p":0,"n":3,"x0":88,"y0":0,"x1":162.66666666666669,"y1":10.714285714285715,"depth":1,"children":0},{"id":3,"p":0,"n":3,"x0":88,"y0":10.714285714285715,"x1":162.66666666666669,"y1":100,"depth":1,"children":3},{"id":4,"p":1,"n":7,"x0":0,"y0":0,"x1":53.777777777777786,"y1":54.54545454545455,"depth":2,"children":1},{"id":5,"p":0,"n":4,"x0":162.66666666666669,"y0":0,"x1":200,"y1":57.142857142857146,"depth":1,"children":1},{"id":6,"p":3,"n":3,"x0":88,"y0":10.714285714285715,"x1":99.2,"y1":82.14285714285714,"depth":2,"children":0},{"id":7,"p":3,"n":6,"x0":99.2,"y0":10.714285714285715,"x1":162.66666666666669,"y1":82.14285714285714,"depth":2,"children":4},{"id":8,"p":5,"n":4,"x0":162.66666666666669,"y0":0,"x1":200,"y1":28.571428571428573,"depth":2,"children":0},{"id":9,"p":0,"n":0,"x0":162.66666666666669,"y0":57.142857142857146,"x1":162.66666666666669,"y1":100,"depth":1,"children":0},{"id":10,"p":0,"n":3,"x0":162.66666666666669,"y0":57.142857142857146,"x1":200,"y1":100,"depth":1,"children":1},{"id":11,"p":10,"n":3,"x0":162.66666666666669,"y0":57.142857142857146,"x1":200,"y1":78.57142857142857,"depth":2,"children":0},{"id":12,"p":7,"n":1,"x0":99.2,"y0":10.714285714285715,"x1":162.66666666666669,"y1":14.915966386554622,"depth":3,"children":0},{"id":13,"p":7,"n":0,"x0":99.2,"y0":14.915966386554622,"x1":99.2,"y1":56.93277310924369,"depth":3,"children":0},{"id":14,"p":4,"n":4,"x0":0,"y0":0,"x1":53.777777777777786,"y1":19.834710743801654,"depth":3,"children":0},{"id":15,"p":1,"n":7,"x0":53.777777777777786,"y0":0,"x1":88.00000000000001,"y1":54.54545454545455,"depth":2,"children":0},{"id":16,"p":7,"n":3,"x0":99.2,"y0":14.915966386554622,"x1":118.24000000000001,"y1":56.93277310924369,"depth":3,"children":0},{"id":17,"p":3,"n":2,"x0":88,"y0":82.14285714285714,"x1":117.86666666666667,"y1":100,"depth":2,"children":0},{"id":18,"p":7,"n":7,"x0":118.24000000000001,"y0":14.915966386554622,"x1":162.66666666666669,"y1":56.93277310924369,"depth":3,"children":0},{"id":19,"p":0,"n":0,"x0":162.66666666666669,"y0":100,"x1":200,"y1":100,"depth":1,"children":0},{"id":20,"p":1,"n":6,"x0":0,"y0":54.54545454545455,"x1":35.2,"y1":100,"depth":2,"children":0}]},{"rows":[{"id":0},{"id":1,"p":0,"n":2},{"id":2,"p":1,"n":1},{"id":3,"p":0,"n":5},{"id":4,"p":0,"n":7},{"id":5,"p":3,"n":9},{"id":6,"p":2,"n":4},{"id":7,"p":0,"n":3},{"id":8,"p":5,"n":4},{"id":9,"p":0,"n":6},{"id":10,"p":6,"n":6},{"id":11,"p":3,"n":9},{"id":12,"p":7,"n":5}],"ops":[{"type":"stratify","key":"id","parentKey":"p"},{"field":"n","size":[200,100],"type":"treemap","paddingInner":2,"paddingOuter":3,"paddingTop":10,"round":true}],"expected":[{"id":0,"x0":0,"y0":0,"x1":200,"y1":100,"depth":0,"children":5},{"id":1,"p":0,"n":2,"x0":3,"y0":10,"x1":130,"y1":37,"depth":1,"children":1},{"id":2,"p":1,"n":1,"x0":6,"y0":20,"x1":108,"y1":34,"depth":2,"children":1},{"id":3,"p":0,"n":5,"x0":3,"y0":39,"x1":130,"y1":97,"depth":1,"children":2},{"id":4,"p":0,"n":7,"x0":132,"y0":10,"x1":161,"y1":72,"depth":1,"children":0},{"id":5,"p":3,"n":9,"x0":6,"y0":49,"x1":63,"y1":94,"depth":2,"children":1},{"id":6,"p":2,"n":4,"x0":9,"y0":30,"x1":96,"y1":31,"depth":3,"children":1},{"id":7,"p":0,"n":3,"x0":163,"y0":10,"x1":197,"y1":72,"depth":1,"children":1},{"id":8,"p":5,"n":4,"x0":9,"y0":59,"x1":23,"y1":91,"depth":3,"children":0},{"id":9,"p":0,"n":6,"x0":132,"y0":74,"x1":197,"y1":97,"depth":1,"children":0},{"id":10,"p":6,"n":6,"x0":12,"y0":34,"x1":60,"y1":34,"depth":4,"children":0},{"id":11,"p":3,"n":9,"x0":65,"y0":49,"x1":104,"y1":94,"depth":2,"children":0},{"id":12,"p":7,"n":5,"x0":166,"y0":20,"x1":194,"y1":50,"depth":2,"children":0}]},{"rows":[{"id":0},{"id":1,"p":0,"n":2},{"id":2,"p":0,"n":5},{"id":3,"p":2,"n":6},{"id":4,"p":2,"n":3},{"id":5,"p":4,"n":2},{"id":6,"p":5,"n":5},{"id":7,"p":1,"n":7},{"id":8,"p":1,"n":9},{"id":9,"p":0,"n":8},{"id":10,"p":0,"n":3},{"id":11,"p":7,"n":4},{"id":12,"p":1,"n":9},{"id":13,"p":0,"n":6},{"id":14,"p":13,"n":7}],"ops":[{"type":"stratify","key":"id","parentKey":"p"},{"field":"n","size":[200,100],"type":"treemap","method":"binary"}],"expected":[{"id":0,"x0":0,"y0":0,"x1":200,"y1":100,"depth":0,"children":5},{"id":1,"p":0,"n":2,"x0":0,"y0":0,"x1":81.57894736842105,"y1":100,"depth":1,"children":3},{"id":2,"p":0,"n":5,"x0":81.57894736842105,"y0":0,"x1":136.8421052631579,"y1":100,"depth":1,"children":2},{"id":3,"p":2,"n":6,"x0":81.57894736842105,"y0":0,"x1":136.8421052631579,"y1":28.571428571428573,"depth":2,"children":0},{"id":4,"p":2,"n":3,"x0":81.57894736842105,"y0":28.571428571428573,"x1":136.8421052631579,"y1":100,"depth":2,"children":1},{"id":5,"p":4,"n":2,"x0":81.57894736842105,"y0":28.571428571428573,"x1":136.8421052631579,"y1":100,"depth":3,"children":1},{"id":6,"p":5,"n":5,"x0":81.57894736842105,"y0":28.571428571428573,"x1":136.8421052631579,"y1":100,"depth":4,"children":0},{"id":7,"p":1,"n":7,"x0":0,"y0":0,"x1":44.868421052631575,"y1":64.51612903225806,"depth":2,"children":1},{"id":8,"p":1,"n":9,"x0":44.868421052631575,"y0":0,"x1":81.57894736842105,"y1":64.51612903225806,"depth":2,"children":0},{"id":9,"p":0,"n":8,"x0":136.8421052631579,"y0":0,"x1":182.77511961722487,"y1":45.833333333333336,"depth":1,"children":0},{"id":10,"p":0,"n":3,"x0":182.77511961722487,"y0":0,"x1":200,"y1":45.833333333333336,"depth":1,"children":0},{"id":11,"p":7,"n":4,"x0":0,"y0":0,"x1":44.868421052631575,"y1":64.51612903225806,"depth":3,"children":0},{"id":12,"p":1,"n":9,"x0":0,"y0":64.51612903225806,"x1":81.57894736842105,"y1":100,"depth":2,"children":0},{"id":13,"p":0,"n":6,"x0":136.8421052631579,"y0":45.833333333333336,"x1":200,"y1":100,"depth":1,"children":1},{"id":14,"p":13,"n":7,"x0":136.8421052631579,"y0":45.833333333333336,"x1":200,"y1":100,"depth":2,"children":0}]},{"rows":[{"id":0},{"id":1,"p":0,"n":9},{"id":2,"p":0,"n":4},{"id":3,"p":0,"n":1},{"id":4,"p":0,"n":5},{"id":5,"p":4,"n":1},{"id":6,"p":2,"n":0},{"id":7,"p":6,"n":4},{"id":8,"p":1,"n":8},{"id":9,"p":3,"n":7},{"id":10,"p":9,"n":8},{"id":11,"p":8,"n":4},{"id":12,"p":6,"n":7},{"id":13,"p":10,"n":7},{"id":14,"p":10,"n":4},{"id":15,"p":9,"n":3},{"id":16,"p":10,"n":6}],"ops":[{"type":"stratify","key":"id","parentKey":"p"},{"field":"n","size":[200,100],"type":"tree"}],"expected":[{"id":0,"x":100,"y":0,"depth":0,"children":4},{"id":1,"p":0,"n":9,"x":11.764705882352942,"y":25,"depth":1,"children":1},{"id":2,"p":0,"n":4,"x":70.58823529411765,"y":25,"depth":1,"children":1},{"id":3,"p":0,"n":1,"x":141.1764705882353,"y":25,"depth":1,"children":1},{"id":4,"p":0,"n":5,"x":188.23529411764707,"y":25,"depth":1,"children":1},{"id":5,"p":4,"n":1,"x":188.23529411764707,"y":50,"depth":2,"children":0},{"id":6,"p":2,"n":0,"x":70.58823529411765,"y":50,"depth":2,"children":2},{"id":7,"p":6,"n":4,"x":58.82352941176471,"y":75,"depth":3,"children":0},{"id":8,"p":1,"n":8,"x":11.764705882352942,"y":50,"depth":2,"children":1},{"id":9,"p":3,"n":7,"x":141.1764705882353,"y":50,"depth":2,"children":2},{"id":10,"p":9,"n":8,"x":129.41176470588238,"y":75,"depth":3,"children":3},{"id":11,"p":8,"n":4,"x":11.764705882352942,"y":75,"depth":3,"children":0},{"id":12,"p":6,"n":7,"x":82.3529411764706,"y":75,"depth":3,"children":0},{"id":13,"p":10,"n":7,"x":105.88235294117648,"y":100,"depth":4,"children":0},{"id":14,"p":10,"n":4,"x":129.41176470588238,"y":100,"depth":4,"children":0},{"id":15,"p":9,"n":3,"x":152.94117647058823,"y":75,"depth":3,"children":0},{"id":16,"p":10,"n":6,"x":152.94117647058823,"y":100,"depth":4,"children":0}]}]"#,Default::default()).unwrap()else{panic!()};
        for case in cases {
            let Value::Array(rows) = field(&case, "rows") else {
                panic!()
            };
            let Value::Array(ops) = field(&case, "ops") else {
                panic!()
            };
            let mut c = RenderContext::default();
            let actual = transform(rows, &ops, &mut c, &mut Budget::new(1000000, 1000)).unwrap();
            let Value::Array(expected) = field(&case, "expected") else {
                panic!()
            };
            for (a, e) in actual.iter().zip(&expected) {
                for name in ["x", "y", "r", "x0", "y0", "x1", "y1"] {
                    if e.get(name).is_some() {
                        assert!(
                            (number(&field(a, name)) - number(&field(e, name))).abs() < 1e-7,
                            "{name}: {:?} != {:?}",
                            a,
                            e
                        );
                    }
                }
            }
        }
    }
}
#[cfg(test)]
mod radius_tests {
    use super::*;
    use crate::data::fixtures::transform;
    #[test]
    fn explicit_pack_radius_preserves_size_instead_of_fitting() {
        let parse =
            |s: &str| mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap();
        let Value::Array(rows) =
            parse(r#"[{"id":0},{"id":1,"p":0,"radius":5},{"id":2,"p":0,"radius":10}]"#)
        else {
            panic!()
        };
        let ops = [
            parse(r#"{"type":"stratify","key":"id","parentKey":"p"}"#),
            parse(r#"{"type":"pack","radius":"data.radius","size":[200,100],"padding":2}"#),
        ];
        let rows = transform(
            rows,
            &ops,
            &mut RenderContext::default(),
            &mut Budget::new(10000, 100),
        )
        .unwrap();
        assert_eq!(field(&rows[0], "r"), Value::Number(18.));
        assert_eq!(field(&rows[1], "x"), Value::Number(89.));
        assert_eq!(field(&rows[1], "r"), Value::Number(5.));
        assert_eq!(field(&rows[2], "x"), Value::Number(106.));
        assert_eq!(field(&rows[2], "r"), Value::Number(10.));
    }
}

#[cfg(test)]
mod runtime_hierarchy_tests {
    use super::*;
    #[test]
    fn filtered_hierarchy_keeps_canonical_nodes_and_link_aliases() {
        let mut budget = Budget::new(100000, 1000);
        let root = R::object([("id".into(), R::string("root"))]);
        let child = R::object([
            ("id".into(), R::string("child")),
            ("p".into(), R::string("root")),
        ]);
        let mut context = RenderContext {
            active_dataset: "tree".into(),
            ..Default::default()
        };
        let op = object([
            ("key".into(), string("id")),
            ("parentKey".into(), string("p")),
        ]);
        stratify(
            &[root.clone(), child.clone()],
            &op,
            &mut context,
            &mut budget,
        )
        .unwrap();
        let links = links(vec![root.clone(), child.clone()], &context, &mut budget).unwrap();
        assert_eq!(links[0].field("source"), root);
        assert_eq!(links[0].field("target"), child);
        assert!(
            super::links(vec![child.clone()], &context, &mut budget)
                .unwrap()
                .is_empty()
        );
        context.datasets.insert("tree".into(), vec![child.clone()]);
        let path = expression_call(
            "treeAncestors",
            &[R::string("tree"), R::string("child")],
            &context,
            &mut budget,
        )
        .unwrap()
        .unwrap();
        assert_eq!(&*path.as_array().unwrap(), [child.clone(), root.clone()]);
        layout(
            &mut [child.clone()],
            &object([(
                "size".into(),
                Value::Array(vec![Value::Number(100.), Value::Number(80.)]),
            )]),
            "tree",
            &context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(child.field("y"), R::Number(80.));
        assert_eq!(root.field("y"), R::Number(0.));
    }
}

#[cfg(test)]
mod nest_tests {
    use super::*;
    #[test]
    fn nest_lookup_uses_ingested_tuple_ids_and_excludes_uningested_groups() {
        for generate in [false, true] {
            let mut context = RenderContext {
                active_dataset: "tree".into(),
                ..Default::default()
            };
            let mut budget = Budget::new(100000, 10000);
            let input = vec![
                R::object([
                    ("k".into(), R::string("b")),
                    ("values".into(), R::array(vec![R::Bool(true)])),
                ]),
                R::object([("k".into(), R::string("a"))]),
                R::object([("k".into(), R::string("b"))]),
            ];
            let op = object([
                ("type".into(), string("nest")),
                ("keys".into(), Value::Array(vec![string("k")])),
                ("generate".into(), Value::Bool(generate)),
            ]);
            let output =
                crate::data::transform(input.clone(), &[op], &mut context, &mut budget).unwrap();
            assert_eq!(output.len(), if generate { 6 } else { 3 });
            assert!(
                output
                    .iter()
                    .all(|row| context.graph.borrow().tuple_id(row).is_some())
            );
            let id = context.graph.borrow().tuple_id(&input[0]).unwrap();
            let ancestors = expression_call(
                "treeAncestors",
                &[R::string("tree"), R::Number(id as f64)],
                &context,
                &mut budget,
            )
            .unwrap()
            .unwrap();
            let ancestors = ancestors.as_array().unwrap();
            assert_eq!(ancestors[0], input[0]);
            assert_eq!(ancestors.len(), 3);
            assert_eq!(
                ancestors
                    .iter()
                    .map(|row| context.graph.borrow().tuple_id(row).is_some())
                    .collect::<Vec<_>>(),
                vec![true, generate, generate]
            );
            assert_eq!(ancestors[1].field("key"), R::string("b"));
            assert_eq!(input[0].field("values[0]"), R::Bool(true));
            let target = context.graph.borrow().tuple_id(&input[1]).unwrap();
            let path = expression_call(
                "treePath",
                &[
                    R::string("tree"),
                    R::Number(id as f64),
                    R::Number(target as f64),
                ],
                &context,
                &mut budget,
            )
            .unwrap()
            .unwrap();
            let path = path.as_array().unwrap();
            assert_eq!(path.len(), 5);
            assert_eq!(path[0], input[0]);
            assert_eq!(path[4], input[1]);
            assert_eq!(path[2], ancestors[2]);
            assert!(
                context
                    .graph
                    .borrow()
                    .tuple_id(&ancestors[1].field("values"))
                    .is_none()
            );
            assert_eq!(
                expression_call(
                    "treeAncestors",
                    &[R::string("tree"), R::Undefined],
                    &context,
                    &mut budget
                )
                .unwrap(),
                Some(R::Undefined)
            );
        }
    }
    #[test]
    fn nest_layout_preserves_leaves_and_generated_group_references() {
        for generate in [false, true] {
            let mut budget = Budget::new(100000, 1000);
            let mut context = RenderContext {
                active_dataset: "tree".into(),
                ..Default::default()
            };
            let rows = [("b", "a"), ("a", "b"), ("b", "c")]
                .into_iter()
                .map(|(g, id)| {
                    R::object([("g".into(), R::string(g)), ("id".into(), R::string(id))])
                })
                .collect::<Vec<_>>();
            let input = rows.clone();
            let ops = [
                object([
                    ("type".into(), string("nest")),
                    ("keys".into(), Value::Array(vec![string("g")])),
                    ("generate".into(), Value::Bool(generate)),
                ]),
                object([
                    ("type".into(), string("tree")),
                    (
                        "size".into(),
                        Value::Array(vec![Value::Number(120.), Value::Number(100.)]),
                    ),
                ]),
            ];
            let output = crate::data::transform(rows, &ops, &mut context, &mut budget).unwrap();
            assert_eq!(&output[..3], input.as_slice());
            for (row, x) in output.iter().zip([24., 96., 48.]) {
                assert_eq!(row.field("x"), R::Number(x));
                assert_eq!(row.field("y"), R::Number(100.));
            }
            if generate {
                assert_eq!(output.len(), 6);
                assert_eq!(output[3].field("values[0]"), output[4]);
                assert_eq!(output[4].field("values[0]"), input[0]);
                assert_eq!(output[4].field("values[1]"), input[2]);
                assert_eq!(output[3].field("x"), R::Number(66.));
            } else {
                assert_eq!(output.len(), 3);
            }
        }
    }
}

pub(super) fn nest(
    rows: &mut Vec<R>,
    op: &Value,
    context: &mut RenderContext,
    budget: &mut Budget,
) -> Result<()> {
    let fields = names(get(op, "keys"));
    if fields.len() > 128 {
        return Err("Hierarchy nesting limit exceeded".into());
    }
    let mut hierarchy = Hierarchy {
        key: String::new(),
        parent_key: None,
        ids: vec![],
        nodes: vec![],
        parents: vec![],
        children: vec![],
        root: 0,
    };
    fn node(
        h: &mut Hierarchy,
        value: R,
        parent: Option<usize>,
        budget: &mut Budget,
    ) -> Result<usize> {
        budget.charge(1)?;
        budget.items(h.nodes.len() + 1)?;
        let index = h.nodes.len();
        h.ids.push(R::Undefined);
        h.nodes.push(value);
        h.parents.push(parent);
        h.children.push(vec![]);
        if let Some(parent) = parent {
            h.children[parent].push(index);
        }
        Ok(index)
    }
    fn group(
        h: &mut Hierarchy,
        rows: &[R],
        fields: &[String],
        parent: usize,
        budget: &mut Budget,
    ) -> Result<()> {
        if fields.is_empty() {
            for row in rows {
                node(h, row.clone(), Some(parent), budget)?;
            }
        } else {
            let mut positions = BTreeMap::new();
            let mut groups: Vec<(String, Vec<R>)> = vec![];
            for row in rows {
                budget.charge(1)?;
                let value = row.field(&fields[0]);
                value.coercion_work(budget)?;
                let key = value.text();
                let i = if let Some(i) = positions.get(&key) {
                    *i
                } else {
                    let i = groups.len();
                    positions.insert(key.clone(), i);
                    groups.push((key, vec![]));
                    i
                };
                groups[i].1.push(row.clone());
            }
            budget.charge(
                groups
                    .len()
                    .saturating_mul((groups.len() + 1).ilog2() as usize + 1),
            )?;
            groups.sort_by_key(|(key, _)| {
                key.parse::<u32>()
                    .ok()
                    .filter(|v| *v < u32::MAX && v.to_string() == *key)
                    .map_or((1, 0), |v| (0, v))
            });
            for (key, rows) in groups {
                let index = node(
                    h,
                    R::object([("key".into(), R::string(key))]),
                    Some(parent),
                    budget,
                )?;
                group(h, &rows, &fields[1..], index, budget)?;
            }
        }
        let children = h.children[parent]
            .iter()
            .map(|&i| h.nodes[i].clone())
            .collect();
        h.nodes[parent].set_field("values", R::array(children), budget)?;
        Ok(())
    }
    node(&mut hierarchy, R::object([]), None, budget)?;
    group(&mut hierarchy, rows, &fields, 0, budget)?;
    if truthy(get(op, "generate")) {
        let mut queue = vec![0];
        let mut next = 0;
        while next < queue.len() {
            budget.charge(1)?;
            let i = queue[next];
            next += 1;
            if !hierarchy.children[i].is_empty() {
                budget.items(rows.len() + 1)?;
                context
                    .graph
                    .borrow_mut()
                    .ingest(hierarchy.nodes[i].clone(), budget)?;
                rows.push(hierarchy.nodes[i].clone());
                queue.extend(&hierarchy.children[i]);
            }
        }
    }
    {
        let graph = context.graph.borrow();
        for (id, node) in hierarchy.ids.iter_mut().zip(&hierarchy.nodes) {
            *id = graph
                .tuple_id(node)
                .map_or(R::Undefined, |id| R::Number(id as f64));
        }
    }
    context
        .hierarchies
        .insert(context.active_dataset.clone(), hierarchy);
    Ok(())
}
