use super::*;
pub(super) fn quantiles(rows: Vec<R>, spec: &Value, budget: &mut Budget) -> Result<Vec<R>> {
    let groupby = names(get(spec, "groupby"));
    let fieldname = text(get(spec, "field"));
    let output = as_names(spec, &["prob", "value"]);
    let probabilities = if let Value::Array(v) = get(spec, "probs") {
        v.iter().map(number).collect::<Vec<_>>()
    } else {
        let step = spec.get("step").map(number).unwrap_or(0.01);
        if !step.is_finite() || step <= 0. {
            return Err("Quantile step must be positive".into());
        }
        let count = ((1. - step / 2.) / step).ceil().max(0.) as usize;
        budget.items(count)?;
        budget.charge(count)?;
        (0..count).map(|i| step / 2. + i as f64 * step).collect()
    };
    let mut out = Vec::new();
    for (keys, indices) in groups(&rows, &groupby, budget)? {
        let mut values = indices
            .iter()
            .map(|i| (rows[*i]).field(&fieldname))
            .filter(|v| !matches!(v, R::Null | R::Undefined))
            .map(|v| v.number())
            .filter(|v| !v.is_nan())
            .collect::<Vec<_>>();
        budget.charge(
            values
                .len()
                .saturating_mul((values.len() + 1).ilog2() as usize + 1),
        )?;
        values.sort_by(f64::total_cmp);
        budget.items(out.len().saturating_add(probabilities.len()))?;
        for p in &probabilities {
            let mut row = R::object(groupby.iter().cloned().zip(keys.clone()));
            (row).set_field(output_name(&output, 0)?, R::Number(*p), budget)?;
            (row).set_field(
                output_name(&output, 1)?,
                R::Number(aggregate::quantile(&values, *p)),
                budget,
            )?;
            out.push(row)
        }
    }
    Ok(out)
}
pub(super) fn regression(rows: Vec<R>, spec: &Value, budget: &mut Budget) -> Result<Vec<R>> {
    let groupby = names(get(spec, "groupby"));
    let xname = text(get(spec, "x"));
    let yname = text(get(spec, "y"));
    let method = spec
        .get("method")
        .map(text)
        .unwrap_or_else(|| "linear".into());
    let order = match method.as_str() {
        "constant" => 0,
        "linear" | "log" | "exp" | "pow" => 1,
        "quad" => 2,
        "poly" => spec.get("order").map(number).unwrap_or(3.).max(0.) as usize,
        _ => return Err(format!("Unsupported regression method: {method}")),
    };
    if order > 16 {
        return Err("Regression order limit exceeded".into());
    }
    let output = if spec.get("as").is_some() {
        names(get(spec, "as"))
    } else {
        vec![xname.clone(), yname.clone()]
    };
    let parameters = truthy(get(spec, "params"));
    let mut out = Vec::new();
    for (keys, indices) in groups(&rows, &groupby, budget)? {
        let points = indices
            .iter()
            .filter_map(|i| {
                let x = (rows[*i]).field(&xname);
                let y = (rows[*i]).field(&yname);
                if matches!(x, R::Null | R::Undefined) || matches!(y, R::Null | R::Undefined) {
                    return None;
                }
                let (x, y) = (x.number(), y.number());
                if !x.is_finite()
                    || !y.is_finite()
                    || matches!(method.as_str(), "log" | "pow") && x <= 0.
                    || matches!(method.as_str(), "exp" | "pow") && y <= 0.
                {
                    None
                } else {
                    Some((x, y))
                }
            })
            .collect::<Vec<_>>();
        if points.len() <= order {
            continue;
        }
        let mut matrix = vec![vec![0.; order + 2]; order + 1];
        budget.charge(points.len().saturating_mul((order + 1) * (order + 2)))?;
        for (x, y) in &points {
            let tx = if method == "log" || method == "pow" {
                x.ln()
            } else {
                *x
            };
            let ty = if method == "exp" || method == "pow" {
                y.ln()
            } else {
                *y
            };
            let weight = if method == "exp" { *y } else { 1. };
            for (i, row) in matrix.iter_mut().enumerate() {
                for (j, value) in row.iter_mut().take(order + 1).enumerate() {
                    *value += weight * tx.powi((i + j) as i32)
                }
                row[order + 1] += weight * ty * tx.powi(i as i32)
            }
        }
        let mut coef = if order <= 1 {
            let mut weight = 0.;
            let mut mx = 0.;
            let mut my = 0.;
            let mut xx = 0.;
            let mut xy = 0.;
            for (x, y) in &points {
                let tx = if method == "log" || method == "pow" {
                    x.ln()
                } else {
                    *x
                };
                let ty = if method == "exp" || method == "pow" {
                    y.ln()
                } else {
                    *y
                };
                let w = if method == "exp" { *y } else { 1. };
                let next = weight + w;
                let dx = tx - mx;
                let dy = ty - my;
                mx += w * dx / next;
                my += w * dy / next;
                xx += w * dx * (tx - mx);
                xy += w * dx * (ty - my);
                weight = next;
            }
            if order == 0 {
                vec![my]
            } else {
                let slope = if xx == 0. { 0. } else { xy / xx };
                vec![my - slope * mx, slope]
            }
        } else {
            solve(matrix, budget)?
        };
        if method == "exp" || method == "pow" {
            coef[0] = coef[0].exp()
        }
        let predict = |x: f64| match method.as_str() {
            "exp" => coef[0] * (coef[1] * x).exp(),
            "pow" => coef[0] * x.powf(coef[1]),
            "log" => coef[0] + coef[1] * x.ln(),
            _ => coef.iter().rev().fold(0., |y, c| y * x + c),
        };
        let mean = points.iter().map(|(_, y)| y).sum::<f64>() / points.len() as f64;
        let error = points
            .iter()
            .map(|(x, y)| (y - predict(*x)).powi(2))
            .sum::<f64>();
        let total = points.iter().map(|(_, y)| (y - mean).powi(2)).sum::<f64>();
        let r2 = 1. - error / total;
        if parameters {
            out.push(R::object([
                ("keys".into(), R::array(keys)),
                (
                    "coef".into(),
                    R::array(coef.iter().copied().map(R::Number).collect()),
                ),
                ("rSquared".into(), R::Number(r2)),
            ]));
            continue;
        }
        let extent = if let Value::Array(v) = get(spec, "extent") {
            if v.len() != 2 {
                return Err("Regression extent must have two values".into());
            }
            [number(&v[0]), number(&v[1])]
        } else {
            [
                points.iter().map(|p| p.0).fold(f64::INFINITY, f64::min),
                points.iter().map(|p| p.0).fold(f64::NEG_INFINITY, f64::max),
            ]
        };
        let count = if order <= 1 && method != "log" && method != "exp" && method != "pow" {
            2
        } else {
            26
        };
        budget.items(out.len() + count)?;
        budget.charge(count * (order + 1))?;
        for i in 0..count {
            let x = extent[0] + (extent[1] - extent[0]) * i as f64 / (count - 1) as f64;
            let mut row = R::object(groupby.iter().cloned().zip(keys.clone()));
            (row).set_field(output_name(&output, 0)?, R::Number(x), budget)?;
            (row).set_field(output_name(&output, 1)?, R::Number(predict(x)), budget)?;
            out.push(row)
        }
    }
    Ok(out)
}
fn solve(mut a: Vec<Vec<f64>>, budget: &mut Budget) -> Result<Vec<f64>> {
    let n = a.len();
    budget.charge(n.saturating_pow(3))?;
    for column in 0..n {
        let pivot = (column..n)
            .max_by(|i, j| a[*i][column].abs().total_cmp(&a[*j][column].abs()))
            .unwrap();
        if a[pivot][column].abs() < 1e-14 {
            return Err("Regression model is singular".into());
        }
        a.swap(column, pivot);
        let divisor = a[column][column];
        for value in &mut a[column][column..=n] {
            *value /= divisor
        }
        let pivot_row = a[column].clone();
        for (i, row) in a.iter_mut().enumerate() {
            if i == column {
                continue;
            }
            let factor = row[column];
            for (value, pivot) in row[column..=n].iter_mut().zip(&pivot_row[column..=n]) {
                *value -= factor * pivot
            }
        }
    }
    Ok(a.into_iter().map(|row| row[n]).collect())
}
