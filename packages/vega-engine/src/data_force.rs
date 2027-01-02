use super::*;
fn node_key(value: &R) -> String {
    match value {
        R::Undefined => "u".into(),
        R::Null => "n".into(),
        R::Bool(v) => format!("b{v}"),
        R::Number(v) => format!("d{}", if *v == 0. { 0. } else { *v }),
        R::String(v) => format!("s{v:?}"),
        R::Object(v) => format!("o{:p}", Rc::as_ptr(v)),
        R::Array(v) => format!("a{:p}", Rc::as_ptr(v)),
        R::Date(v) => format!("t{:p}", Rc::as_ptr(v)),
        R::Regex(v) => format!("r{:p}", Rc::as_ptr(v)),
        R::Color(v) => format!("c{:p}", Rc::as_ptr(v)),
        R::Accessor(v) => format!("f{:p}", Rc::as_ptr(v)),
        R::Set(v) => format!("s{:p}", Rc::as_ptr(v)),
    }
}
#[derive(Clone, Copy, Debug, PartialEq)]
struct Node {
    x: f64,
    y: f64,
    vx: f64,
    vy: f64,
    fx: Option<f64>,
    fy: Option<f64>,
}
struct Quad {
    children: [Option<usize>; 4],
    points: Vec<usize>,
    bounds: [f64; 4],
    x: f64,
    y: f64,
    strength: f64,
    radius: f64,
}
fn tree(
    points: &[(f64, f64)],
    strengths: &[f64],
    radii: &[f64],
    budget: &mut Budget,
) -> Result<Vec<Quad>> {
    let indices = points
        .iter()
        .enumerate()
        .filter(|(_, p)| p.0.is_finite() && p.1.is_finite())
        .map(|(i, _)| i)
        .collect::<Vec<_>>();
    if indices.is_empty() {
        return Ok(vec![]);
    }
    let x0 = indices
        .iter()
        .map(|&i| points[i].0)
        .fold(f64::INFINITY, f64::min)
        .floor();
    let y0 = indices
        .iter()
        .map(|&i| points[i].1)
        .fold(f64::INFINITY, f64::min)
        .floor();
    let xmax = indices
        .iter()
        .map(|&i| points[i].0)
        .fold(f64::NEG_INFINITY, f64::max);
    let ymax = indices
        .iter()
        .map(|&i| points[i].1)
        .fold(f64::NEG_INFINITY, f64::max);
    let mut size = 1.;
    while xmax >= x0 + size || ymax >= y0 + size {
        budget.charge(1)?;
        size *= 2.;
        if !size.is_finite() {
            return Err("Force coordinates exceed quadtree range".into());
        }
    }
    fn build(
        indices: Vec<usize>,
        bounds: [f64; 4],
        points: &[(f64, f64)],
        weights: (&[f64], &[f64]),
        nodes: &mut Vec<Quad>,
        budget: &mut Budget,
        depth: usize,
    ) -> Result<usize> {
        let (strengths, radii) = weights;
        budget.charge(indices.len() + 1)?;
        budget.items(nodes.len() + 1)?;
        if depth > 1024 {
            return Err("Force quadtree depth limit exceeded".into());
        }
        let index = nodes.len();
        let p = points[indices[0]];
        nodes.push(Quad {
            children: [None; 4],
            points: vec![],
            bounds,
            x: 0.,
            y: 0.,
            strength: 0.,
            radius: 0.,
        });
        if indices.iter().all(|&i| points[i] == p) {
            let q = &mut nodes[index];
            q.x = p.0;
            q.y = p.1;
            q.points = indices.into_iter().rev().collect();
            q.strength = q
                .points
                .iter()
                .map(|&i| strengths.get(i).copied().unwrap_or(0.))
                .sum();
            q.radius = radii.get(q.points[0]).copied().unwrap_or(0.);
        } else {
            let [x0, y0, x1, y1] = bounds;
            let xm = (x0 + x1) / 2.;
            let ym = (y0 + y1) / 2.;
            let mut groups: [Vec<usize>; 4] = std::array::from_fn(|_| vec![]);
            for i in indices {
                let (x, y) = points[i];
                groups[usize::from(x >= xm) + 2 * usize::from(y >= ym)].push(i)
            }
            let mut weight = 0.;
            for (i, group) in groups.into_iter().enumerate() {
                if group.is_empty() {
                    continue;
                }
                let bounds = [
                    if i & 1 == 0 { x0 } else { xm },
                    if i & 2 == 0 { y0 } else { ym },
                    if i & 1 == 0 { xm } else { x1 },
                    if i & 2 == 0 { ym } else { y1 },
                ];
                let child = build(
                    group,
                    bounds,
                    points,
                    (strengths, radii),
                    nodes,
                    budget,
                    depth + 1,
                )?;
                let q = &nodes[child];
                let s = q.strength;
                let w = s.abs();
                let (x, y, r) = (q.x, q.y, q.radius);
                let q = &mut nodes[index];
                q.children[i] = Some(child);
                q.radius = q.radius.max(r);
                if w > 0. {
                    q.strength += s;
                    q.x += w * x;
                    q.y += w * y;
                    weight += w;
                }
            }
            nodes[index].x /= weight;
            nodes[index].y /= weight;
        }
        Ok(index)
    }
    let mut result = vec![];
    build(
        indices,
        [x0, y0, x0 + size, y0 + size],
        points,
        (strengths, radii),
        &mut result,
        budget,
        0,
    )?;
    Ok(result)
}
fn jiggle(random: &mut u32) -> f64 {
    *random = random.wrapping_mul(1664525).wrapping_add(1013904223);
    (f64::from(*random) / 4294967296. - 0.5) * 1e-6
}
fn param(op: &Value, key: &str, default: f64) -> f64 {
    op.get(key).map(number).unwrap_or(default)
}
fn accessor(
    op: &Value,
    key: &str,
    row: &R,
    default: f64,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<f64> {
    Ok(match op.get(key) {
        Some(v) if v.get("expr").is_some() => context
            .evaluate(&text(get(v, "expr")), row, budget)?
            .number(),
        Some(Value::String(v)) => row.field(&String::from_utf16_lossy(v)).number(),
        Some(v) => number(v),
        None => default,
    })
}
#[derive(Clone, Debug, PartialEq)]
struct Link {
    source: usize,
    target: usize,
    distance: f64,
    strength: f64,
    bias: f64,
}
#[derive(Clone, Debug, PartialEq)]
enum Force {
    Center(f64, f64),
    Axis(bool, Vec<f64>, f64),
    Collide(Vec<f64>, f64, usize),
    Many(Vec<f64>, f64, f64, f64),
    Links(String, Vec<R>, Vec<Link>, usize),
}
fn iterations(value: f64) -> Result<usize> {
    if !value.is_finite() || value < 0. || value > usize::MAX as f64 {
        Err("Invalid force iteration count".into())
    } else {
        Ok(value.ceil() as usize)
    }
}
fn initialize_nodes(rows: &[R], budget: &mut Budget) -> Result<Vec<Node>> {
    budget.items(rows.len())?;
    budget.charge(rows.len())?;
    let mut nodes = Vec::with_capacity(rows.len());
    for (i, row) in rows.iter().enumerate() {
        let missing = |key| row.get(key).map(|v| v.number()).unwrap_or(f64::NAN);
        let fixed = |key| {
            row.get(key)
                .filter(|v| !matches!(v, R::Null | R::Undefined))
                .map(|v| v.number())
        };
        let (fx, fy) = (fixed("fx"), fixed("fy"));
        let (mut x, mut y) = (fx.unwrap_or(missing("x")), fy.unwrap_or(missing("y")));
        if x.is_nan() || y.is_nan() {
            let radius = 10. * (0.5 + i as f64).sqrt();
            let angle = i as f64 * std::f64::consts::PI * (3. - 5f64.sqrt());
            x = radius * angle.cos();
            y = radius * angle.sin();
        }
        let (mut vx, mut vy) = (missing("vx"), missing("vy"));
        if vx.is_nan() || vy.is_nan() {
            vx = 0.;
            vy = 0.;
        }
        if ![x, y, vx, vy].iter().all(|v| v.is_finite()) {
            return Err("Force node coordinates must be finite".into());
        }
        nodes.push(Node {
            x,
            y,
            vx,
            vy,
            fx,
            fy,
        });
    }
    Ok(nodes)
}
fn initialize_forces(
    rows: &[R],
    op: &Value,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<Vec<Force>> {
    let configs = match op.get("forces") {
        Some(Value::Array(v)) => v.as_slice(),
        None => &[],
        _ => return Err("Force definitions must be an array".into()),
    };
    let mut forces = vec![];
    for config in configs {
        let force = match text(get(config, "force")).as_str() {
            "center" => Force::Center(param(config, "x", 0.), param(config, "y", 0.)),
            "x" | "y" => {
                let y = text(get(config, "force")) == "y";
                let key = if y { "y" } else { "x" };
                Force::Axis(
                    y,
                    rows.iter()
                        .map(|row| accessor(config, key, row, 0., context, budget))
                        .collect::<Result<_>>()?,
                    param(config, "strength", 0.1),
                )
            }
            "collide" => Force::Collide(
                rows.iter()
                    .map(|row| accessor(config, "radius", row, 1., context, budget))
                    .collect::<Result<_>>()?,
                param(config, "strength", 1.),
                iterations(param(config, "iterations", 1.))?,
            ),
            "nbody" => Force::Many(
                rows.iter()
                    .map(|row| accessor(config, "strength", row, -30., context, budget))
                    .collect::<Result<_>>()?,
                param(config, "theta", 0.9).powi(2),
                param(config, "distanceMin", 1.).powi(2),
                param(config, "distanceMax", f64::INFINITY).powi(2),
            ),
            "link" => {
                let name = text(get(config, "links"));
                let mut data = context
                    .datasets
                    .get(&name)
                    .cloned()
                    .ok_or("Unknown force link dataset")?;
                budget.items(data.len())?;
                budget.charge(data.len().saturating_add(rows.len()))?;
                let id = config.get("id").map(text);
                let mut index = BTreeMap::new();
                for (i, row) in rows.iter().enumerate() {
                    let identifier = id
                        .as_ref()
                        .map(|id| row.field(id))
                        .unwrap_or(R::Number(i as f64));
                    index.insert(node_key(&identifier), i);
                }
                let endpoint = |v: &R| -> Result<usize> {
                    if matches!(v, R::Object(_)) {
                        let identifier = id
                            .as_ref()
                            .map(|id| v.field(id))
                            .unwrap_or_else(|| v.field("index"));
                        index.get(&node_key(&identifier)).copied()
                    } else {
                        index.get(&node_key(v)).copied()
                    }
                    .ok_or_else(|| "Force link node not found".into())
                };
                let mut pairs = vec![];
                let mut counts = vec![0usize; rows.len()];
                for (i, row) in data.iter_mut().enumerate() {
                    let (a, b) = (
                        endpoint(&row.field("source"))?,
                        endpoint(&row.field("target"))?,
                    );
                    counts[a] += 1;
                    counts[b] += 1;
                    pairs.push((a, b));
                    row.set_field("index", R::Number(i as f64), budget)?;
                    row.set_field("source", rows[a].clone(), budget)?;
                    row.set_field("target", rows[b].clone(), budget)?;
                }
                let mut links = vec![];
                for ((a, b), row) in pairs.into_iter().zip(&data) {
                    links.push(Link {
                        source: a,
                        target: b,
                        distance: accessor(config, "distance", row, 30., context, budget)?,
                        strength: accessor(
                            config,
                            "strength",
                            row,
                            1. / counts[a].min(counts[b]) as f64,
                            context,
                            budget,
                        )?,
                        bias: counts[a] as f64 / (counts[a] + counts[b]) as f64,
                    });
                }
                Force::Links(
                    name,
                    data,
                    links,
                    iterations(param(config, "iterations", 1.))?,
                )
            }
            name => return Err(format!("Unrecognized force: {name}")),
        };
        forces.push(force);
    }
    Ok(forces)
}

#[derive(Clone, Debug)]
pub(crate) struct ForceState {
    pub(crate) scope: String,
    pub(crate) dataset: String,
    pub(crate) signal: Option<String>,
    rows: Vec<R>,
    nodes: Vec<Node>,
    forces: Vec<Force>,
    op: Value,
    pub(in crate::data) tail: Vec<Value>,
    pub(crate) index: usize,
    output: R,
    alpha: f64,
    min: f64,
    target: f64,
    decay: f64,
    velocity: f64,
    random: u32,
    running: bool,
}
impl ForceState {
    pub(crate) fn active(&self) -> bool {
        self.running
    }
    pub(crate) fn affected_datasets(&self) -> impl Iterator<Item = &str> {
        std::iter::once(self.dataset.as_str()).chain(self.forces.iter().filter_map(|f| match f {
            Force::Links(name, _, _, _) => Some(name.as_str()),
            _ => None,
        }))
    }
    pub(crate) fn tick(&mut self, budget: &mut Budget) -> Result<bool> {
        if !self.running {
            return Ok(false);
        }
        self.step(1, budget)?;
        self.running = self.alpha >= self.min;
        Ok(true)
    }
    fn step(&mut self, ticks: usize, budget: &mut Budget) -> Result<()> {
        let mut nodes = initialize_nodes(&self.rows, budget)?;
        let (mut alpha, mut random) = (self.alpha, self.random);
        let (target, decay, velocity) = (self.target, self.decay, self.velocity);
        let forces = &self.forces;
        for _ in 0..ticks {
            budget.charge(nodes.len().saturating_add(1))?;
            alpha += (target - alpha) * decay;
            for force in forces {
                budget.charge(nodes.len().saturating_add(1))?;
                match force {
                    Force::Center(x, y) => {
                        let (sx, sy) = nodes.iter().fold((0., 0.), |(x, y), n| (x + n.x, y + n.y));
                        let (dx, dy) = (sx / nodes.len() as f64 - x, sy / nodes.len() as f64 - y);
                        for node in &mut nodes {
                            node.x -= dx;
                            node.y -= dy;
                        }
                    }
                    Force::Axis(y, targets, strength) => {
                        for (node, target) in nodes.iter_mut().zip(targets) {
                            if target.is_nan() {
                                continue;
                            }
                            if *y {
                                node.vy += (target - node.y) * strength * alpha
                            } else {
                                node.vx += (target - node.x) * strength * alpha
                            }
                        }
                    }
                    Force::Links(_, _, links, count) => {
                        for _ in 0..*count {
                            budget.charge(links.len().saturating_add(1))?;
                            for link in links {
                                let a = nodes[link.source];
                                let b = nodes[link.target];
                                let mut x = b.x + b.vx - a.x - a.vx;
                                let mut y = b.y + b.vy - a.y - a.vy;
                                if x == 0. {
                                    x = jiggle(&mut random)
                                }
                                if y == 0. {
                                    y = jiggle(&mut random)
                                }
                                let length = (x * x + y * y).sqrt();
                                let factor =
                                    (length - link.distance) / length * alpha * link.strength;
                                x *= factor;
                                y *= factor;
                                nodes[link.target].vx -= x * link.bias;
                                nodes[link.target].vy -= y * link.bias;
                                nodes[link.source].vx += x * (1. - link.bias);
                                nodes[link.source].vy += y * (1. - link.bias);
                            }
                        }
                    }
                    Force::Collide(radii, strength, count) => {
                        for _ in 0..*count {
                            budget.charge(nodes.len().saturating_add(1))?;
                            let points = nodes
                                .iter()
                                .map(|n| (n.x + n.vx, n.y + n.vy))
                                .collect::<Vec<_>>();
                            let quads = tree(&points, &[], radii, budget)?;
                            if quads.is_empty() {
                                continue;
                            }
                            for i in 0..nodes.len() {
                                let (xi, yi) = (nodes[i].x + nodes[i].vx, nodes[i].y + nodes[i].vy);
                                let ri = radii[i];
                                let mut stack = vec![0];
                                while let Some(q) = stack.pop() {
                                    budget.charge(1)?;
                                    let q = &quads[q];
                                    let r = ri + q.radius;
                                    if let Some(&j) = q.points.first() {
                                        if j <= i {
                                            continue;
                                        }
                                        let mut x = xi - nodes[j].x - nodes[j].vx;
                                        let mut y = yi - nodes[j].y - nodes[j].vy;
                                        let mut length = x * x + y * y;
                                        if length < r * r {
                                            if x == 0. {
                                                x = jiggle(&mut random);
                                                length += x * x;
                                            }
                                            if y == 0. {
                                                y = jiggle(&mut random);
                                                length += y * y;
                                            }
                                            length = length.sqrt();
                                            let factor = (r - length) / length * strength;
                                            x *= factor;
                                            y *= factor;
                                            let weight = q.radius * q.radius
                                                / (ri * ri + q.radius * q.radius);
                                            nodes[i].vx += x * weight;
                                            nodes[i].vy += y * weight;
                                            nodes[j].vx -= x * (1. - weight);
                                            nodes[j].vy -= y * (1. - weight);
                                        }
                                    } else {
                                        let [x0, y0, x1, y1] = q.bounds;
                                        if x0 > xi + r || x1 < xi - r || y0 > yi + r || y1 < yi - r
                                        {
                                            continue;
                                        }
                                        stack.extend(q.children.iter().rev().flatten().copied());
                                    }
                                }
                            }
                        }
                    }
                    Force::Many(strengths, theta, min, max) => {
                        let points = nodes.iter().map(|n| (n.x, n.y)).collect::<Vec<_>>();
                        let quads = tree(&points, strengths, &[], budget)?;
                        if quads.is_empty() {
                            continue;
                        }
                        for (i, node) in nodes.iter_mut().enumerate() {
                            let mut stack = vec![0];
                            while let Some(q) = stack.pop() {
                                budget.charge(1)?;
                                let q = &quads[q];
                                if q.strength == 0. {
                                    continue;
                                }
                                let mut x = q.x - node.x;
                                let mut y = q.y - node.y;
                                let width = q.bounds[2] - q.bounds[0];
                                let mut length = x * x + y * y;
                                if width * width / theta < length {
                                    if length < *max {
                                        if x == 0. {
                                            x = jiggle(&mut random);
                                            length += x * x;
                                        }
                                        if y == 0. {
                                            y = jiggle(&mut random);
                                            length += y * y;
                                        }
                                        if length < *min {
                                            length = (min * length).sqrt()
                                        }
                                        node.vx += x * q.strength * alpha / length;
                                        node.vy += y * q.strength * alpha / length;
                                    }
                                    continue;
                                }
                                if q.points.is_empty() {
                                    stack.extend(q.children.iter().rev().flatten().copied());
                                    continue;
                                }
                                if length >= *max {
                                    continue;
                                }
                                if q.points.len() > 1 || q.points[0] != i {
                                    if x == 0. {
                                        x = jiggle(&mut random);
                                        length += x * x;
                                    }
                                    if y == 0. {
                                        y = jiggle(&mut random);
                                        length += y * y;
                                    }
                                    if length < *min {
                                        length = (min * length).sqrt()
                                    }
                                }
                                for &j in &q.points {
                                    if j != i {
                                        let factor = strengths[j] * alpha / length;
                                        node.vx += x * factor;
                                        node.vy += y * factor;
                                    }
                                }
                            }
                        }
                    }
                }
            }
            for node in &mut nodes {
                if let Some(x) = node.fx {
                    node.x = x;
                    node.vx = 0.
                } else {
                    node.vx *= velocity;
                    node.x += node.vx
                }
                if let Some(y) = node.fy {
                    node.y = y;
                    node.vy = 0.
                } else {
                    node.vy *= velocity;
                    node.y += node.vy
                }
            }
        }
        // Reserve every publication write before changing shared tuples. A failed
        // tick must leave both the simulation and its visible coordinates intact.
        for row in self.rows.iter().chain(std::iter::once(&self.output)) {
            let R::Object(fields) = row else {
                return Err("Force node must be an object".into());
            };
            let fields = fields.borrow();
            let keys: &[&str] = if row == &self.output {
                &["alpha"]
            } else {
                &["x", "y", "vx", "vy"]
            };
            let missing = keys
                .iter()
                .filter(|key| {
                    !fields
                        .iter()
                        .any(|(name, _)| name.iter().copied().eq(key.encode_utf16()))
                })
                .count();
            budget.items(fields.len() + missing)?;
            budget.charge(keys.len().saturating_mul(fields.len() + missing + 2) + 5)?;
        }
        for (row, values) in self
            .rows
            .iter()
            .zip(nodes.iter().map(|node| {
                [
                    ("x", node.x),
                    ("y", node.y),
                    ("vx", node.vx),
                    ("vy", node.vy),
                ]
            }))
            .chain(std::iter::once((&self.output, [("alpha", alpha); 4])))
        {
            let R::Object(fields) = row else {
                unreachable!()
            };
            let mut fields = fields.borrow_mut();
            for (key, value) in values
                .into_iter()
                .take(if row == &self.output { 1 } else { 4 })
            {
                if let Some((_, old)) = fields
                    .iter_mut()
                    .find(|(name, _)| name.iter().copied().eq(key.encode_utf16()))
                {
                    *old = R::Number(value);
                } else {
                    fields.push((key.encode_utf16().collect(), R::Number(value)));
                }
            }
        }
        self.nodes = nodes;
        self.alpha = alpha;
        self.random = random;
        Ok(())
    }
}

pub(in crate::data) fn transform(
    rows: &mut [R],
    op: &Value,
    index: usize,
    context: &mut RenderContext,
    budget: &mut Budget,
) -> Result<()> {
    let key = format!("{}:force:{}:{index}", context.scope, context.active_dataset);
    let nodes = initialize_nodes(rows, budget)?;
    for (i, (row, node)) in rows.iter_mut().zip(&nodes).enumerate() {
        for (key, value) in [
            ("index", i as f64),
            ("x", node.x),
            ("y", node.y),
            ("vy", node.vy),
            ("vx", node.vx),
        ] {
            row.set_field(key, R::Number(value), budget)?;
        }
    }

    let forces = initialize_forces(rows, op, context, budget)?;
    let is_static = truthy(get(op, "static"));
    let count = param(op, "iterations", 300.);
    let count = iterations(if count == 0. { 300. } else { count })?;
    let previous = context.force_states.borrow().get(&key).cloned();
    let initial = previous.is_none();
    let mut state = previous.unwrap_or_else(|| ForceState {
        scope: context.scope.clone(),
        dataset: context.active_dataset.clone(),
        signal: op.get("signal").map(text),
        rows: vec![],
        nodes: vec![],
        forces: vec![],
        op: Value::Null,
        tail: vec![],
        index,
        output: R::object([("alpha".into(), R::Number(1.))]),
        alpha: 1.,
        min: 0.001,
        target: 0.,
        decay: 1. - 0.001f64.powf(1. / 300.),
        velocity: 0.6,
        random: 1,
        running: false,
    });
    budget.charge(
        rows.len()
            .saturating_add(state.rows.len())
            .saturating_add(1),
    )?;
    let membership = state.rows != rows;
    let modified = state.nodes != nodes || state.forces != forces;
    let links_changed = state.forces.iter().zip(&forces).any(|(old, new)| {
        matches!((old, new), (Force::Links(_, old_rows, old_links, _), Force::Links(_, new_rows, new_links, _))
            if old_rows != new_rows || old_links != new_links)
    });
    let params = [
        "alpha",
        "alphaMin",
        "alphaTarget",
        "velocityDecay",
        "forces",
        "static",
        "iterations",
    ]
    .iter()
    .any(|key| state.op.get(key) != op.get(key))
        || links_changed;
    if !initial {
        for (key, value) in [
            ("alpha", &mut state.alpha),
            ("alphaMin", &mut state.min),
            ("alphaTarget", &mut state.target),
        ] {
            if state.op.get(key) != op.get(key) {
                *value = param(
                    op,
                    key,
                    if key == "alpha" {
                        1.
                    } else if key == "alphaMin" {
                        0.001
                    } else {
                        0.
                    },
                );
            }
        }
        if state.op.get("velocityDecay") != op.get("velocityDecay") {
            state.velocity = 1. - param(op, "velocityDecay", 0.4);
        }
    }
    state.rows = rows.to_vec();
    state.nodes = nodes;
    state.forces = forces;
    if initial && !is_static {
        state.step(1, budget)?;
    }
    if initial || membership || params || (modified && truthy(get(op, "restart"))) {
        let requested = param(op, "alpha", 1.);
        state.alpha = state
            .alpha
            .max(if requested == 0. { 1. } else { requested });
        state.decay = 1. - state.min.powf(1. / count as f64);
        if is_static {
            state.step(count, budget)?;
            state.running = false;
        } else {
            state.running = true;
        }
    }
    state.op = op.clone();
    state
        .output
        .set_field("alpha", R::Number(state.alpha), budget)?;
    if let Some(signal) = &state.signal {
        context.signals.insert(signal.clone(), state.output.clone());
    }
    budget.items(context.force_states.borrow().len() + usize::from(initial))?;
    context.force_states.borrow_mut().insert(key, state);
    Ok(())
}
pub(crate) fn resume(
    key: &str,
    context: &mut RenderContext,
    budget: &mut Budget,
    pulse: &mut crate::data::Pulse,
) -> Result<Vec<R>> {
    let (mut rows, tail, index, dataset, fields) = {
        let states = context.force_states.borrow();
        let state = states.get(key).ok_or("Unknown force operator")?;
        if context.scope != state.scope {
            return Err("Force continuation requires its original scope".into());
        }
        budget.items(state.rows.len())?;
        budget.charge(state.rows.len().saturating_add(state.tail.len()))?;
        (
            state.rows.clone(),
            state.tail.clone(),
            state.index,
            state.dataset.clone(),
            as_names(&state.op, &["x", "y", "vx", "vy"]),
        )
    };
    let previous = std::mem::replace(&mut context.active_dataset, dataset);
    pulse.fields.extend(fields);
    budget.charge(rows.len())?;
    {
        let graph = context.graph.borrow();
        pulse
            .modified
            .extend(rows.iter().filter_map(|row| graph.tuple_id(row)));
    }
    let result = (|| {
        for (offset, source) in tail.iter().enumerate() {
            rows = crate::data::apply(rows, source, index + offset + 1, context, budget, pulse)?;
        }
        Ok(rows)
    })();
    context.active_dataset = previous;
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resumed_tail_recomputes_formula_filter_and_aggregate_without_reinitializing_force() {
        let ops = mcp_protocol_rust::json::parse(br#"[{"type":"formula","expr":"datum.x + 1","as":"before"},{"type":"force","forces":[{"force":"x","x":"tx"}]},{"type":"formula","expr":"datum.x * 2","as":"twice"},{"type":"filter","expr":"datum.x > 10"},{"type":"aggregate","fields":["twice"],"ops":["sum"],"as":["sum"]}]"#, Default::default()).unwrap();
        let Value::Array(ops) = ops else { panic!() };
        let row = R::object([
            ("x".into(), R::Number(0.)),
            ("y".into(), R::Number(0.)),
            ("tx".into(), R::Number(100.)),
        ]);
        let mut context = RenderContext {
            active_dataset: "nodes".into(),
            ..Default::default()
        };
        let mut budget = Budget::new(100000, 1000);
        let initial =
            crate::data::transform(vec![row.clone()], &ops, &mut context, &mut budget).unwrap();
        assert!(initial.is_empty());
        context
            .force_states
            .borrow_mut()
            .get_mut("$:force:nodes:1")
            .unwrap()
            .tick(&mut budget)
            .unwrap();
        let x = row.field("x").number();
        assert!(x > 10.);
        let mut pulse = crate::data::Pulse::default();
        let result = resume("$:force:nodes:1", &mut context, &mut budget, &mut pulse).unwrap();
        assert_eq!(pulse.fields, ["sum".to_owned()].into_iter().collect());
        assert_eq!(result[0].field("sum").number(), 2. * x);
        assert_eq!(row.field("before").number(), 1.);
        assert_eq!(row.field("x").number(), x);
    }
    #[test]
    fn unchanged_dynamic_transform_does_not_advance_simulation() {
        let op = mcp_protocol_rust::json::parse(
            br#"{"type":"force","forces":[{"force":"x","x":100}]}"#,
            Default::default(),
        )
        .unwrap();
        let mut context = RenderContext::default();
        let mut rows = vec![R::object([
            ("x".into(), R::Number(0.)),
            ("y".into(), R::Number(0.)),
        ])];
        let mut budget = Budget::new(100000, 1000);
        transform(&mut rows, &op, 0, &mut context, &mut budget).unwrap();
        let initial = rows[0].field("x").number();
        transform(&mut rows, &op, 0, &mut context, &mut budget).unwrap();
        assert_eq!(rows[0].field("x").number(), initial);
    }
    #[test]
    fn retained_ticks_match_recorded_upstream_and_preserve_rows_and_signal() {
        let cases = mcp_protocol_rust::json::parse(
            include_bytes!("../test/force-dynamic-reference.json"),
            Default::default(),
        )
        .unwrap();
        let Value::Array(cases) = cases else { panic!() };
        for case in cases {
            let mut budget = Budget::new(1000000, 10000);
            let rows = R::from_value(get(&case, "rows"), &mut budget, 0).unwrap();
            let mut rows = rows.as_array().unwrap().to_vec();
            let original = rows[0].clone();
            let mut context = RenderContext {
                active_dataset: "nodes".into(),
                ..Default::default()
            };
            transform(&mut rows, get(&case, "op"), 0, &mut context, &mut budget).unwrap();
            let signal = context.signals["sim"].clone();
            let Value::Array(expected) = get(&case, "expected") else {
                panic!()
            };
            for (i, expected) in expected.iter().enumerate() {
                let mut states = context.force_states.borrow_mut();
                let state = states.values_mut().next().unwrap();
                if i > 0 {
                    if truthy(get(&case, "reset")) {
                        for row in &mut rows {
                            for key in ["x", "y", "vx", "vy"] {
                                row.set_field(key, R::Number(0.), &mut budget).unwrap();
                            }
                        }
                    }
                    assert!(state.tick(&mut budget).unwrap());
                }
                assert_eq!(state.scope, "$");
                assert_eq!(state.affected_datasets().collect::<Vec<_>>(), ["nodes"]);
                near(&Value::Number(state.alpha), get(expected, "alpha"), "alpha");
                near(
                    &Value::Number(signal.field("alpha").number()),
                    get(expected, "alpha"),
                    "signal",
                );
                let actual =
                    Value::Array(
                        rows.iter()
                            .map(|row| {
                                object(["x", "y", "vx", "vy"].into_iter().map(|key| {
                                    (key.into(), Value::Number(row.field(key).number()))
                                }))
                            })
                            .collect(),
                    );
                near(&actual, get(expected, "rows"), "tick");
                assert_eq!(original, rows[0]);
                assert_eq!(signal, context.signals["sim"]);
            }
        }
    }

    #[test]
    fn force_states_are_independent_and_stop_after_cooling() {
        let op = mcp_protocol_rust::json::parse(
            br#"{"type":"force","iterations":4,"forces":[{"force":"x","x":100}]}"#,
            Default::default(),
        )
        .unwrap();
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 1000);
        for index in 0..2 {
            transform(&mut [R::object([])], &op, index, &mut context, &mut budget).unwrap();
        }
        assert_eq!(context.force_states.borrow().len(), 2);
        let mut states = context.force_states.borrow_mut();
        let state = states.get_mut("$:force::0").unwrap();
        let mut count = 0;
        while state.tick(&mut budget).unwrap() {
            count += 1;
            assert!(count <= 5);
        }
        assert!(!state.active());
        assert!(state.alpha < 0.001);
        assert_eq!(states["$:force::1"].alpha, 1.);
        assert!(states["$:force::1"].active());
    }
    #[test]
    fn parameter_and_membership_changes_reheat_without_an_extra_tick() {
        let parse =
            |s: &str| mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap();
        let initial = parse(
            r#"{"type":"force","velocityDecay":0.4,"alphaTarget":0,"forces":[{"force":"x","x":"tx","strength":0.1}]}"#,
        );
        let changed = parse(
            r#"{"type":"force","velocityDecay":0.2,"alphaTarget":0.1,"forces":[{"force":"x","x":"tx","strength":0.2}]}"#,
        );
        let row = || {
            R::object([
                ("x".into(), R::Number(0.)),
                ("y".into(), R::Number(0.)),
                ("tx".into(), R::Number(100.)),
            ])
        };
        let mut rows = vec![row()];
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 1000);
        transform(&mut rows, &initial, 0, &mut context, &mut budget).unwrap();
        context
            .force_states
            .borrow_mut()
            .get_mut("$:force::0")
            .unwrap()
            .tick(&mut budget)
            .unwrap();
        let x = rows[0].field("x").number();
        transform(&mut rows, &changed, 0, &mut context, &mut budget).unwrap();
        assert_eq!(rows[0].field("x").number(), x);
        assert_eq!(context.force_states.borrow()["$:force::0"].alpha, 1.);
        context
            .force_states
            .borrow_mut()
            .get_mut("$:force::0")
            .unwrap()
            .tick(&mut budget)
            .unwrap();
        near(
            &Value::Number(rows[0].field("x").number()),
            &Value::Number(35.46813019453273),
            "parameter update",
        );
        rows.push(row());
        transform(&mut rows, &changed, 0, &mut context, &mut budget).unwrap();
        assert_eq!(rows[1].field("x").number(), 0.);
        context
            .force_states
            .borrow_mut()
            .get_mut("$:force::0")
            .unwrap()
            .tick(&mut budget)
            .unwrap();
        near(
            &Value::Number(rows[0].field("x").number()),
            &Value::Number(62.03532571038795),
            "retained velocity",
        );
        near(
            &Value::Number(rows[1].field("x").number()),
            &Value::Number(15.672215981763674),
            "inserted node",
        );
    }
    #[test]
    fn failed_tick_does_not_publish_partial_coordinates() {
        let op = mcp_protocol_rust::json::parse(
            br#"{"type":"force","forces":[{"force":"x","x":100}]}"#,
            Default::default(),
        )
        .unwrap();
        let mut context = RenderContext::default();
        let mut rows = vec![R::object([]), R::object([])];
        transform(
            &mut rows,
            &op,
            0,
            &mut context,
            &mut Budget::new(100000, 1000),
        )
        .unwrap();
        let state = context
            .force_states
            .borrow()
            .values()
            .next()
            .unwrap()
            .clone();
        let expected = rows
            .iter()
            .map(|r| {
                [
                    r.field("x").number(),
                    r.field("y").number(),
                    r.field("vx").number(),
                    r.field("vy").number(),
                ]
            })
            .collect::<Vec<_>>();
        for limit in 0..180 {
            let mut state = state.clone();
            if state.tick(&mut Budget::new(limit, 1000)).is_err() {
                for (row, expected) in rows.iter().zip(&expected) {
                    assert_eq!(
                        [
                            row.field("x").number(),
                            row.field("y").number(),
                            row.field("vx").number(),
                            row.field("vy").number()
                        ],
                        *expected,
                        "budget {limit}"
                    );
                }
            } else {
                break;
            }
        }
    }
    #[test]
    fn pruning_removed_group_releases_its_simulation() {
        let op =
            mcp_protocol_rust::json::parse(br#"{"type":"force"}"#, Default::default()).unwrap();
        let mut context = RenderContext::default();
        let mut budget = Budget::new(10000, 1000);
        transform(&mut [R::object([])], &op, 0, &mut context, &mut budget).unwrap();
        context.scope = "$/removed".into();
        transform(&mut [R::object([])], &op, 0, &mut context, &mut budget).unwrap();
        context.scope = "$".into();
        context.prune_scopes(&mut budget).unwrap();
        assert_eq!(
            context
                .force_states
                .borrow()
                .keys()
                .cloned()
                .collect::<Vec<_>>(),
            ["$:force::0"]
        );
    }
    #[test]
    fn force_continuation_obeys_the_current_item_limit() {
        let op =
            mcp_protocol_rust::json::parse(br#"{"type":"force"}"#, Default::default()).unwrap();
        let mut context = RenderContext::default();
        transform(
            &mut [R::object([])],
            &op,
            0,
            &mut context,
            &mut Budget::new(10000, 100),
        )
        .unwrap();
        assert!(
            resume(
                "$:force::0",
                &mut context,
                &mut Budget::new(10000, 0),
                &mut crate::data::Pulse::default()
            )
            .is_err()
        );
    }
    #[test]
    fn restart_flag_alone_does_not_reheat_an_unchanged_simulation() {
        let parse =
            |s: &str| mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap();
        let mut context = RenderContext::default();
        let mut rows = [R::object([])];
        let mut budget = Budget::new(100000, 1000);
        transform(
            &mut rows,
            &parse(r#"{"type":"force","iterations":4,"restart":false}"#),
            0,
            &mut context,
            &mut budget,
        )
        .unwrap();
        while context
            .force_states
            .borrow_mut()
            .get_mut("$:force::0")
            .unwrap()
            .tick(&mut budget)
            .unwrap()
        {}
        let alpha = context.force_states.borrow()["$:force::0"].alpha;
        transform(
            &mut rows,
            &parse(r#"{"type":"force","iterations":4,"restart":true}"#),
            0,
            &mut context,
            &mut budget,
        )
        .unwrap();
        let states = context.force_states.borrow();
        assert_eq!(states["$:force::0"].alpha, alpha);
        assert!(!states["$:force::0"].active());
    }
    #[test]
    fn adding_links_and_changing_endpoints_reheats_without_restart() {
        let op = mcp_protocol_rust::json::parse(br#"{"type":"force","iterations":4,"forces":[{"force":"link","links":"links","id":"id"}]}"#, Default::default()).unwrap();
        let mut context = RenderContext::default();
        context.datasets.insert("links".into(), vec![]);
        let mut rows = (0..3)
            .map(|i| R::object([("id".into(), R::Number(i as f64))]))
            .collect::<Vec<_>>();
        let mut budget = Budget::new(100000, 1000);
        transform(&mut rows, &op, 0, &mut context, &mut budget).unwrap();
        for modification in 0..2 {
            while context
                .force_states
                .borrow_mut()
                .get_mut("$:force::0")
                .unwrap()
                .tick(&mut budget)
                .unwrap()
            {}
            if modification == 0 {
                context.datasets.get_mut("links").unwrap().push(R::object([
                    ("source".into(), R::Number(0.)),
                    ("target".into(), R::Number(1.)),
                ]));
            } else {
                context.datasets.get_mut("links").unwrap()[0]
                    .set_field("target", R::Number(2.), &mut budget)
                    .unwrap();
            }
            transform(&mut rows, &op, 0, &mut context, &mut budget).unwrap();
            assert_eq!(context.force_states.borrow()["$:force::0"].alpha, 1.);
            assert!(context.force_states.borrow()["$:force::0"].active());
            assert_eq!(
                context.datasets["links"][0].field("target"),
                rows[modification + 1]
            );
        }
    }
    fn near(a: &Value, b: &Value, label: &str) {
        match (a, b) {
            (Value::Number(a), Value::Number(b)) => assert!(
                (a - b).abs() < 1e-10 * (1. + b.abs()),
                "{label}: {a} != {b}"
            ),
            (Value::Array(a), Value::Array(b)) => {
                assert_eq!(a.len(), b.len(), "{label}");
                for (a, b) in a.iter().zip(b) {
                    near(a, b, label)
                }
            }
            (Value::Object(a), Value::Object(b)) => {
                assert_eq!(a.len(), b.len(), "{label}");
                for (k, v) in b {
                    near(
                        get(&Value::Object(a.clone()), &String::from_utf16_lossy(k)),
                        v,
                        label,
                    )
                }
            }
            _ => assert_eq!(a, b, "{label}"),
        }
    }
    #[test]
    fn force_limits_and_invalid_links_fail_before_unbounded_work() {
        for source in [
            r#"{"type":"force","static":true,"iterations":1000000000,"forces":[{"force":"nbody"}]}"#,
            r#"{"type":"force","static":true,"forces":[{"force":"collide","iterations":1000000000}]}"#,
            r#"{"type":"force","forces":[{"force":"link","links":"links"}]}"#,
        ] {
            let op = mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap();
            let rows = vec![R::object([
                ("x".into(), R::Number(0.)),
                ("y".into(), R::Number(0.)),
            ])];
            let mut context = RenderContext::default();
            context.datasets.insert(
                "links".into(),
                vec![R::object([
                    ("source".into(), R::Number(0.)),
                    ("target".into(), R::Number(4.)),
                ])],
            );
            assert!(
                super::super::super::transform(
                    rows,
                    &[op],
                    &mut context,
                    &mut Budget::new(1000, 100)
                )
                .is_err()
            );
        }
    }
    #[test]
    fn force_matches_upstream_simulation_and_link_mutation() {
        let Value::Array(fixtures) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/force-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        for case in fixtures {
            let Value::Array(rows) = get(&case, "rows").clone() else {
                panic!()
            };
            let Value::Array(links) = get(&case, "links").clone() else {
                panic!()
            };
            let mut context = RenderContext::default();
            context.datasets.insert(
                "links".into(),
                links
                    .iter()
                    .map(|v| R::from_value(v, &mut Budget::new(1000000, 10000), 0).unwrap())
                    .collect(),
            );
            let label = text(get(&case, "name"));
            let result = super::super::super::transform(
                rows.iter()
                    .map(|v| R::from_value(v, &mut Budget::new(1000000, 10000), 0).unwrap())
                    .collect(),
                &[get(&case, "op").clone()],
                &mut context,
                &mut Budget::new(1000000, 10000),
            )
            .unwrap_or_else(|e| panic!("{label}: {e}"));
            if !context.datasets["links"].is_empty() {
                assert_eq!(context.datasets["links"][0].field("source"), result[0]);
            }
            near(
                &R::array(result)
                    .into_value(&mut Budget::new(1000000, 10000), 0)
                    .unwrap(),
                get(&case, "expected"),
                &label,
            );
            near(
                &R::array(context.datasets["links"].clone())
                    .into_value(&mut Budget::new(1000000, 10000), 0)
                    .unwrap(),
                get(&case, "expectedLinks"),
                &label,
            );
        }
    }
}

#[cfg(test)]
mod identifier_type_tests {
    use super::*;
    #[test]
    fn link_ids_distinguish_numbers_and_strings() {
        let a = R::object([("id".into(), R::Number(1.))]);
        let b = R::object([("id".into(), R::string("1"))]);
        let link = R::object([
            ("source".into(), R::Number(1.)),
            ("target".into(), R::string("1")),
        ]);
        let mut context = RenderContext::default();
        context.datasets.insert("links".into(), vec![link.clone()]);
        let op=mcp_protocol_rust::json::parse(br#"{"type":"force","iterations":0,"forces":[{"force":"link","links":"links","id":"id"}]}"#,Default::default()).unwrap();
        transform(
            &mut [a.clone(), b.clone()],
            &op,
            0,
            &mut context,
            &mut Budget::new(100000, 1000),
        )
        .unwrap();
        assert_eq!(link.field("source"), a);
        assert_eq!(link.field("target"), b);
    }
}
