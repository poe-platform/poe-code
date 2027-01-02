use super::*;
pub(super) fn voronoi(rows: &mut [R], op: &Value, budget: &mut Budget) -> Result<()> {
    let x = text(get(op, "x"));
    let y = text(get(op, "y"));
    let output = op.get("as").map(text).unwrap_or("path".into());
    let extent = if let Some(Value::Array(size)) = op.get("size") {
        if size.len() != 2 {
            return Err("Voronoi size requires two numbers".into());
        }
        [0., 0., number(&size[0]), number(&size[1])]
    } else if let Some(Value::Array(extent)) = op.get("extent") {
        if extent.len() != 2 {
            return Err("Voronoi extent requires two points".into());
        }
        [
            number(&field(&extent[0], "0")),
            number(&field(&extent[0], "1")),
            number(&field(&extent[1], "0")),
            number(&field(&extent[1], "1")),
        ]
    } else {
        [-1e5, -1e5, 1e5, 1e5]
    };
    if extent.iter().any(|v| !v.is_finite()) || extent[0] > extent[2] || extent[1] > extent[3] {
        return Err("Invalid Voronoi extent".into());
    }
    let sites = rows
        .iter()
        .map(|r| [((r).field(&x)).number(), ((r).field(&y)).number()])
        .collect::<Vec<_>>();
    let mut seen = std::collections::BTreeSet::new();
    for (i, row) in rows.iter_mut().enumerate() {
        let site = sites[i];
        let key = site.map(|v| if v == 0. { 0 } else { v.to_bits() });
        if site.iter().any(|v| !v.is_finite()) || !seen.insert(key) {
            (row).set_field(&output, R::Null, budget)?;
            continue;
        }
        let mut polygon = vec![
            [extent[2], extent[1]],
            [extent[2], extent[3]],
            [extent[0], extent[3]],
            [extent[0], extent[1]],
        ];
        for (j, other) in sites.iter().enumerate() {
            budget.charge(polygon.len() + 1)?;
            if i == j || *other == site || other.iter().any(|v| !v.is_finite()) {
                continue;
            }
            let dx = other[0] - site[0];
            let dy = other[1] - site[1];
            let middle = [(other[0] + site[0]) / 2., (other[1] + site[1]) / 2.];
            let distance = |p: [f64; 2]| (p[0] - middle[0]) * dx + (p[1] - middle[1]) * dy;
            let input = std::mem::take(&mut polygon);
            if input.is_empty() {
                break;
            }
            let mut a = input[input.len() - 1];
            for b in input {
                let da = distance(a);
                let db = distance(b);
                if (da <= 0.) != (db <= 0.) {
                    let t = da / (da - db);
                    polygon.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
                }
                if db <= 0. {
                    polygon.push(b);
                }
                a = b;
            }
            budget.items(polygon.len())?;
        }
        polygon.dedup_by(|a, b| (a[0] - b[0]).abs() < 1e-12 && (a[1] - b[1]).abs() < 1e-12);
        if polygon.len() < 3 {
            (row).set_field(&output, R::Null, budget)?;
            continue;
        }
        let mut path = String::new();
        for (j, p) in polygon.iter().enumerate() {
            path.push(if j == 0 { 'M' } else { 'L' });
            path.push_str(&format!("{},{}", p[0], p[1]));
        }
        path.push('Z');
        budget.charge(path.len())?;
        (row).set_field(&output, R::string(&path), budget)?;
    }
    Ok(())
}
pub(super) fn crossfilter(
    rows: &mut [R],
    op: &Value,
    context: &mut RenderContext,
    budget: &mut Budget,
) -> Result<()> {
    let fields = names(get(op, "fields"));
    let Value::Array(query) = get(op, "query") else {
        return Err("Crossfilter requires an array of ranges".into());
    };
    if fields.len() != query.len() || fields.len() > 32 {
        return Err("Crossfilter requires matching fields/ranges, at most 32 dimensions".into());
    }
    for range in query {
        if !matches!(range,Value::Array(v)if v.len()==2) {
            return Err("Crossfilter range requires two bounds".into());
        }
    }
    for (i, row) in rows.iter_mut().enumerate() {
        budget.charge(1)?;
        (row).set_field("_index", R::Number(i as f64), budget)?;
    }
    if let Some(signal) = op.get("signal") {
        context.signals.insert(
            text(signal),
            R::object([
                ("type".into(), R::string("crossfilter")),
                (
                    "fields".into(),
                    R::from_value(get(op, "fields"), budget, 0)?,
                ),
                ("query".into(), R::from_value(get(op, "query"), budget, 0)?),
            ]),
        );
    }
    Ok(())
}
pub(super) fn resolvefilter(rows: Vec<R>, op: &Value, budget: &mut Budget) -> Result<Vec<R>> {
    let filter = get(op, "filter");
    if text(get(filter, "type")) != "crossfilter" {
        return Err("Resolvefilter requires a Crossfilter result".into());
    }
    let fields = names(get(filter, "fields"));
    let Value::Array(query) = get(filter, "query") else {
        return Err("Invalid Crossfilter ranges".into());
    };
    if fields.len() != query.len() || fields.len() > 32 {
        return Err("Invalid Crossfilter dimensions".into());
    }
    let ignore = number(get(op, "ignore")) as u32;
    let mut out = Vec::new();
    for row in rows {
        let mut pass = true;
        for (i, fieldname) in fields.iter().enumerate() {
            budget.charge(1)?;
            if ignore & (1u32 << i) != 0 {
                continue;
            }
            let Value::Array(range) = &query[i] else {
                return Err("Invalid Crossfilter range".into());
            };
            if range.len() != 2 {
                return Err("Invalid Crossfilter range".into());
            }
            let value = ((row).field(fieldname)).number();
            if !(value >= number(&range[0]) && value < number(&range[1])) {
                pass = false;
                break;
            }
        }
        if pass {
            out.push(row);
        }
    }
    Ok(out)
}
