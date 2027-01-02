use super::*;
#[path = "data_force.rs"]
pub(crate) mod force;
#[path = "data_wordcloud.rs"]
pub(super) mod wordcloud;
pub(super) fn dotbin(
    rows: &mut [R],
    op: &Value,
    context: &mut RenderContext,
    budget: &mut Budget,
) -> Result<()> {
    let name = text(get(op, "field"));
    let groupby = names(get(op, "groupby"));
    let output = op.get("as").map(text).unwrap_or("bin".into());
    let mut domain = [f64::INFINITY, f64::NEG_INFINITY];
    for row in rows.iter() {
        let v = row.field(&name);
        if !matches!(v, R::Null | R::Undefined) {
            let v = v.number();
            if !v.is_nan() {
                domain[0] = domain[0].min(v);
                domain[1] = domain[1].max(v);
            }
        }
    }
    let mut step = op.get("step").map(number).unwrap_or(0.);
    if step == 0. {
        step = (domain[1] - domain[0]) / 30.;
    }
    if step < 0. || !step.is_finite() {
        return Err("Dotbin step must be finite and nonnegative".into());
    }
    let mut domain = [f64::INFINITY, f64::NEG_INFINITY];
    for (_, mut indices) in groups(rows, &groupby, budget)? {
        budget.charge(
            indices
                .len()
                .saturating_mul((indices.len() + 1).ilog2() as usize + 3),
        )?;
        indices.sort_by(|&a, &b| {
            rows[a]
                .field(&name)
                .number()
                .partial_cmp(&rows[b].field(&name).number())
                .unwrap_or(Ordering::Equal)
        });
        let mut values = indices
            .iter()
            .map(|&i| rows[i].field(&name).number())
            .collect::<Vec<_>>();
        let mut begin = 0;
        while begin < values.len() {
            let first = values[begin];
            let mut end = begin + 1;
            while end < values.len() && values[end] < first + step {
                end += 1;
            }
            let center = (first + values[end - 1]) / 2.;
            values[begin..end].fill(center);
            begin = end;
        }
        if truthy(get(op, "smooth")) && !values.is_empty() {
            let mut left = 0;
            let mut boundary = 1;
            while boundary < values.len() && values[boundary] == values[left] {
                boundary += 1;
            }
            while boundary < values.len() {
                let mut end = boundary + 1;
                while end < values.len() && values[end] == values[boundary] {
                    end += 1;
                }
                if values[boundary] - values[boundary - 1] < step * 1.25 {
                    let middle = (left + end) / 2;
                    let a = values[boundary - 1];
                    let b = values[boundary];
                    if middle < boundary {
                        values[middle..boundary].fill(b)
                    } else {
                        values[boundary..middle].fill(a)
                    }
                }
                left = boundary;
                boundary = end;
            }
        }
        for (i, v) in indices.into_iter().zip(values) {
            domain[0] = domain[0].min(v);
            domain[1] = domain[1].max(v);
            rows[i].set_field(&output, R::Number(v), budget)?;
        }
    }
    if let Some(Value::String(_)) = op.get("signal") {
        context.signals.insert(
            text(get(op, "signal")),
            R::object([
                ("start".into(), R::Number(domain[0])),
                ("stop".into(), R::Number(domain[1])),
                ("step".into(), R::Number(step)),
            ]),
        );
    }
    Ok(())
}
