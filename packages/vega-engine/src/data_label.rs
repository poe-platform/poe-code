//! Deterministic scene label placement with bounded collision accounting.
use crate::{
    Budget,
    context::RenderContext,
    expression::RuntimeValue as E,
    value::{Value, number, string, text},
};
use std::collections::BTreeMap;

fn num(value: &Value, key: &str, default: f64) -> f64 {
    value.get(key).map(number).unwrap_or(default)
}

fn rnum(value: &E, key: &str, default: f64) -> f64 {
    value.get(key).map(|v| v.number()).unwrap_or(default)
}

fn label_width(
    row: &E,
    fonts: &[svg_renderer_rust::font::Font<'_>],
    budget: &mut Budget,
) -> Result<f64, String> {
    let mut properties = BTreeMap::new();
    for key in ["font", "fontSize", "fontWeight", "fontStyle"] {
        if let Some(value) = row.get(key) {
            properties.insert(key.into(), value.into_value(budget, 0)?);
        }
    }
    crate::render::text_width(&row.field("text").text(), &properties, fonts, budget)
}

struct Grid {
    bits: Vec<u64>,
    width: usize,
    height: usize,
    stride: usize,
    padding: f64,
}
impl Grid {
    fn new(size: [f64; 2], padding: f64, budget: &mut Budget) -> Result<Self, String> {
        let width = (size[0] + padding * 2.).ceil();
        let height = (size[1] + padding * 2.).ceil();
        if !width.is_finite() || !height.is_finite() || width <= 0. || height <= 0. {
            return Err("Label size must be finite and positive".into());
        }
        let width = width as usize;
        let height = height as usize;
        let stride = width.div_ceil(64);
        let words = stride
            .checked_mul(height)
            .ok_or("Label grid limit exceeded")?;
        budget.charge(words)?;
        Ok(Self {
            bits: vec![0; words],
            width,
            height,
            stride,
            padding,
        })
    }
    fn range(&self, b: [f64; 4], clip: bool) -> Option<[usize; 4]> {
        let b = [
            (b[0] + self.padding).floor(),
            (b[1] + self.padding).floor(),
            (b[2] + self.padding).ceil(),
            (b[3] + self.padding).ceil(),
        ];
        if b.iter().any(|v| !v.is_finite())
            || (!clip
                && (b[0] < 0.
                    || b[1] < 0.
                    || b[2] > self.width as f64
                    || b[3] > self.height as f64))
        {
            return None;
        }
        Some([
            b[0].max(0.).min(self.width as f64) as usize,
            b[1].max(0.).min(self.height as f64) as usize,
            b[2].max(0.).min(self.width as f64) as usize,
            b[3].max(0.).min(self.height as f64) as usize,
        ])
    }
    fn collision(&mut self, b: [f64; 4], paint: bool, budget: &mut Budget) -> Result<bool, String> {
        let Some([x0, y0, x1, y1]) = self.range(b, paint) else {
            return Ok(true);
        };
        if x1 <= x0 || y1 <= y0 {
            return Ok(false);
        }
        for y in y0..y1 {
            for word in x0 / 64..=(x1 - 1) / 64 {
                budget.charge(1)?;
                let left = x0.saturating_sub(word * 64).min(64);
                let right = x1.saturating_sub(word * 64).min(64);
                let mask = (u64::MAX << left) & (u64::MAX >> (64 - right));
                let slot = &mut self.bits[y * self.stride + word];
                if paint {
                    *slot |= mask
                } else if *slot & mask != 0 {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }
}
fn boundary(row: &E) -> Result<[f64; 4], String> {
    let base = row
        .get("datum")
        .filter(|v| v.get("x").is_some() || v.get("bounds").is_some())
        .unwrap_or_else(|| row.clone());
    if let Some(bounds) = base.get("bounds") {
        return Ok([
            rnum(&bounds, "x1", 0.),
            rnum(&bounds, "y1", 0.),
            rnum(&bounds, "x2", 0.),
            rnum(&bounds, "y2", 0.),
        ]);
    }
    let x = rnum(&base, "x", 0.);
    let y = rnum(&base, "y", 0.);
    let kind = base.field("mark.marktype").text();
    if matches!(kind.as_str(), "group" | "arc" | "path" | "shape" | "area") {
        return Err(format!("Unsupported Vega label base geometry: {kind}"));
    }
    let radius = if base.get("size").is_some() {
        rnum(&base, "size", 0.).max(0.).sqrt() / 2.
    } else {
        0.
    };
    let x2 = rnum(&base, "x2", x + rnum(&base, "width", 0.));
    let y2 = rnum(&base, "y2", y + rnum(&base, "height", 0.));
    Ok([
        x.min(x2) - radius,
        y.min(y2) - radius,
        x.max(x2) + radius,
        y.max(y2) + radius,
    ])
}
fn anchor_boundary(row: &E, op: &Value) -> Result<[f64; 4], String> {
    let base = row.field("datum");
    let kind = base.field("mark.marktype");
    let point = if !kind.truthy() {
        row.clone()
    } else if matches!(kind.text().as_str(), "line" | "area") {
        base
    } else if kind.text() == "group" {
        let mark = base
            .field("items")
            .get(&num(op, "markIndex", 0.).to_string())
            .ok_or("Invalid Vega label markIndex")?;
        if mark.field("marktype").text() != "line" {
            return boundary(row);
        }
        let items = mark.field("items");
        let items = items
            .as_array()
            .ok_or("Invalid Vega label group line items")?;
        let point = if op.get("lineAnchor").is_some_and(|v| text(v) == "start") {
            items.first()
        } else {
            items.last()
        };
        let Some(point) = point else {
            return Ok([f64::NAN; 4]);
        };
        point.clone()
    } else {
        return boundary(row);
    };
    let x = rnum(&point, "x", 0.);
    let y = rnum(&point, "y", 0.);
    Ok([x, y, x, y])
}
fn values<'a>(op: &'a Value, key: &str, default: &'a [Value]) -> &'a [Value] {
    match op.get(key) {
        Some(Value::Array(v)) => v,
        Some(v) => std::slice::from_ref(v),
        None => default,
    }
}

pub(crate) fn transform(
    rows: &mut [E],
    op: &Value,
    context: &mut RenderContext,
    budget: &mut Budget,
) -> Result<(), String> {
    if let Value::Object(entries) = op {
        for (key, _) in entries {
            let key = String::from_utf16_lossy(key);
            if !matches!(
                key.as_str(),
                "type"
                    | "size"
                    | "sort"
                    | "anchor"
                    | "offset"
                    | "padding"
                    | "lineAnchor"
                    | "markIndex"
                    | "avoidBaseMark"
                    | "avoidMarks"
                    | "method"
                    | "as"
            ) {
                return Err(format!("Unsupported Vega label option: {key}"));
            }
        }
    }
    let size = match op.get("size") {
        Some(Value::Array(v)) if v.len() == 2 => [number(&v[0]), number(&v[1])],
        _ => return Err("Label size requires [width,height]".into()),
    };
    if rows.is_empty() {
        return Ok(());
    }
    budget.items(rows.len())?;
    let names = values(
        op,
        "as",
        &["x", "y", "opacity", "align", "baseline"].map(string),
    )
    .iter()
    .map(text)
    .collect::<Vec<_>>();
    if names.len() != 5 {
        return Err("Label as requires five output fields".into());
    }
    let fonts = crate::styles::font_faces()?;
    let mark_index = num(op, "markIndex", 0.).to_string();
    let first = rows[0].field("datum");
    let group_area = first.field("mark.marktype").text() == "group"
        && first
            .field("items")
            .get(&mark_index)
            .is_some_and(|mark| mark.field("marktype").text() == "area");
    if group_area {
        if op
            .get("method")
            .is_some_and(|v| crate::value::truthy(v) && text(v) != "naive")
        {
            return Err("Unsupported Vega label area method".into());
        }
        for row in rows {
            budget.charge(1)?;
            let width = label_width(row, &fonts, budget)?;
            let height = row.field("fontSize").number();
            let base = row.field("datum");
            let mut position = None;
            let items = base
                .field("items")
                .get(&mark_index)
                .ok_or("Invalid Vega label markIndex")?
                .field("items");
            let items = items
                .as_array()
                .ok_or("Invalid Vega label group area items")?;
            budget.items(items.len())?;
            budget.charge(items.len())?;
            let mut widest = 0.;
            for point in items.iter() {
                budget.charge(match point {
                    E::Object(fields) => fields.borrow().len().saturating_mul(4),
                    E::Array(values) => values.borrow().fields.len().saturating_mul(4),
                    _ => 0,
                })?;
                let x1 = point.field("x").number();
                let y1 = point.field("y").number();
                let x2 = point
                    .get("x2")
                    .filter(|v| !matches!(v, E::Undefined))
                    .map(|v| v.number())
                    .unwrap_or(x1);
                let y2 = point
                    .get("y2")
                    .filter(|v| !matches!(v, E::Undefined))
                    .map(|v| v.number())
                    .unwrap_or(y1);
                let width = (x2 - x1 + y2 - y1).abs();
                if width >= widest {
                    widest = width;
                    position = Some(((x1 + x2) / 2., (y1 + y2) / 2.));
                }
            }
            let (x, y) = if let Some(position) = position {
                position
            } else {
                let bounds = base
                    .get("bounds")
                    .ok_or("Missing Vega label group bounds")?;
                (
                    (bounds.field("x1").number() + bounds.field("x2").number()) / 2.,
                    (bounds.field("y1").number() + bounds.field("y2").number()) / 2.,
                )
            };
            let align = if x - width / 2. < 0. && x + width / 2. <= size[0] {
                "left"
            } else if x - width / 2. >= 0. && x + width / 2. > size[0] {
                "right"
            } else {
                "center"
            };
            let baseline = if y - height / 2. < 0. && y + height / 2. <= size[1] {
                "top"
            } else if y - height / 2. >= 0. && y + height / 2. > size[1] {
                "bottom"
            } else {
                "middle"
            };
            for (name, value) in names.iter().zip([
                E::Number(x),
                E::Number(y),
                E::Number(1.),
                E::string(align),
                E::string(baseline),
            ]) {
                row.set_field(name, value, budget)?;
            }
        }
        return Ok(());
    }
    if op
        .get("lineAnchor")
        .is_some_and(|v| !matches!(text(v).as_str(), "start" | "end"))
    {
        return Err("Unsupported Vega label group selection".into());
    }
    let defaults = [
        "top-left",
        "left",
        "bottom-left",
        "top",
        "bottom",
        "top-right",
        "right",
        "bottom-right",
    ]
    .map(string);
    let anchors = values(op, "anchor", &defaults)
        .iter()
        .map(|v| match text(v).as_str() {
            "top-left" => Ok([-1., -1.]),
            "top" => Ok([0., -1.]),
            "top-right" => Ok([1., -1.]),
            "left" => Ok([-1., 0.]),
            "middle" => Ok([0., 0.]),
            "right" => Ok([1., 0.]),
            "bottom-left" => Ok([-1., 1.]),
            "bottom" => Ok([0., 1.]),
            "bottom-right" => Ok([1., 1.]),
            other => Err(format!("Unsupported Vega label anchor: {other}")),
        })
        .collect::<Result<Vec<[f64; 2]>, String>>()?;
    let offsets = values(op, "offset", &[Value::Number(1.)])
        .iter()
        .map(number)
        .collect::<Vec<_>>();
    if anchors.is_empty() || offsets.is_empty() || offsets.iter().any(|v| !v.is_finite()) {
        return Err("Label anchors and offsets must be nonempty and finite".into());
    }
    let mut geometry = Vec::with_capacity(rows.len());
    for row in rows.iter() {
        budget.charge(1)?;
        let width = label_width(row, &fonts, budget)?;
        let height = rnum(row, "fontSize", 11.);
        let angle = rnum(row, "angle", 0.).to_radians();
        let (sin, cos) = angle.sin_cos();
        geometry.push((
            anchor_boundary(row, op)?,
            [
                width * cos.abs() + height * sin.abs(),
                width * sin.abs() + height * cos.abs(),
            ],
        ));
    }
    let padding = if op.get("padding") == Some(&Value::Null) {
        geometry
            .iter()
            .map(|(_, s)| s[0].max(s[1]))
            .fold(0., f64::max)
            + offsets.iter().copied().fold(0., f64::max)
    } else {
        num(op, "padding", 0.)
    };
    if !padding.is_finite() || padding < 0. {
        return Err("Label padding must be nonnegative".into());
    }
    let mut occupied = Grid::new(size, padding, budget)?;
    let mut labels = Grid::new(size, padding, budget)?;
    if op.get("avoidBaseMark") != Some(&Value::Bool(false)) {
        for (row, (anchor, _)) in rows.iter().zip(&geometry) {
            // A point anchor does not reduce a scene mark's obstacle extent.
            let b = if row.field("datum.mark.marktype").truthy() {
                boundary(row)?
            } else {
                *anchor
            };
            let b = [b[0], b[1], b[2].max(b[0] + 1.), b[3].max(b[1] + 1.)];
            occupied.collision(b, true, budget)?;
        }
    }
    for name in values(op, "avoidMarks", &[]) {
        let name = text(name);
        let marks = context
            .data(&name)
            .ok_or_else(|| format!("Unknown Vega label avoidance mark: {name}"))?;
        let mut previous: Option<[f64; 2]> = None;
        for mark in marks {
            budget.charge(1)?;
            if mark.field("mark.marktype").text() == "line" {
                let p = [rnum(mark, "x", 0.), rnum(mark, "y", 0.)];
                if let Some([x, y]) = previous {
                    let count = (p[0] - x).abs().max((p[1] - y).abs()).ceil() as usize;
                    budget.charge(count)?;
                    let radius = rnum(mark, "strokeWidth", 1.).max(1.) / 2.;
                    for i in 0..=count {
                        let t = i as f64 / count.max(1) as f64;
                        let px = x + (p[0] - x) * t;
                        let py = y + (p[1] - y) * t;
                        let b = [px - radius, py - radius, px + radius, py + radius];
                        occupied.collision(b, true, budget)?;
                        labels.collision(b, true, budget)?;
                    }
                }
                previous = Some(p);
            } else {
                let b = boundary(mark)?;
                occupied.collision(b, true, budget)?;
                labels.collision(b, true, budget)?;
            }
        }
    }
    let mut order = (0..rows.len()).collect::<Vec<_>>();
    if let Some(sort) = op.get("sort") {
        let fields = values(sort, "field", &[])
            .iter()
            .map(text)
            .collect::<Vec<_>>();
        let directions = values(sort, "order", &[])
            .iter()
            .map(text)
            .collect::<Vec<_>>();
        budget.charge(
            rows.len()
                .saturating_mul(rows.len().max(1).ilog2() as usize + 1),
        )?;
        order.sort_by(|&a, &b| {
            for (i, name) in fields.iter().enumerate() {
                let a = rows[a].field(name);
                let b = rows[b].field(name);
                let cmp = match (&a, &b) {
                    (E::Number(a), E::Number(b)) => a.total_cmp(b),
                    _ => a.text().cmp(&b.text()),
                };
                let cmp = if directions.get(i).is_some_and(|v| v == "descending") {
                    cmp.reverse()
                } else {
                    cmp
                };
                if !cmp.is_eq() {
                    return cmp;
                }
            }
            std::cmp::Ordering::Equal
        });
    }
    for index in order {
        let (base, extent) = geometry[index];
        let center = [(base[0] + base[2]) / 2., (base[1] + base[3]) / 2.];
        let mut result = [
            E::Number(center[0]),
            E::Number(center[1]),
            E::Number(0.),
            E::string("center"),
            E::string("middle"),
        ];
        if !(base[2] < 0. || base[3] < 0. || base[0] > size[0] || base[1] > size[1]) {
            for attempt in 0..anchors.len().max(offsets.len()) {
                budget.charge(1)?;
                let [dx, dy] = anchors[attempt.min(anchors.len() - 1)];
                let offset = offsets[attempt.min(offsets.len() - 1)];
                let diagonal = if dx != 0. && dy != 0. {
                    std::f64::consts::FRAC_1_SQRT_2
                } else {
                    1.
                };
                let sign = if offset < 0. { -1. } else { 1. };
                let x = center[0]
                    + dx * ((base[2] - base[0]) / 2. + offset * diagonal + sign * extent[0] / 2.);
                let y = center[1]
                    + dy * ((base[3] - base[1]) / 2. + offset * diagonal + sign * extent[1] / 2.);
                let b = [
                    x - extent[0] / 2.,
                    y - extent[1] / 2.,
                    x + extent[0] / 2.,
                    y + extent[1] / 2.,
                ];
                // Vega's bitmap scaler maps an empty line's NaN bounds to cell 0.
                // Keep the NaN output coordinates while retaining that collision.
                let b = if b.iter().all(|v| v.is_nan()) {
                    [-padding, -padding, 1. - padding, 1. - padding]
                } else {
                    b
                };
                let grid = if offset < 0. || (dx == 0. && dy == 0.) {
                    &mut labels
                } else {
                    &mut occupied
                };
                if !grid.collision(b, false, budget)? {
                    occupied.collision(b, true, budget)?;
                    labels.collision(b, true, budget)?;
                    if rnum(&rows[index], "angle", 0.) != 0. {
                        result = [
                            E::Number(x),
                            E::Number(y),
                            E::Number(1.),
                            E::string("center"),
                            E::string("middle"),
                        ];
                    } else {
                        result = [
                            E::Number(x - dx * sign * extent[0] / 2.),
                            E::Number(y - dy * sign * extent[1] / 2.),
                            E::Number(1.),
                            E::string(if dx * sign < 0. {
                                "right"
                            } else if dx * sign > 0. {
                                "left"
                            } else {
                                "center"
                            }),
                            E::string(if dy * sign < 0. {
                                "bottom"
                            } else if dy * sign > 0. {
                                "top"
                            } else {
                                "middle"
                            }),
                        ];
                    }
                    break;
                }
            }
        }
        for (name, value) in names.iter().zip(result) {
            rows[index].set_field(name, value, budget)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::value::field;
    fn runtime(value: Value) -> E {
        E::from_value(&value, &mut Budget::new(100_000, 1000), 0).unwrap()
    }
    use mcp_protocol_rust::json::{Limits, parse};
    fn json(s: &str) -> Value {
        parse(s.as_bytes(), Limits::default()).unwrap()
    }
    fn run(source: &str, op: &str) -> Vec<Value> {
        let Value::Array(rows) = json(source) else {
            panic!()
        };
        let mut rows = rows.into_iter().map(runtime).collect::<Vec<_>>();
        transform(
            &mut rows,
            &json(op),
            &mut RenderContext::default(),
            &mut Budget::new(100_000, 1000),
        )
        .unwrap();
        rows.into_iter()
            .map(|v| v.into_value(&mut Budget::new(100_000, 1000), 0).unwrap())
            .collect()
    }
    #[test]
    fn naive_area_and_nonarea_method_admission_match_recorded_vega() {
        let Value::Array(cases) = json(include_str!("../test/label-naive-reference.json")) else {
            panic!()
        };
        for case in cases {
            let Value::Array(input) = case.get("rows").unwrap() else {
                panic!()
            };
            let mut rows = input.iter().cloned().map(runtime).collect::<Vec<_>>();
            let original = rows.clone();
            transform(
                &mut rows,
                case.get("op").unwrap(),
                &mut RenderContext::default(),
                &mut Budget::new(100_000, 1000),
            )
            .unwrap_or_else(|error| panic!("{}: {error}", text(case.get("name").unwrap())));
            let Value::Array(expected) = case.get("expected").unwrap() else {
                panic!()
            };
            assert_eq!(rows, original, "tuple identity");
            for (row, expected) in rows.iter().zip(expected) {
                for name in ["x", "y", "opacity", "align", "baseline"] {
                    assert_eq!(
                        row.field(name)
                            .into_value(&mut Budget::new(1000, 1000), 0)
                            .unwrap(),
                        *expected.get(name).unwrap(),
                        "{} {name}",
                        text(case.get("name").unwrap())
                    );
                }
            }
        }
    }

    #[test]
    fn naive_area_outputs_keep_tuple_identity_and_bound_samples_without_a_grid() {
        let source = json(
            r#"{"text":"L","fontSize":10,"datum":{"mark":{"marktype":"group"},"bounds":{"x1":0,"y1":0,"x2":100,"y2":100},"items":[{"marktype":"area","items":[{"x":10,"y":10,"y2":20},{"x":40,"y":20,"y2":60},{"x":70,"y":5,"y2":25}]}]}}"#,
        );
        let mut setup = Budget::new(100_000, 1000);
        let mut graph = crate::expression::transport::GraphTracker::default();
        let row = graph.ingest(runtime(source), &mut setup).unwrap();
        let id = graph.tuple_id(&row);
        let base = row.field("datum");
        let mut rows = vec![row.clone()];
        let op = json(
            r#"{"size":[1000000000,1000000000],"as":["lx","ly","visible","alignment","base"]}"#,
        );
        for mut budget in [Budget::new(0, 1000), Budget::new(100_000, 2)] {
            assert!(
                transform(&mut rows, &op, &mut RenderContext::default(), &mut budget)
                    .unwrap_err()
                    .contains("limit")
            );
            assert!(row.get("visible").is_none());
        }
        transform(&mut rows, &op, &mut RenderContext::default(), &mut setup).unwrap();
        assert_eq!(rows[0], row);
        assert_eq!(graph.tuple_id(&row), id);
        assert_eq!(row.field("datum"), base);
        assert_eq!(row.field("lx"), E::Number(40.));
        assert_eq!(row.field("ly"), E::Number(40.));
        assert_eq!(row.field("visible"), E::Number(1.));
        assert_eq!(row.field("alignment"), E::string("center"));
        assert_eq!(row.field("base"), E::string("middle"));
        assert!(row.get("opacity").is_none());
        for method in ["floodfill", "reduced-search", "unknown"] {
            assert!(
                transform(
                    &mut rows,
                    &json(&format!(r#"{{"size":[100,100],"method":"{method}"}}"#)),
                    &mut RenderContext::default(),
                    &mut setup
                )
                .unwrap_err()
                .contains("area method")
            );
        }
    }

    #[test]
    fn placement_mutates_the_original_runtime_tuple() {
        let tuple = runtime(json(r#"{"text":"same object","x":50,"y":50}"#));
        let mut rows = vec![tuple.clone()];
        transform(
            &mut rows,
            &json(r#"{"size":[200,100]}"#),
            &mut RenderContext::default(),
            &mut Budget::new(100_000, 1000),
        )
        .unwrap();
        assert_eq!(tuple.field("opacity").number(), 1.);
    }

    #[test]
    fn untyped_data_anchors_labels_at_the_text_coordinates() {
        // Vega 6.5: data without scene mark metadata does not supply geometry.
        for datum in [
            r#"{"x":30,"y":40}"#,
            r#"{"bounds":{"x1":10,"y1":20,"x2":90,"y2":100}}"#,
        ] {
            let rows = run(
                &format!(r#"[{{"text":"L","fontSize":10,"x":150,"y":100,"datum":{datum}}}]"#),
                r#"{"size":[300,200],"anchor":"right","offset":2,"avoidBaseMark":false}"#,
            );
            assert_eq!(field(&rows[0], "x"), Value::Number(152.));
            assert_eq!(field(&rows[0], "y"), Value::Number(100.));
            assert_eq!(field(&rows[0], "opacity"), Value::Number(1.));
            assert_eq!(text(&field(&rows[0], "align")), "left");
            assert_eq!(text(&field(&rows[0], "baseline")), "middle");
        }
    }

    #[test]
    fn line_and_area_anchors_use_points_while_rectangles_use_bounds() {
        // Recorded Vega 6.5 outputs; reference execution is never part of tests.
        for (kind, x, y) in [("line", 32., 40.), ("area", 32., 40.), ("rect", 92., 60.)] {
            for bounds in [r#", "bounds":{"x1":10,"y1":20,"x2":90,"y2":100}"#, ""] {
                if kind == "rect" && bounds.is_empty() {
                    continue;
                }
                let rows = run(
                    &format!(
                        r#"[{{"text":"L","fontSize":10,"x":150,"y":100,"datum":{{"x":30,"y":40,"mark":{{"marktype":"{kind}"}}{bounds}}}}}]"#
                    ),
                    r#"{"size":[300,200],"anchor":"right","offset":2,"avoidBaseMark":false}"#,
                );
                assert_eq!(field(&rows[0], "x"), Value::Number(x), "{kind}{bounds}");
                assert_eq!(field(&rows[0], "y"), Value::Number(y));
                assert_eq!(field(&rows[0], "opacity"), Value::Number(1.));
                assert_eq!(text(&field(&rows[0], "align")), "left");
                assert_eq!(text(&field(&rows[0], "baseline")), "middle");
            }
        }
    }

    #[test]
    fn point_anchors_preserve_base_obstacle_extents() {
        let rows = run(
            r#"[{"text":"L","fontSize":10,"datum":{"x":30,"y":40,"mark":{"marktype":"line"},"bounds":{"x1":10,"y1":20,"x2":90,"y2":100}}}]"#,
            r#"{"size":[300,200],"anchor":"right","offset":2}"#,
        );
        assert_eq!(field(&rows[0], "opacity"), Value::Number(0.));
        assert_eq!(field(&rows[0], "x"), Value::Number(30.));
        assert_eq!(field(&rows[0], "y"), Value::Number(40.));
    }

    #[test]
    fn grouped_line_anchors_select_child_endpoints_without_group_translation() {
        // Recorded Vega 6.5: even a defined:false endpoint is selected.
        let source = r#"[{"text":"L","fontSize":10,"datum":{"x":100,"y":50,"bounds":{"x1":10,"y1":20,"x2":140,"y2":110},"mark":{"marktype":"group"},"items":[{"marktype":"line","items":[{"x":20,"y":30},{"x":80,"y":70,"defined":false}]},{"marktype":"line","items":[{"x":40,"y":50},{"x":120,"y":90}]},{"marktype":"rect","items":[{"x":0,"y":0,"width":10,"height":10}]}]}}]"#;
        for (selection, x, y) in [
            ("", 82., 70.),
            (r#", "lineAnchor":"start""#, 22., 30.),
            (r#", "markIndex":1"#, 122., 90.),
            (r#", "markIndex":1,"lineAnchor":"start""#, 42., 50.),
            (r#", "markIndex":2"#, 142., 65.),
        ] {
            let rows = run(
                source,
                &format!(
                    r#"{{"size":[300,200],"anchor":"right","offset":2,"avoidBaseMark":false{selection}}}"#
                ),
            );
            assert_eq!(field(&rows[0], "x"), Value::Number(x), "{selection}");
            assert_eq!(field(&rows[0], "y"), Value::Number(y));
            assert_eq!(field(&rows[0], "opacity"), Value::Number(1.));
            assert_eq!(text(&field(&rows[0], "align")), "left");
            assert_eq!(text(&field(&rows[0], "baseline")), "middle");
            assert_eq!(
                field(&rows[0], "datum.items[1].items[0].x"),
                Value::Number(40.)
            );
        }
        // Preserve the existing obstacle extent independently of the endpoint.
        let rows = run(source, r#"{"size":[300,200],"anchor":"right","offset":2}"#);
        assert_eq!(field(&rows[0], "opacity"), Value::Number(0.));
        assert_eq!(field(&rows[0], "x"), Value::Number(80.));
        assert_eq!(field(&rows[0], "y"), Value::Number(70.));
    }

    #[test]
    fn empty_group_lines_retain_nan_positions_and_collide_at_the_bitmap_origin() {
        let source = r#"{"text":"L","fontSize":10,"datum":{"mark":{"marktype":"group"},"items":[{"marktype":"line","items":[]}]}}"#;
        let mut rows = vec![runtime(json(source)), runtime(json(source))];
        transform(
            &mut rows,
            &json(r#"{"size":[300,200],"anchor":"right","offset":2,"avoidBaseMark":false}"#),
            &mut RenderContext::default(),
            &mut Budget::new(100_000, 1000),
        )
        .unwrap();
        for row in &rows {
            assert!(row.field("x").number().is_nan());
            assert!(row.field("y").number().is_nan());
            assert_eq!(row.field("baseline").text(), "middle");
        }
        assert_eq!(rows[0].field("opacity").number(), 1.);
        assert_eq!(rows[0].field("align").text(), "left");
        assert_eq!(rows[1].field("opacity").number(), 0.);
        assert_eq!(rows[1].field("align").text(), "center");
    }

    #[test]
    fn group_mark_selection_rejects_missing_children_but_does_not_apply_to_points() {
        for index in [-1., 0.5, 1.] {
            let mut rows = vec![runtime(json(
                r#"{"text":"L","datum":{"mark":{"marktype":"group"},"items":[{"marktype":"line","items":[{"x":20,"y":30}]}]}}"#,
            ))];
            assert!(
                transform(
                    &mut rows,
                    &json(&format!(
                        r#"{{"size":[300,200],"markIndex":{index},"avoidBaseMark":false}}"#
                    )),
                    &mut RenderContext::default(),
                    &mut Budget::new(100_000, 1000),
                )
                .is_err()
            );
        }
        let rows = run(
            r#"[{"text":"L","fontSize":10,"x":20,"y":30}]"#,
            r#"{"size":[300,200],"anchor":"right","offset":2,"markIndex":9,"avoidBaseMark":false}"#,
        );
        assert_eq!(field(&rows[0], "x"), Value::Number(22.));
        assert_eq!(field(&rows[0], "y"), Value::Number(30.));
    }

    #[test]
    fn places_labels_at_available_anchors_and_hides_collisions() {
        let rows = run(
            r#"[{"text":"same","fontSize":10,"datum":{"x":50,"y":50,"size":16,"shape":"square","mark":{"marktype":"symbol"},"bounds":{"x1":48,"y1":48,"x2":52,"y2":52}}},{"text":"same","fontSize":10,"datum":{"x":50,"y":50,"size":16,"shape":"square","mark":{"marktype":"symbol"},"bounds":{"x1":48,"y1":48,"x2":52,"y2":52}}},{"text":"same","fontSize":10,"datum":{"x":50,"y":50,"size":16,"shape":"square","mark":{"marktype":"symbol"},"bounds":{"x1":48,"y1":48,"x2":52,"y2":52}}}]"#,
            r#"{"size":[100,100],"anchor":["top","bottom"],"offset":[2]}"#,
        );
        assert_eq!(field(&rows[0], "opacity"), Value::Number(1.));
        assert_eq!(field(&rows[0], "y"), Value::Number(46.));
        assert_eq!(text(&field(&rows[0], "baseline")), "bottom");
        assert_eq!(field(&rows[1], "y"), Value::Number(54.));
        assert_eq!(field(&rows[2], "opacity"), Value::Number(0.));
        assert_eq!(field(&rows[2], "x"), Value::Number(50.));
    }
    #[test]
    fn sort_priority_aliases_and_padding_affect_placement_without_reordering_rows() {
        let rows = run(
            r#"[{"text":"low","x":10,"y":10,"priority":1},{"text":"high","x":10,"y":10,"priority":2}]"#,
            r#"{"size":[20,20],"padding":20,"anchor":"left","sort":{"field":"priority","order":"descending"},"as":["lx","ly","visible","alignment","base"]}"#,
        );
        assert_eq!(field(&rows[0], "visible"), Value::Number(0.));
        assert_eq!(field(&rows[1], "visible"), Value::Number(1.));
        assert_eq!(text(&field(&rows[1], "alignment")), "right");
    }
    #[test]
    fn avoids_named_line_geometry_and_obeys_budget() {
        let mut context = RenderContext::default();
        context.datasets.insert(
            "line".into(),
            vec![
                runtime(json(r#"{"x":0,"y":43,"mark":{"marktype":"line"}}"#)),
                runtime(json(r#"{"x":100,"y":43,"mark":{"marktype":"line"}}"#)),
            ],
        );
        let mut rows = vec![runtime(json(
            r#"{"text":"point","fontSize":10,"datum":{"x":50,"y":50,"size":16,"shape":"square","mark":{"marktype":"symbol"},"bounds":{"x1":48,"y1":48,"x2":52,"y2":52}}}"#,
        ))];
        let op = json(r#"{"size":[100,100],"avoidMarks":["line"],"anchor":["top","bottom"]}"#);
        transform(
            &mut rows,
            &op,
            &mut context,
            &mut Budget::new(100_000, 1000),
        )
        .unwrap();
        assert_eq!(rows[0].field("baseline").text(), "top");
        assert!(
            transform(&mut rows, &op, &mut context, &mut Budget::new(2, 1000))
                .unwrap_err()
                .contains("limit")
        );
    }
    #[test]
    fn rejects_unknown_options_and_anchors() {
        let mut rows = vec![runtime(json(r#"{"text":"x","x":1,"y":1}"#))];
        for op in [
            r#"{"size":[100,100],"mystery":true}"#,
            r#"{"size":[100,100],"anchor":"sideways"}"#,
        ] {
            assert!(
                transform(
                    &mut rows,
                    &json(op),
                    &mut RenderContext::default(),
                    &mut Budget::new(100_000, 1000)
                )
                .is_err()
            );
        }
    }
}
