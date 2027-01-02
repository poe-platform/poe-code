use super::*;
pub(super) fn cross(
    rows: Vec<R>,
    spec: &Value,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<Vec<R>> {
    let outputs = as_names(spec, &["a", "b"]);
    let a = output_name(&outputs, 0)?;
    let b = output_name(&outputs, 1)?;
    let expr = spec
        .get("filter")
        .map(|v| Expression::parse(&text(v), budget))
        .transpose()?;
    budget.charge(rows.len().saturating_mul(rows.len()))?;
    let mut out = Vec::new();
    for left in &rows {
        for right in &rows {
            let row = R::object([(a.into(), left.clone()), (b.into(), right.clone())]);
            if let Some(expr) = &expr
                && !(expr.evaluate_runtime(
                    &variables(context, &row, expr.dependencies()),
                    budget,
                    &|name, args, budget| context.call_runtime(name, args, budget),
                )?)
                .truthy()
            {
                continue;
            }
            budget.items(out.len() + 1)?;
            out.push(row)
        }
    }
    Ok(out)
}
pub(super) fn pivot(rows: Vec<R>, spec: &Value, budget: &mut Budget) -> Result<Vec<R>> {
    let pivot = text(get(spec, "field"));
    let value = text(get(spec, "value"));
    let groupby = names(get(spec, "groupby"));
    let op = spec.get("op").map(text).unwrap_or_else(|| "sum".into());
    let limit = spec.get("limit").map(number).unwrap_or(0.).max(0.) as usize;
    let mut columns = std::collections::BTreeMap::new();
    for row in &rows {
        budget.charge(1)?;
        let v = (row).field(&pivot);
        columns.entry(v.text()).or_insert(v);
    }
    let mut columns = columns.into_iter().collect::<Vec<_>>();
    budget.charge(
        columns
            .len()
            .saturating_mul((columns.len() + 1).ilog2() as usize + 1),
    )?;
    columns.sort_by(|a, b| compare(&a.1, &b.1));
    if limit > 0 {
        columns.truncate(limit)
    }
    let mut out = Vec::new();
    for (keys, indices) in groups(&rows, &groupby, budget)? {
        let mut row = R::object(groupby.iter().cloned().zip(keys));
        for (name, _) in &columns {
            budget.charge(indices.len())?;
            let matching = indices
                .iter()
                .filter(|i| ((rows[**i]).field(&pivot)).text() == *name)
                .copied()
                .collect::<Vec<_>>();
            let value = aggregate::value(&rows, &matching, &op, Some(&value), budget)?;
            (row).set_field(name, value, budget)?
        }
        out.push(row)
    }
    Ok(out)
}
pub(super) fn impute(mut rows: Vec<R>, spec: &Value, budget: &mut Budget) -> Result<Vec<R>> {
    let fieldname = text(get(spec, "field"));
    let keyname = text(get(spec, "key"));
    let groupby = names(get(spec, "groupby"));
    let method = spec
        .get("method")
        .map(text)
        .unwrap_or_else(|| "value".into());
    if !["value", "mean", "median", "min", "max"].contains(&method.as_str()) {
        return Err(format!("Unsupported imputation method: {method}"));
    }
    let mut domain = if let Value::Array(v) = get(spec, "keyvals") {
        v.iter()
            .map(|v| R::from_value(v, budget, 0))
            .collect::<Result<Vec<_>>>()?
    } else {
        vec![]
    };
    for row in &rows {
        budget.charge(domain.len() + 1)?;
        let value = (row).field(&keyname);
        if !domain.iter().any(|v| equal(v, &value)) {
            domain.push(value);
            budget.items(domain.len())?
        }
    }
    let groups = groups(&rows, &groupby, budget)?;
    let mut added = Vec::new();
    for (keys, indices) in groups {
        let value = if method == "value" {
            R::from_value(spec.get("value").unwrap_or(&Value::Number(0.)), budget, 0)?
        } else {
            aggregate::value(&rows, &indices, &method, Some(&fieldname), budget)?
        };
        let present = indices
            .iter()
            .map(|i| key(&[(rows[*i]).field(&keyname)]))
            .collect::<std::collections::BTreeSet<_>>();
        for k in &domain {
            budget.charge(1)?;
            if present.contains(&key(std::slice::from_ref(k))) {
                continue;
            }
            budget.items(rows.len().saturating_add(added.len()).saturating_add(1))?;
            let mut row = R::object([("_impute".into(), R::Bool(true))]);
            for (g, v) in groupby.iter().zip(&keys) {
                (row).set_field(g, v.clone(), budget)?
            }
            (row).set_field(&keyname, k.clone(), budget)?;
            (row).set_field(&fieldname, value.clone(), budget)?;
            added.push(row)
        }
    }
    rows.extend(added);
    Ok(rows)
}
pub(super) fn countpattern(rows: Vec<R>, spec: &Value, budget: &mut Budget) -> Result<Vec<R>> {
    use crate::expression::regex::Pattern;
    let fieldname = text(get(spec, "field"));
    let source = spec
        .get("pattern")
        .map(text)
        .unwrap_or_else(|| "[\\w\"]+".into());
    let pattern = Pattern::compile(&source, "g", budget)?;
    let stop = spec
        .get("stopwords")
        .map(|v| Pattern::compile(&format!("^(?:{})$", text(v)), "i", budget))
        .transpose()?;
    let case = text(get(spec, "case"));
    let output = as_names(spec, &["text", "count"]);
    let mut positions = BTreeMap::new();
    let mut counts: Vec<(Vec<u16>, usize)> = Vec::new();
    for row in &rows {
        let value = (row).field(&fieldname);
        if !matches!(value, R::String(_)) {
            continue;
        }
        let value = value.text();
        let value = match case.as_str() {
            "lower" => value.to_lowercase(),
            "upper" => value.to_uppercase(),
            _ => value,
        };
        let text = value.encode_utf16().collect::<Vec<_>>();
        let mut start = 0;
        while start <= text.len() {
            let Some(m) = pattern.find(&text, start, budget)? else {
                break;
            };
            let token = text[m.start..m.end].to_vec();
            start = m.end + usize::from(m.end == m.start);
            if let Some(stop) = &stop
                && stop.find(&token, 0, budget)?.is_some()
            {
                continue;
            }
            let index = if let Some(i) = positions.get(&token) {
                *i
            } else {
                let i = counts.len();
                positions.insert(token.clone(), i);
                budget.items(i + 1)?;
                counts.push((token, 0));
                i
            };
            counts[index].1 += 1
        }
    }
    counts
        .into_iter()
        .map(|(word, count)| {
            Ok(R::object([
                (output_name(&output, 0)?.into(), R::String(word)),
                (output_name(&output, 1)?.into(), R::Number(count as f64)),
            ]))
        })
        .collect()
}
