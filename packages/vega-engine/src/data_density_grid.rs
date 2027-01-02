use super::*;
use std::collections::VecDeque;
fn accessor(
    param: &Value,
    row: &R,
    default: f64,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<R> {
    if let Some(expr) = param.get("expr") {
        context.evaluate(&text(expr), row, budget)
    } else {
        Ok(match param {
            Value::String(_) => row.field(&text(param)),
            Value::Null => R::Number(default),
            _ => R::from_value(param, budget, 0)?,
        })
    }
}
fn blur(
    source: &[f32],
    target: &mut [f32],
    width: usize,
    height: usize,
    radius: usize,
    vertical: bool,
    budget: &mut Budget,
) -> Result<()> {
    let (lines, length, stride) = if vertical {
        (width, height, width)
    } else {
        (height, width, 1)
    };
    let window = 2 * radius + 1;
    budget.charge(lines.saturating_mul(length.saturating_add(radius)))?;
    for line in 0..lines {
        let offset = if vertical { line } else { line * width };
        let mut sum = 0.;
        for i in 0..length + radius {
            if i < length {
                sum += f64::from(source[offset + i * stride]);
            }
            if i >= radius {
                if i >= window {
                    sum -= f64::from(source[offset + (i - window) * stride]);
                }
                target[offset + (i - radius) * stride] =
                    (sum / (i + 1).min(length - 1 + window - i).min(window) as f64) as f32;
            }
        }
    }
    Ok(())
}
fn kde2d(rows: Vec<R>, op: &Value, context: &RenderContext, budget: &mut Budget) -> Result<Vec<R>> {
    let Value::Array(size) = get(op, "size") else {
        return Err("KDE2D requires a size".into());
    };
    if size.len() != 2 {
        return Err("KDE2D size needs two dimensions".into());
    }
    let size = [number(&size[0]), number(&size[1])];
    if size
        .iter()
        .any(|v| !v.is_finite() || *v < 0. || *v > i32::MAX as f64)
    {
        return Err("Invalid KDE2D size".into());
    }
    let cell = parameter(op, "cellSize", 4.);
    if !cell.is_finite() || cell < 1. || cell > 1e9 {
        return Err("Invalid KDE2D cell size".into());
    }
    let shift = cell.log2().floor() as u32;
    let scale = 1usize << shift;
    let bw = match op.get("bandwidth") {
        None => [-1.; 2],
        Some(Value::Array(a)) if a.len() == 1 => [number(&a[0]); 2],
        Some(Value::Array(a)) if a.len() == 2 => [number(&a[0]), number(&a[1])],
        Some(Value::Number(n)) => [*n; 2],
        _ => return Err("Invalid KDE2D bandwidth".into()),
    };
    let groupby = names(get(op, "groupby"));
    let output = op.get("as").map(text).unwrap_or("grid".into());
    let mut result = Vec::new();
    let partitions = if rows.is_empty() && op.get("groupby").is_none() {
        vec![(vec![], vec![])]
    } else {
        groups(&rows, &groupby, budget)?
    };
    for (keys, indices) in partitions {
        let mut xs = Vec::with_capacity(indices.len());
        let mut ys = Vec::with_capacity(indices.len());
        let mut weights = Vec::with_capacity(indices.len());
        for i in indices {
            budget.charge(3)?;
            xs.push(accessor(get(op, "x"), &rows[i], 0., context, budget)?);
            ys.push(accessor(get(op, "y"), &rows[i], 0., context, budget)?);
            weights.push(accessor(get(op, "weight"), &rows[i], 1., context, budget)?.number());
        }
        let mut radii = [0usize; 2];
        for (axis, values) in [&xs, &ys].into_iter().enumerate() {
            let width = if bw[axis] >= 0. {
                bw[axis]
            } else {
                bandwidth(values, budget)?
            };
            if !width.is_finite() || width > 1e9 {
                return Err("Invalid KDE2D bandwidth".into());
            }
            radii[axis] = (((4. * width * width + 1.).sqrt() - 1.) / 2.).round() as usize >> shift;
        }
        let padding = radii.map(|r| if r == 0 { 0 } else { r + 2 });
        let inner = size.map(|s| s as usize >> shift);
        let dims = [
            inner[0].saturating_add(2 * padding[0]),
            inner[1].saturating_add(2 * padding[1]),
        ];
        let count = dims[0]
            .checked_mul(dims[1])
            .ok_or("KDE2D grid size overflow")?;
        budget.items(count)?;
        budget.charge(count.saturating_mul(3))?;
        let mut values = vec![0f32; count];
        let mut scratch = vec![0f32; count];
        for ((x, y), w) in xs.iter().zip(&ys).zip(weights) {
            let xi = padding[0] as i64 + ((x.number() as i32) >> shift) as i64;
            let yi = padding[1] as i64 + ((y.number() as i32) >> shift) as i64;
            if xi >= 0 && yi >= 0 && xi < dims[0] as i64 && yi < dims[1] as i64 {
                let at = yi as usize * dims[0] + xi as usize;
                values[at] = (f64::from(values[at]) + w) as f32;
            }
        }
        for _ in 0..3 {
            for (axis, &radius) in radii.iter().enumerate() {
                if radius > 0 && count > 0 {
                    blur(
                        &values,
                        &mut scratch,
                        dims[0],
                        dims[1],
                        radius,
                        axis == 1,
                        budget,
                    )?;
                    std::mem::swap(&mut values, &mut scratch);
                }
            }
        }
        let factor = if truthy(get(op, "counts")) {
            1. / (scale as f64).powi(2)
        } else {
            1. / values
                .iter()
                .map(|v| f64::from(*v))
                .filter(|v| !v.is_nan())
                .sum::<f64>()
        };
        for v in &mut values {
            *v = (f64::from(*v) * factor) as f32;
        }
        let mut row = R::object(groupby.iter().cloned().zip(keys));
        row.set_field(
            &output,
            R::object([
                (
                    "values".into(),
                    R::array(
                        values
                            .into_iter()
                            .map(|v| R::Number(f64::from(v)))
                            .collect(),
                    ),
                ),
                ("scale".into(), R::Number(scale as f64)),
                ("width".into(), R::Number(dims[0] as f64)),
                ("height".into(), R::Number(dims[1] as f64)),
                ("x1".into(), R::Number(padding[0] as f64)),
                ("y1".into(), R::Number(padding[1] as f64)),
                ("x2".into(), R::Number((padding[0] + inner[0]) as f64)),
                ("y2".into(), R::Number((padding[1] + inner[1]) as f64)),
            ]),
            budget,
        )?;
        result.push(row);
    }
    Ok(result)
}
type Point = (i64, i64);
struct Fragment {
    start: Point,
    end: Point,
    points: VecDeque<Point>,
}
fn rings(
    values: &[f64],
    width: usize,
    height: usize,
    threshold: f64,
    budget: &mut Budget,
) -> Result<Vec<Vec<[f64; 2]>>> {
    let mut starts = BTreeMap::<Point, usize>::new();
    let mut ends = BTreeMap::<Point, usize>::new();
    let mut fragments = Vec::<Option<Fragment>>::new();
    let mut closed = Vec::new();
    let point = |x: i64, y: i64| {
        x >= 0
            && y >= 0
            && (x as usize) < width
            && (y as usize) < height
            && values
                .get(y as usize * width + x as usize)
                .is_some_and(|v| *v >= threshold)
    };
    let edges = [(1, 2), (2, 1), (3, 2), (2, 3)];
    for y in -1..height as i64 {
        budget.charge(width.saturating_add(1).saturating_mul(4))?;
        for x in -1..width as i64 {
            let bits = usize::from(point(x, y + 1))
                | usize::from(point(x + 1, y + 1)) << 1
                | usize::from(point(x + 1, y)) << 2
                | usize::from(point(x, y)) << 3;
            let segments: &[(usize, usize)] = match bits {
                1 => &[(3, 0)],
                2 => &[(2, 3)],
                3 => &[(2, 0)],
                4 => &[(1, 2)],
                5 => &[(3, 0), (1, 2)],
                6 => &[(1, 3)],
                7 => &[(1, 0)],
                8 => &[(0, 1)],
                9 => &[(3, 1)],
                10 => &[(0, 1), (2, 3)],
                11 => &[(2, 1)],
                12 => &[(0, 2)],
                13 => &[(3, 2)],
                14 => &[(0, 3)],
                _ => &[],
            };
            for &(a, b) in segments {
                let a = (edges[a].0 + 2 * x, edges[a].1 + 2 * y);
                let b = (edges[b].0 + 2 * x, edges[b].1 + 2 * y);
                let before = ends.remove(&a);
                let after = starts.remove(&b);
                match (before, after) {
                    (Some(i), Some(j)) if i == j => {
                        let mut f = fragments[i].take().unwrap();
                        f.points.push_back(b);
                        budget.items(closed.len() + 1)?;
                        closed.push(
                            f.points
                                .into_iter()
                                .map(|p| [p.0 as f64 / 2., p.1 as f64 / 2.])
                                .collect(),
                        );
                    }
                    (Some(i), Some(j)) => {
                        let mut g = fragments[j].take().unwrap();
                        let f = fragments[i].as_mut().unwrap();
                        budget.charge(g.points.len())?;
                        f.points.append(&mut g.points);
                        f.end = g.end;
                        ends.insert(f.end, i);
                    }
                    (Some(i), None) => {
                        let f = fragments[i].as_mut().unwrap();
                        f.points.push_back(b);
                        f.end = b;
                        ends.insert(b, i);
                    }
                    (None, Some(j)) => {
                        let f = fragments[j].as_mut().unwrap();
                        f.points.push_front(a);
                        f.start = a;
                        starts.insert(a, j);
                    }
                    (None, None) => {
                        let i = fragments.len();
                        budget.items(i + 1)?;
                        fragments.push(Some(Fragment {
                            start: a,
                            end: b,
                            points: VecDeque::from([a, b]),
                        }));
                        starts.insert(a, i);
                        ends.insert(b, i);
                    }
                }
            }
        }
    }
    Ok(closed)
}
fn contains(ring: &[[f64; 2]], point: [f64; 2]) -> i8 {
    let mut inside = -1;
    for i in 0..ring.len() {
        let a = ring[i];
        let b = ring[(i + 1) % ring.len()];
        let cross = (b[0] - a[0]) * (point[1] - a[1]) - (point[0] - a[0]) * (b[1] - a[1]);
        let axis = usize::from(a[0] == b[0]);
        if cross == 0. && point[axis] >= a[axis].min(b[axis]) && point[axis] <= a[axis].max(b[axis])
        {
            return 0;
        }
        if (a[1] > point[1]) != (b[1] > point[1])
            && point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]
        {
            inside = -inside;
        }
    }
    inside
}
fn geometry(
    values: &[f64],
    width: usize,
    height: usize,
    threshold: f64,
    smooth: bool,
    budget: &mut Budget,
) -> Result<Vec<Vec<Vec<[f64; 2]>>>> {
    let mut polygons: Vec<Vec<Vec<[f64; 2]>>> = Vec::new();
    let mut holes = Vec::new();
    for mut ring in rings(values, width, height, threshold, budget)? {
        budget.charge(ring.len())?;
        if smooth {
            for p in &mut ring {
                let (x, y) = (p[0], p[1]);
                let (ix, iy) = (x as usize, y as usize);
                let v = values.get(iy * width + ix).copied().unwrap_or(f64::NAN);
                if x > 0. && x < width as f64 && x == ix as f64 {
                    let previous = values[iy * width + ix - 1];
                    p[0] = x + (threshold - previous) / (v - previous) - 0.5;
                }
                if y > 0. && y < height as f64 && y == iy as f64 {
                    let previous = values[(iy - 1) * width + ix];
                    p[1] = y + (threshold - previous) / (v - previous) - 0.5;
                }
            }
        }
        let area = ring
            .iter()
            .zip(ring.iter().cycle().skip(1))
            .take(ring.len())
            .map(|(a, b)| a[1] * b[0] - a[0] * b[1])
            .sum::<f64>();
        if area > 0. {
            polygons.push(vec![ring]);
        } else {
            holes.push(ring);
        }
    }
    for hole in holes {
        for polygon in &mut polygons {
            let mut inclusion = 0;
            for &point in &hole {
                budget.charge(polygon[0].len())?;
                inclusion = contains(&polygon[0], point);
                if inclusion != 0 {
                    break;
                }
            }
            if inclusion != -1 {
                polygon.push(hole);
                break;
            }
        }
    }
    Ok(polygons)
}
fn grid_values(grid: &R) -> Result<Rc<std::cell::RefCell<crate::expression::RuntimeArray>>> {
    if let Some(R::Array(values)) = grid.get("values") {
        Ok(values)
    } else {
        Err("Contour grid values must be an array".into())
    }
}
fn levels(
    values: impl IntoIterator<Item = f64>,
    op: &Value,
    budget: &mut Budget,
) -> Result<Vec<f64>> {
    let range = extent(values);
    let low = if matches!(get(op, "zero"), Value::Bool(false)) {
        range[0]
    } else {
        range[0].min(0.)
    };
    let count = parameter(op, "levels", 10.);
    if !count.is_finite() || count <= 0. {
        return Err("Contour levels must be positive".into());
    }
    let step = if truthy(get(op, "nice")) {
        crate::scale::tick_step(low, range[1], count as usize as f64)
    } else {
        (range[1] - low) / (count + 1.)
    };
    if !step.is_finite() || step <= 0. {
        return Ok(vec![]);
    }
    let n = ((range[1] - low - step) / step).ceil().max(0.) as usize;
    budget.items(n)?;
    budget.charge(n)?;
    Ok((0..n).map(|i| low + step + i as f64 * step).collect())
}
fn contour(
    rows: Vec<R>,
    op: &Value,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<Vec<R>> {
    let legacy = text(get(op, "type")) == "contour";
    let mut definition;
    let (rows, grids, op) = if legacy {
        crate::value::work(op, budget, 0)?;
        definition = op.clone();
        let supplied = matches!(op.get("values"), Some(Value::Array(_)));
        let count = parameter(op, "count", 10.);
        set_field(
            &mut definition,
            "levels",
            Value::Number(if count == 0. { 10. } else { count }),
        )?;
        set_field(&mut definition, "zero", Value::Bool(supplied))?;
        let grids = if supplied {
            let Value::Array(size) = get(op, "size") else {
                return Err("Contour requires a size".into());
            };
            if size.len() != 2 {
                return Err("Contour size needs two dimensions".into());
            }
            vec![R::object([
                ("width".into(), R::from_value(&size[0], budget, 0)?),
                ("height".into(), R::from_value(&size[1], budget, 0)?),
                (
                    "values".into(),
                    R::from_value(get(op, "values"), budget, 0)?,
                ),
            ])]
        } else {
            set_field(&mut definition, "counts", Value::Bool(true))?;
            for (name, field) in [("x", "0"), ("y", "1")] {
                if matches!(get(&definition, name), Value::Null) {
                    set_field(&mut definition, name, crate::value::string(field))?;
                }
            }
            kde2d(rows, &definition, context, budget)?
                .into_iter()
                .map(|row| row.field("grid"))
                .collect()
        };
        budget.items(grids.len())?;
        budget.charge(grids.len())?;
        (vec![R::Undefined; grids.len()], grids, &definition)
    } else {
        let fieldname = op.get("field").map(text);
        budget.items(rows.len())?;
        budget.charge(rows.len())?;
        let grids = rows
            .iter()
            .map(|row| {
                fieldname
                    .as_ref()
                    .map(|name| row.field(name))
                    .unwrap_or_else(|| row.clone())
            })
            .collect::<Vec<_>>();
        (rows, grids, op)
    };
    let common = if let Some(Value::Array(v)) = op.get("thresholds") {
        Some(v.iter().map(number).collect::<Vec<_>>())
    } else if text(get(op, "resolve")) == "shared" {
        let mut maxima = Vec::new();
        for grid in &grids {
            maxima.push(extent(grid_values(grid)?.borrow().values.iter().map(R::number))[1]);
        }
        Some(levels(maxima, op, budget)?)
    } else {
        None
    };
    let smooth = !matches!(get(op, "smooth"), Value::Bool(false));
    let output = match op.get("as") {
        Some(Value::Null) => None,
        Some(v) => Some(text(v)),
        None => Some("contour".into()),
    };
    let mut result = Vec::new();

    for (row, grid) in rows.into_iter().zip(grids) {
        let width = grid.field("width").number();
        let height = grid.field("height").number();
        if !width.is_finite() || !height.is_finite() || width < 0. || height < 0. {
            return Err("Invalid contour grid size".into());
        }
        let (width, height) = (width as usize, height as usize);
        let count = width
            .checked_mul(height)
            .ok_or("Contour grid size overflow")?;
        budget.items(count)?;
        budget.charge(count)?;
        let values = grid_values(&grid)?;
        let borrowed = values.borrow();
        let values = &borrowed.values;
        if values.len() < count {
            return Err("Contour grid data is truncated".into());
        }
        let values = values[..count].iter().map(R::number).collect::<Vec<_>>();
        let thresholds = match &common {
            Some(v) => v.clone(),
            None => levels(values.iter().copied(), op, budget)?,
        };
        budget.items(result.len().saturating_add(thresholds.len()))?;
        let transform_value = |name: &str, budget: &mut Budget| -> Result<R> {
            match op.get(name) {
                Some(v) if v.get("expr").is_some() => {
                    context.evaluate(&text(get(v, "expr")), &row, budget)
                }
                Some(v) if truthy(v) => R::from_value(v, budget, 0),
                _ => Ok(grid.get(name).unwrap_or(R::Undefined)),
            }
        };
        let scale = transform_value("scale", budget)?;
        let translate = transform_value("translate", budget)?;
        let transform = (legacy && grid.get("scale").is_some())
            || !(matches!(scale, R::Null | R::Undefined) || scale == R::Number(1.))
            || translate.truthy();
        let pair = |value: &R, default: f64| {
            let p = if let R::Array(v) = value {
                let v = v.borrow();
                [
                    v.values.first().map(R::number).unwrap_or(default),
                    v.values.get(1).map(R::number).unwrap_or(default),
                ]
            } else {
                [value.number(); 2]
            };
            p.map(|v| if v == 0. || v.is_nan() { default } else { v })
        };
        let s = pair(&scale, 1.);
        let t = pair(&translate, 0.);
        let origin = [
            grid.get("x1").map(|v| v.number()).unwrap_or(0.),
            grid.get("y1").map(|v| v.number()).unwrap_or(0.),
        ];
        for threshold in thresholds {
            let mut polygons = geometry(&values, width, height, threshold, smooth, budget)?;
            if transform {
                for polygon in &mut polygons {
                    for ring in polygon {
                        if s[0] * s[1] < 0. {
                            ring.reverse();
                        }
                        for p in ring {
                            p[0] = (p[0] - origin[0]) * s[0] + t[0];
                            p[1] = (p[1] - origin[1]) * s[1] + t[1];
                        }
                    }
                }
            }
            let shape = R::object([
                ("type".into(), R::string("MultiPolygon")),
                ("value".into(), R::Number(threshold)),
                (
                    "coordinates".into(),
                    R::array(
                        polygons
                            .into_iter()
                            .map(|p| {
                                R::array(
                                    p.into_iter()
                                        .map(|ring| {
                                            R::array(
                                                ring.into_iter()
                                                    .map(|point| {
                                                        R::array(
                                                            point
                                                                .into_iter()
                                                                .map(R::Number)
                                                                .collect(),
                                                        )
                                                    })
                                                    .collect(),
                                            )
                                        })
                                        .collect(),
                                )
                            })
                            .collect(),
                    ),
                ),
            ]);
            budget.items(result.len() + 1)?;
            if legacy {
                result.push(shape);
                continue;
            }
            let mut row = row.shallow_copy(budget)?;
            if let Some(output) = &output {
                row.set_field(output, shape, budget)?;
            } else if let R::Object(properties) = shape {
                for (key, value) in properties.borrow().iter() {
                    row.set_field(&String::from_utf16_lossy(key), value.clone(), budget)?;
                }
            }
            result.push(row);
        }
    }
    Ok(result)
}
pub(super) fn transform(
    rows: Vec<R>,
    op: &Value,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<Vec<R>> {
    if text(get(op, "type")) == "kde2d" {
        kde2d(rows, op, context, budget)
    } else {
        contour(rows, op, context, budget)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fractional_tick_migration_preserves_contour_level_admission() {
        for (count, expected) in [(3.5, vec![5.]), (0.5, vec![])] {
            let op = crate::value::object([
                ("levels".into(), Value::Number(count)),
                ("nice".into(), Value::Bool(true)),
            ]);
            assert_eq!(
                levels([0., 10.], &op, &mut Budget::new(1000, 100)).unwrap(),
                expected
            );
        }
    }

    #[test]
    fn contour_outputs_are_fresh_tuples_that_retain_the_source_grid() {
        let grid = R::object([
            ("width".into(), R::Number(2.)),
            ("height".into(), R::Number(2.)),
            ("values".into(), R::array(vec![R::Number(1.); 4])),
        ]);
        let row = R::object([("grid".into(), grid.clone())]);
        let op = mcp_protocol_rust::json::parse(
            br#"{"type":"isocontour","field":"grid","thresholds":[0.25,0.75]}"#,
            Default::default(),
        )
        .unwrap();
        let rows = transform(
            vec![row.clone()],
            &op,
            &RenderContext::default(),
            &mut Budget::new(10000, 100),
        )
        .unwrap();
        assert_eq!(rows.len(), 2);
        assert_ne!(rows[0], row);
        assert_ne!(rows[0], rows[1]);
        assert_eq!(rows[0].field("grid"), grid);
        assert_eq!(rows[1].field("grid"), grid);
        assert!(row.get("contour").is_none());
        assert_eq!(rows[0].field("contour.value").number(), 0.25);
        assert_eq!(rows[1].field("contour.value").number(), 0.75);
    }
    #[test]
    fn grids_and_contours_match_recorded_upstream_geometry() {
        let Value::Array(mut fixtures) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/density-grid-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        let Value::Array(legacy) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/contour-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        fixtures.extend(legacy);
        for fixture in fixtures {
            let Value::Array(rows) = get(&fixture, "rows").clone() else {
                panic!()
            };
            let Value::Array(ops) = get(&fixture, "transform") else {
                panic!()
            };
            let name = text(get(&fixture, "name"));
            let result = crate::data::transform(
                rows.iter()
                    .map(|v| R::from_value(v, &mut Budget::new(1000000, 10000), 0).unwrap())
                    .collect(),
                ops,
                &mut RenderContext::default(),
                &mut Budget::new(10_000_000, 10000),
            )
            .unwrap_or_else(|e| panic!("{name}: {e}"));
            super::super::tests::near(
                &R::array(result)
                    .into_value(&mut Budget::new(1000000, 10000), 0)
                    .unwrap(),
                get(&fixture, "expected"),
                &name,
            );
        }
    }
}

#[cfg(test)]
mod budget_tests {
    use super::*;
    #[test]
    fn grids_reject_excessive_storage_before_allocation() {
        let parse =
            |s: &str| mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap();
        for op in [
            parse(r#"{"type":"contour","size":[1000000,1000000],"values":[],"thresholds":[0.5]}"#),
            parse(r#"{"type":"contour","size":[1000000,1000000],"bandwidth":0,"cellSize":1}"#),
            parse(
                r#"{"type":"kde2d","size":[1000000,1000000],"x":"x","y":"y","bandwidth":[0,0],"cellSize":1}"#,
            ),
            parse(r#"{"type":"isocontour","thresholds":[0.5]}"#),
        ] {
            let rows = [parse(
                r#"{"x":1,"y":2,"width":1000000000000,"height":0,"values":[]}"#,
            )];
            assert!(
                transform(
                    rows.iter()
                        .map(|v| R::from_value(v, &mut Budget::new(1000000, 10000), 0).unwrap())
                        .collect(),
                    &op,
                    &RenderContext::default(),
                    &mut Budget::new(10000, 100)
                )
                .is_err()
            );
        }
    }
}
