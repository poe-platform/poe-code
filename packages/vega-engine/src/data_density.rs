use super::*;
#[path = "data_density_grid.rs"]
mod grid;
use crate::expression::functions::normal_cdf;
fn parameter(spec: &Value, key: &str, default: f64) -> f64 {
    spec.get(key)
        .filter(|v| !matches!(v, Value::Null))
        .map(number)
        .unwrap_or(default)
}
enum Distribution {
    Normal(f64, f64, bool),
    Uniform(f64, f64),
    Kde(Vec<f64>, f64),
    Mixture(Vec<(f64, Distribution)>),
}
impl Distribution {
    fn evaluate(&self, x: f64, cumulative: bool, budget: &mut Budget) -> Result<f64> {
        budget.charge(1)?;
        Ok(match self {
            Self::Normal(mean, stdev, log) => {
                if *log && x <= 0. {
                    0.
                } else {
                    let z = (if *log { x.ln() } else { x } - mean) / stdev;
                    if cumulative {
                        normal_cdf(z)
                    } else {
                        (-z * z / 2.).exp()
                            / stdev
                            / (2. * std::f64::consts::PI).sqrt()
                            / if *log { x } else { 1. }
                    }
                }
            }
            Self::Uniform(a, b) => {
                if cumulative {
                    if x < *a {
                        0.
                    } else if x > *b {
                        1.
                    } else {
                        (x - a) / (b - a)
                    }
                } else if x >= *a && x <= *b {
                    1. / (b - a)
                } else {
                    0.
                }
            }
            Self::Kde(values, width) => {
                budget.charge(values.len())?;
                let mut sum = 0.;
                for &value in values {
                    let z = (x - value) / width;
                    sum += if cumulative {
                        normal_cdf(z)
                    } else {
                        (-z * z / 2.).exp() / (2. * std::f64::consts::PI).sqrt()
                    };
                }
                sum / values.len() as f64 / if cumulative { 1. } else { *width }
            }
            Self::Mixture(parts) => {
                let mut sum = 0.;
                for (weight, part) in parts {
                    sum += weight * part.evaluate(x, cumulative, budget)?;
                }
                sum
            }
        })
    }
}
fn bandwidth(values: &[R], budget: &mut Budget) -> Result<f64> {
    let mut valid = values
        .iter()
        .filter(|v| !matches!(v, R::Null | R::Undefined))
        .map(R::number)
        .filter(|v| v.is_finite())
        .collect::<Vec<_>>();
    budget.charge(
        valid
            .len()
            .saturating_mul((valid.len() + 1).ilog2() as usize + 2),
    )?;
    let (mut mean, mut squares) = (0., 0.);
    for (i, &x) in valid.iter().enumerate() {
        let delta = x - mean;
        mean += delta / (i + 1) as f64;
        squares += delta * (x - mean);
    }
    let deviation = if valid.len() > 1 {
        (squares / (valid.len() - 1) as f64).sqrt()
    } else {
        f64::NAN
    };
    valid.sort_by(f64::total_cmp);
    let low = aggregate::quantile(&valid, 0.25);
    let high = aggregate::quantile(&valid, 0.75);
    let mut spread = if deviation.is_nan() {
        f64::NAN
    } else {
        deviation.min((high - low) / 1.34)
    };
    for candidate in [deviation, low.abs(), 1.] {
        if spread == 0. || spread.is_nan() {
            spread = candidate;
        }
    }
    Ok(1.06 * spread * (values.len() as f64).powf(-0.2))
}
fn kde(values: Vec<R>, width: f64, budget: &mut Budget) -> Result<Distribution> {
    let width = if width == 0. {
        bandwidth(&values, budget)?
    } else {
        width
    };
    if width < 0. || width.is_nan() {
        return Err("KDE bandwidth must be nonnegative".into());
    }
    Ok(Distribution::Kde(
        values.iter().map(R::number).collect(),
        width,
    ))
}
fn parse_distribution(
    spec: &Value,
    rows: &[R],
    context: &RenderContext,
    budget: &mut Budget,
    depth: usize,
) -> Result<Distribution> {
    budget.charge(1)?;
    if depth > 32 {
        return Err("Distribution nesting limit exceeded".into());
    }
    Ok(match text(get(spec, "function")).as_str() {
        "normal" | "lognormal" => Distribution::Normal(
            parameter(spec, "mean", 0.),
            parameter(spec, "stdev", 1.),
            text(get(spec, "function")) == "lognormal",
        ),
        "uniform" => Distribution::Uniform(parameter(spec, "min", 0.), parameter(spec, "max", 1.)),
        "kde" => {
            let literal;
            let source = match spec.get("from") {
                Some(Value::String(_)) => context
                    .data(&text(get(spec, "from")))
                    .ok_or("Unknown density data source")?,
                Some(Value::Array(values)) => {
                    literal = values
                        .iter()
                        .map(|v| R::from_value(v, budget, 0))
                        .collect::<Result<Vec<_>>>()?;
                    literal.as_slice()
                }
                None | Some(Value::Null) => rows,
                _ => return Err("Invalid density data source".into()),
            };
            budget.charge(source.len())?;
            let fieldname = text(get(spec, "field"));
            kde(
                source.iter().map(|row| row.field(&fieldname)).collect(),
                parameter(spec, "bandwidth", 0.),
                budget,
            )?
        }
        "mixture" => {
            let Value::Array(definitions) = get(spec, "distributions") else {
                return Err("Mixture distributions must be an array".into());
            };
            let weights = if let Value::Array(v) = get(spec, "weights") {
                v.as_slice()
            } else {
                &[]
            };
            let weights = (0..definitions.len())
                .map(|i| {
                    weights
                        .get(i)
                        .filter(|v| !matches!(v, Value::Null))
                        .map(number)
                        .unwrap_or(1.)
                })
                .collect::<Vec<_>>();
            let sum = weights.iter().sum::<f64>();
            let mut parts = Vec::new();
            for (def, w) in definitions.iter().zip(weights) {
                parts.push((
                    w / sum,
                    parse_distribution(def, rows, context, budget, depth + 1)?,
                ));
            }
            Distribution::Mixture(parts)
        }
        kind => return Err(format!("Unknown distribution function: {kind}")),
    })
}
fn extent(values: impl IntoIterator<Item = f64>) -> [f64; 2] {
    let mut range = [f64::INFINITY, f64::NEG_INFINITY];
    for v in values {
        if !v.is_nan() {
            range[0] = range[0].min(v);
            range[1] = range[1].max(v);
        }
    }
    range
}
fn specified_extent(spec: &Value) -> Result<Option<[f64; 2]>> {
    match spec.get("extent") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(v)) if v.len() == 2 => {
            let range = [number(&v[0]), number(&v[1])];
            if range.iter().any(|v| !v.is_finite()) {
                Err("Density extent must be finite".into())
            } else {
                Ok(Some(range))
            }
        }
        _ => Err("Density extent needs two numbers".into()),
    }
}
fn samples(
    dist: &Distribution,
    range: [f64; 2],
    spec: &Value,
    cumulative: bool,
    shared: bool,
    budget: &mut Budget,
) -> Result<Vec<[f64; 2]>> {
    let steps = parameter(spec, "steps", 0.);
    let min = if steps != 0. {
        steps
    } else {
        parameter(spec, "minsteps", 25.)
    };
    let max = if steps != 0. {
        steps
    } else {
        parameter(spec, "maxsteps", 200.)
    }
    .max(min);
    if !min.is_finite()
        || !max.is_finite()
        || min < 1.
        || max < 1.
        || min.fract() != 0.
        || max.fract() != 0.
    {
        return Err("Density sample steps must be positive integers".into());
    }
    let min = if shared { max } else { min } as usize;
    let max = max as usize;
    budget.items(min.saturating_add(1))?;
    budget.charge(min.saturating_add(1))?;
    if range.iter().any(|v| !v.is_finite()) {
        return Err("Density requires a finite data extent".into());
    }
    let span = range[1] - range[0];
    let mut output = vec![[range[0], dist.evaluate(range[0], cumulative, budget)?]];
    let mut pending = Vec::with_capacity(min);
    for i in (1..=min).rev() {
        let x = if i == min {
            range[1]
        } else {
            range[0] + i as f64 / min as f64 * span
        };
        pending.push([x, dist.evaluate(x, cumulative, budget)?]);
    }
    if min == max {
        output.extend(pending.into_iter().rev());
        return Ok(output);
    }
    let yrange = extent(std::iter::once(output[0][1]).chain(pending.iter().map(|p| p[1])));
    let sy = 1. / (yrange[1] - yrange[0]);
    let sx = 1. / span;
    while let Some(&right) = pending.last() {
        let left = *output.last().unwrap();
        let x = (left[0] + right[0]) / 2.;
        let middle = [x, dist.evaluate(x, cumulative, budget)?];
        let angle = ((right[1] - left[1]) * sy).atan2((right[0] - left[0]) * sx)
            - ((middle[1] - left[1]) * sy).atan2((middle[0] - left[0]) * sx);
        if x - left[0] >= span / max as f64
            && angle.abs() > std::f64::consts::PI / 360.
            && x != left[0]
            && x != right[0]
        {
            budget.items(pending.len().saturating_add(output.len() + 1))?;
            pending.push(middle);
        } else {
            budget.items(output.len() + 1)?;
            output.push(pending.pop().unwrap());
        }
    }
    Ok(output)
}
pub(super) fn transform(
    rows: Vec<R>,
    op: &Value,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<Vec<R>> {
    let kind = text(get(op, "type"));
    if kind == "kde2d" || kind == "isocontour" || kind == "contour" {
        return grid::transform(rows, op, context, budget);
    }
    if kind == "loess" {
        return loess(rows, op, budget);
    }
    let output = as_names(op, &["value", "density"]);
    let mut result = Vec::new();
    if kind == "density" {
        let dist = parse_distribution(get(op, "distribution"), &rows, context, budget, 0)?;
        let domain = specified_extent(op)?
            .or_else(|| {
                if let Distribution::Kde(v, _) = &dist {
                    Some(extent(v.iter().copied()))
                } else {
                    None
                }
            })
            .ok_or("Missing density extent parameter")?;
        let method = op.get("method").map(text).unwrap_or("pdf".into());
        if !matches!(method.as_str(), "pdf" | "cdf") {
            return Err("Invalid density method".into());
        }
        for p in samples(&dist, domain, op, method == "cdf", false, budget)? {
            result.push(R::object([
                (output_name(&output, 0)?.into(), R::Number(p[0])),
                (output_name(&output, 1)?.into(), R::Number(p[1])),
            ]));
        }
    } else {
        let fieldname = text(get(op, "field"));
        let groupby = names(get(op, "groupby"));
        let shared = text(get(op, "resolve")) == "shared";
        let domain = specified_extent(op)?.or_else(|| {
            shared.then(|| extent(rows.iter().map(|row| row.field(&fieldname).number())))
        });
        for (keys, indices) in groups(&rows, &groupby, budget)? {
            let values = indices
                .iter()
                .map(|&i| rows[i].field(&fieldname))
                .collect::<Vec<_>>();
            let local = domain.unwrap_or_else(|| {
                extent(
                    values
                        .iter()
                        .filter(|v| !matches!(v, R::Null | R::Undefined))
                        .map(R::number),
                )
            });
            let factor = if truthy(get(op, "counts")) {
                values.len() as f64
            } else {
                1.
            };
            let dist = kde(values, parameter(op, "bandwidth", 0.), budget)?;
            for p in samples(
                &dist,
                local,
                op,
                truthy(get(op, "cumulative")),
                shared,
                budget,
            )? {
                budget.items(result.len() + 1)?;
                let mut row = R::object(groupby.iter().cloned().zip(keys.clone()));
                row.set_field(output_name(&output, 0)?, R::Number(p[0]), budget)?;
                row.set_field(output_name(&output, 1)?, R::Number(p[1] * factor), budget)?;
                result.push(row);
            }
        }
    }
    Ok(result)
}
fn loess(rows: Vec<R>, op: &Value, budget: &mut Budget) -> Result<Vec<R>> {
    let (xname, yname) = (text(get(op, "x")), text(get(op, "y")));
    let groupby = names(get(op, "groupby"));
    let output = as_names(op, &[&xname, &yname]);
    let band = parameter(op, "bandwidth", 0.3);
    let band = if band == 0. { 0.3 } else { band };
    if !band.is_finite() || band <= 0. || band > 1. {
        return Err("Loess bandwidth must lie in (0,1]".into());
    }
    let mut result = Vec::new();
    for (keys, indices) in groups(&rows, &groupby, budget)? {
        let mut points = indices
            .iter()
            .filter_map(|&i| {
                let x = rows[i].field(&xname);
                let y = rows[i].field(&yname);
                if matches!(x, R::Null | R::Undefined) || matches!(y, R::Null | R::Undefined) {
                    None
                } else {
                    let p = [x.number(), y.number()];
                    p.iter().all(|n| !n.is_nan()).then_some(p)
                }
            })
            .collect::<Vec<_>>();
        let n = points.len();
        if n == 0 {
            continue;
        }
        budget.charge(n.saturating_mul((n + 1).ilog2() as usize + 1))?;
        points.sort_by(|a, b| a[0].total_cmp(&b[0]));
        let mut means = [0.; 2];
        for (i, p) in points.iter().enumerate() {
            for j in 0..2 {
                means[j] += (p[j] - means[j]) / (i + 1) as f64;
            }
        }
        for p in &mut points {
            p[0] -= means[0];
            p[1] -= means[1];
        }
        let neighbors = ((band * n as f64) as usize).max(2);
        let mut predicted = vec![f64::NAN; n];
        let mut residuals = vec![0.; n];
        let mut weights = vec![1.; n];
        if neighbors <= n {
            for iteration in 0..3 {
                let (mut left, mut right) = (0, neighbors - 1);
                for i in 0..n {
                    budget.charge(neighbors + 1)?;
                    let x = points[i][0];
                    let radius = (x - points[left][0]).max(points[right][0] - x);
                    let radius = if radius == 0. { 1. } else { radius };
                    let (mut w, mut sx, mut sy, mut sxy, mut sxx) = (0., 0., 0., 0., 0.);
                    for k in left..=right {
                        let z = 1. - ((x - points[k][0]).abs() / radius).powi(3);
                        let weight = z * z * z * weights[k];
                        w += weight;
                        sx += points[k][0] * weight;
                        sy += points[k][1] * weight;
                        sxy += points[k][0] * points[k][1] * weight;
                        sxx += points[k][0] * points[k][0] * weight;
                    }
                    let (mx, my) = (sx / w, sy / w);
                    let delta = sxx / w - mx * mx;
                    let slope = if delta.abs() < 1e-24 {
                        0.
                    } else {
                        (sxy / w - mx * my) / delta
                    };
                    predicted[i] = my + slope * (x - mx);
                    residuals[i] = (points[i][1] - predicted[i]).abs();
                    if i + 1 < n {
                        while right + 1 < n
                            && i + 1 > left
                            && points[right + 1][0] - points[i + 1][0]
                                <= points[i + 1][0] - points[left][0]
                        {
                            left += 1;
                            right += 1;
                        }
                    }
                }
                if iteration == 2 {
                    break;
                }
                let mut sorted = residuals.clone();
                sorted.sort_by(f64::total_cmp);
                budget.charge(n.saturating_mul((n + 1).ilog2() as usize + 1))?;
                let median = aggregate::quantile(&sorted, 0.5);
                if median.abs() < 1e-12 {
                    break;
                }
                for i in 0..n {
                    let ratio = residuals[i] / (6. * median);
                    weights[i] = if ratio >= 1. {
                        1e-12
                    } else {
                        (1. - ratio * ratio).powi(2)
                    };
                }
            }
        }
        let mut i = 0;
        while i < n {
            let x = points[i][0] + means[0];
            let (mut count, mut y) = (1, predicted[i]);
            i += 1;
            while i < n && points[i][0] + means[0] == x {
                count += 1;
                y += (predicted[i] - y) / count as f64;
                i += 1;
            }
            budget.items(result.len() + 1)?;
            let mut row = R::object(groupby.iter().cloned().zip(keys.clone()));
            row.set_field(output_name(&output, 0)?, R::Number(x), budget)?;
            row.set_field(output_name(&output, 1)?, R::Number(y + means[1]), budget)?;
            result.push(row);
        }
    }
    Ok(result)
}
#[cfg(test)]
mod tests {
    use super::*;
    pub(super) fn near(actual: &Value, expected: &Value, name: &str) {
        match (actual, expected) {
            (Value::Number(a), Value::Number(b)) => assert!(
                (a - b).abs() <= 1e-10 * b.abs().max(1.),
                "{name}: {a} != {b}"
            ),
            (Value::Array(a), Value::Array(b)) => {
                assert_eq!(a.len(), b.len(), "{name}");
                for (a, b) in a.iter().zip(b) {
                    near(a, b, name)
                }
            }
            (Value::Object(a), Value::Object(b)) => {
                assert_eq!(a.len(), b.len(), "{name}");
                for (k, v) in b {
                    near(actual.get(&String::from_utf16_lossy(k)).unwrap(), v, name)
                }
            }
            (Value::Number(a), Value::Null) if !a.is_finite() => {}
            _ => assert_eq!(actual, expected, "{name}"),
        }
    }
    #[test]
    fn statistics_match_recorded_upstream_rows() {
        let fixtures = mcp_protocol_rust::json::parse(
            include_bytes!("../test/statistics-reference.json"),
            Default::default(),
        )
        .unwrap();
        let Value::Array(fixtures) = fixtures else {
            panic!()
        };
        for fixture in fixtures {
            let Value::Array(rows) = get(&fixture, "rows").clone() else {
                panic!()
            };
            let Value::Array(ops) = get(&fixture, "transform") else {
                panic!()
            };
            let name = text(get(&fixture, "name"));
            let result = super::super::transform(
                rows.iter()
                    .map(|v| R::from_value(v, &mut Budget::new(1000000, 10000), 0).unwrap())
                    .collect(),
                ops,
                &mut RenderContext::default(),
                &mut Budget::new(1_000_000, 10000),
            )
            .unwrap_or_else(|e| panic!("{name}: {e}"));
            near(
                &R::array(result)
                    .into_value(&mut Budget::new(1000000, 10000), 0)
                    .unwrap(),
                get(&fixture, "expected"),
                &name,
            );
        }
    }
    #[test]
    fn statistical_sampling_rejects_unbounded_output_and_work() {
        for json in [
            r#"{"type":"kde","field":"x","steps":1000000000}"#,
            r#"{"type":"density","distribution":{"function":"normal"},"extent":[0,1],"steps":1000000000}"#,
        ] {
            let op = mcp_protocol_rust::json::parse(json.as_bytes(), Default::default()).unwrap();
            let rows = vec![R::object([("x".into(), R::Number(0.))])];
            assert!(
                super::super::transform(
                    rows,
                    &[op],
                    &mut RenderContext::default(),
                    &mut Budget::new(10000, 100)
                )
                .is_err()
            );
        }
    }
}
