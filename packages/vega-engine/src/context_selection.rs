use crate::{Budget, expression::RuntimeValue as R};

fn compare(a: &R, b: &R, budget: &mut Budget) -> Result<Option<std::cmp::Ordering>, String> {
    a.coercion_work(budget)?;
    b.coercion_work(budget)?;
    Ok(match (a, b) {
        (R::String(a), R::String(b)) => Some(a.cmp(b)),
        _ => a.number().partial_cmp(&b.number()),
    })
}

fn point(datum: &R, entry: &R, budget: &mut Budget) -> Result<bool, String> {
    let fields = property(entry, "fields", budget)?;
    let mut values = property(entry, "values", budget)?;
    let fields = array(&fields, budget)?;
    for (i, field) in fields.iter().enumerate() {
        let getter = R::selection_getter(field, budget)?;
        let mut dval = getter.invoke(std::slice::from_ref(datum), budget)?;
        if matches!(dval, R::Date(_)) {
            dval = R::Number(dval.number());
        }
        let mut value = property(&values, &i.to_string(), budget)?;
        if matches!(value, R::Date(_)) {
            value = R::Number(value.number());
            values.set_field(&i.to_string(), value.clone(), budget)?;
        } else if matches!(value, R::Array(_))
            && matches!(property(&value, "0", budget)?, R::Date(_))
        {
            let source = array(&value, budget)?;
            let R::Array(original) = &value else {
                unreachable!()
            };
            let holes = {
                let original = original.borrow();
                budget.charge(original.holes.len())?;
                original.holes.clone()
            };
            let mut converted = Vec::with_capacity(source.len());
            for (i, item) in source.into_iter().enumerate() {
                if holes.contains(&i) {
                    converted.push(R::Undefined);
                    continue;
                }
                item.coercion_work(budget)?;
                converted.push(
                    if matches!(item, R::Null | R::Undefined)
                        || matches!(&item,R::String(s) if s.is_empty())
                    {
                        R::Null
                    } else {
                        R::Number(item.number())
                    },
                );
            }
            value = R::array(converted);
            if let R::Array(converted) = &value {
                converted.borrow_mut().holes = holes;
            }
            values.set_field(&i.to_string(), value.clone(), budget)?;
        }
        let kind = match property(field, "type", budget)? {
            R::String(kind) => {
                budget.charge(kind.len())?;
                String::from_utf16_lossy(&kind)
            }
            _ => String::new(),
        };
        let matched = match kind.as_str() {
            "E" | "E-ONE" => {
                if matches!(value, R::Array(_)) {
                    let members = array(&value, budget)?;
                    budget.charge(members.len())?;
                    members.iter().any(|v| {
                        if kind == "E" {
                            same(v, &dval, false)
                        } else {
                            *v == dval
                        }
                    })
                } else {
                    kind == "E" && value == dval
                }
            }
            "R" | "R-E" | "R-LE" | "R-RE" => {
                if matches!(value, R::Null | R::Undefined) {
                    return Err("Cannot read selection range of null or undefined".into());
                }
                let mut a = property(&value, "0", budget)?;
                let length = property(&value, "length", budget)?;
                length.coercion_work(budget)?;
                let mut b = property(&value, &(length.number() - 1.).to_string(), budget)?;
                if compare(&a, &b, budget)?.is_some_and(|c| c.is_gt()) {
                    std::mem::swap(&mut a, &mut b);
                }
                let left = compare(&a, &dval, budget)?;
                let right = compare(&dval, &b, budget)?;
                left.is_some_and(|c| {
                    c.is_lt() || (c.is_eq() && !matches!(kind.as_str(), "R-E" | "R-LE"))
                }) && right.is_some_and(|c| {
                    c.is_lt() || (c.is_eq() && !matches!(kind.as_str(), "R-E" | "R-RE"))
                })
            }
            "E-LT" => !compare(&dval, &value, budget)?.is_some_and(|c| c.is_ge()),
            "E-LTE" => !compare(&dval, &value, budget)?.is_some_and(|c| c.is_gt()),
            "E-GT" => !compare(&dval, &value, budget)?.is_some_and(|c| c.is_le()),
            "E-GTE" => !compare(&dval, &value, budget)?.is_some_and(|c| c.is_lt()),
            "E-VALID" => {
                dval.coercion_work(budget)?;
                !matches!(dval, R::Null) && !dval.number().is_nan()
            }
            _ => true,
        };
        if !matched {
            return Ok(false);
        }
    }
    Ok(true)
}

pub(super) fn test(
    rows: &[R],
    datum: &R,
    intersect: bool,
    indexed: bool,
    ids: bool,
    budget: &mut Budget,
) -> Result<R, String> {
    let mut units = Vec::<(String, usize)>::new();
    if indexed && intersect {
        for row in rows {
            let unit = property(row, "unit", budget)?;
            unit.coercion_work(budget)?;
            *group(&mut units, &unit.text(), budget)? += 1;
        }
    }
    if ids {
        let value = property(datum, "_vgsid_", budget)?;
        if matches!(value, R::Null | R::Undefined) || compare(&value, &value, budget)?.is_none() {
            return Ok(R::Bool(false));
        }
        let bisect = |right: bool, budget: &mut Budget| -> Result<usize, String> {
            let (mut lo, mut hi) = (0, rows.len());
            while lo < hi {
                budget.charge(1)?;
                let mid = lo + (hi - lo) / 2;
                let key = property(&rows[mid], "_vgsid_", budget)?;
                let cmp = compare(&key, &value, budget)?;
                if cmp.is_some_and(|c| c.is_lt() || (right && c.is_eq())) {
                    lo = mid + 1;
                } else {
                    hi = mid;
                }
            }
            Ok(lo)
        };
        let index = bisect(false, budget)?;
        if index == rows.len() || property(&rows[index], "_vgsid_", budget)? != value {
            return Ok(R::Bool(false));
        }
        return Ok(R::Bool(
            !indexed
                || !intersect
                || units.len() <= 1
                || bisect(true, budget)? - index >= units.len(),
        ));
    }
    let mut misses = Vec::<(String, i64)>::new();
    for row in rows {
        budget.charge(1)?;
        if indexed && intersect {
            let unit = property(row, "unit", budget)?;
            unit.coercion_work(budget)?;
            let unit = unit.text();
            let count = group(&mut misses, &unit, budget)?;
            if *count == -1 {
                continue;
            }
            let matched = point(datum, row, budget)?;
            *count = if matched { -1 } else { *count + 1 };
            budget.charge(units.len())?;
            if matched && units.len() == 1 {
                return Ok(R::Bool(true));
            }
            if !matched
                && units
                    .iter()
                    .find(|(name, _)| *name == unit)
                    .is_some_and(|(_, total)| *total == *count as usize)
            {
                return Ok(R::Bool(false));
            }
        } else {
            let matched = point(datum, row, budget)?;
            if intersect != matched {
                return Ok(R::Bool(matched));
            }
        }
    }
    Ok(if rows.is_empty() {
        R::Number(0.)
    } else {
        R::Bool(intersect)
    })
}

pub(super) fn tuples(items: &R, base: &R, budget: &mut Budget) -> Result<R, String> {
    let R::Array(items) = items else {
        return Err("First argument to selectionTuples must be an array.".into());
    };
    if !matches!(
        base,
        R::Object(_) | R::Array(_) | R::Date(_) | R::Regex(_) | R::Set(_) | R::Color(_)
    ) {
        return Err("Second argument to selectionTuples must be an object.".into());
    }
    let fields = property(base, "fields", budget)?;
    if fields.truthy() && !matches!(fields, R::Array(_)) {
        return Err("Selection base fields must be an array.".into());
    }
    let items = items.borrow();
    budget.items(items.values.len())?;
    budget.charge(items.values.len())?;
    let mut output = Vec::with_capacity(items.values.len());
    for (i, item) in items.values.iter().enumerate() {
        if items.holes.contains(&i) {
            output.push(R::Undefined);
            continue;
        }
        let datum = property(item, "datum", budget)?;
        let mut tuple = if fields.truthy() {
            let R::Array(fields) = &fields else {
                unreachable!()
            };
            let fields = fields.borrow();
            budget.items(fields.values.len())?;
            budget.charge(fields.values.len())?;
            let mut values = Vec::with_capacity(fields.values.len());
            for (i, field) in fields.values.iter().enumerate() {
                values.push(if fields.holes.contains(&i) {
                    R::Undefined
                } else {
                    R::selection_getter(field, budget)?
                        .invoke(std::slice::from_ref(&datum), budget)?
                });
            }
            let values = R::array(values);
            if let R::Array(values) = &values {
                values.borrow_mut().holes = fields.holes.clone();
            }
            R::object([("values".into(), values)])
        } else {
            if matches!(datum, R::Null | R::Undefined) {
                return Err("Cannot read selection ID of null or undefined".into());
            }
            R::object([("_vgsid_".into(), property(&datum, "_vgsid_", budget)?)])
        };
        for (key, value) in base.enumerable_fields(budget)? {
            tuple.set_field(&String::from_utf16_lossy(&key), value, budget)?;
        }
        output.push(tuple);
    }
    let output = R::array(output);
    if let R::Array(output) = &output {
        output.borrow_mut().holes = items.holes.clone();
    }
    Ok(output)
}

#[derive(Default)]
struct Field {
    kind: String,
    units: Vec<(String, Vec<R>)>,
}

fn property(value: &R, key: &str, budget: &mut Budget) -> Result<R, String> {
    budget.charge(key.len().saturating_add(match value {
        R::Object(fields) => fields.borrow().len(),
        R::Array(values) => values.borrow().fields.len(),
        R::Accessor(value) => value.fields.borrow().len(),
        R::Set(value) => value.borrow().fields.len(),
        _ => 1,
    }))?;
    Ok(value.get(key).unwrap_or(R::Undefined))
}

fn group<'a, T: Default>(
    groups: &'a mut Vec<(String, T)>,
    key: &str,
    budget: &mut Budget,
) -> Result<&'a mut T, String> {
    budget.charge(
        groups
            .len()
            .saturating_add(1)
            .saturating_mul(key.len().saturating_add(1)),
    )?;
    let index = if let Some(index) = groups.iter().position(|(name, _)| name == key) {
        index
    } else {
        budget.items(groups.len() + 1)?;
        groups.push((key.to_owned(), T::default()));
        groups.len() - 1
    };
    Ok(&mut groups[index].1)
}

fn order<T>(groups: &mut [(String, T)], budget: &mut Budget) -> Result<(), String> {
    let levels = groups.len().saturating_add(1).ilog2() as usize + 1;
    for (key, _) in groups.iter() {
        budget.charge((key.len() + 1).saturating_mul(levels))?;
    }
    // Object.keys puts canonical array-index keys before other insertion keys.
    groups.sort_by_key(|(key, _)| {
        key.parse::<u32>()
            .ok()
            .filter(|index| *index < u32::MAX && index.to_string() == *key)
            .unwrap_or(u32::MAX)
    });
    Ok(())
}

fn array(value: &R, budget: &mut Budget) -> Result<Vec<R>, String> {
    if let R::Array(values) = value {
        let values = values.borrow();
        budget.charge(values.values.len())?;
        budget.items(values.values.len())?;
        Ok(values
            .values
            .iter()
            .enumerate()
            .map(|(i, v)| {
                if values.holes.contains(&i) {
                    R::Undefined
                } else {
                    v.clone()
                }
            })
            .collect())
    } else if matches!(value, R::Null | R::Undefined) {
        Ok(vec![])
    } else {
        budget.charge(1)?;
        Ok(vec![value.clone()])
    }
}

fn same(a: &R, b: &R, ids: bool) -> bool {
    if ids && matches!(a, R::Date(_) | R::Number(_)) && matches!(b, R::Date(_) | R::Number(_)) {
        let (a, b) = (a.number(), b.number());
        return a == b || (a.is_nan() && b.is_nan());
    }
    a == b || matches!((a,b),(R::Number(a),R::Number(b)) if a.is_nan()&&b.is_nan())
}

fn less(a: &R, b: &R, budget: &mut Budget) -> Result<bool, String> {
    a.coercion_work(budget)?;
    b.coercion_work(budget)?;
    Ok(match (a, b) {
        (R::String(a), R::String(b)) => a < b,
        _ => a.number() < b.number(),
    })
}

fn merge(
    base: &mut Vec<R>,
    value: &[R],
    kind: &str,
    intersect: bool,
    budget: &mut Budget,
) -> Result<(), String> {
    budget.items(base.len().saturating_add(value.len()))?;
    budget.charge(
        base.len()
            .saturating_add(1)
            .saturating_mul(value.len().saturating_add(1)),
    )?;
    match kind {
        "E" | "I" => {
            if base.is_empty() && kind == "E" {
                *base = value.to_vec();
            } else if intersect {
                base.retain(|v| value.iter().any(|x| same(v, x, kind == "I")));
            } else {
                for v in value {
                    if !base.iter().any(|x| same(v, x, kind == "I")) {
                        base.push(v.clone());
                    }
                }
            }
        }
        "R" => {
            let number = |value: &R, budget: &mut Budget| -> Result<R, String> {
                value.coercion_work(budget)?;
                Ok(
                    if matches!(value, R::Null | R::Undefined)
                        || matches!(value,R::String(v) if v.is_empty())
                    {
                        R::Null
                    } else {
                        R::Number(value.number())
                    },
                )
            };
            let a = value.first().unwrap_or(&R::Undefined);
            let b = value.get(1).unwrap_or(&R::Undefined);
            let (mut lo, mut hi) = (number(a, budget)?, number(b, budget)?);
            if less(&hi, &lo, budget)? {
                (lo, hi) = (b.clone(), a.clone());
            }
            if base.is_empty() {
                *base = vec![lo, hi];
            } else if intersect {
                if less(&hi, &base[0], budget)? || less(&base[1], &lo, budget)? {
                    base.clear();
                } else {
                    if less(&base[0], &lo, budget)? {
                        base[0] = lo;
                    }
                    if less(&hi, &base[1], budget)? {
                        base[1] = hi;
                    }
                }
            } else {
                if less(&lo, &base[0], budget)? {
                    base[0] = lo;
                }
                if less(&base[1], &hi, budget)? {
                    base[1] = hi;
                }
            }
        }
        _ => return Err(format!("Unsupported selection field type: {kind}")),
    }
    Ok(())
}

pub(super) fn resolve(
    rows: &[R],
    op: &str,
    multi: bool,
    vl5: bool,
    budget: &mut Budget,
) -> Result<R, String> {
    let mut fields = Vec::<(String, Field)>::new();
    let mut units = Vec::<(String, Vec<R>)>::new();
    for entry in rows {
        budget.charge(1)?;
        let unit = property(entry, "unit", budget)?;
        unit.coercion_work(budget)?;
        let unit = unit.text();
        let descriptors = property(entry, "fields", budget)?;
        let values = property(entry, "values", budget)?;
        let point = if descriptors.truthy() && values.truthy() {
            let descriptors = array(&descriptors, budget)?;
            let values = array(&values, budget)?;
            let mut point = Vec::new();
            for (i, descriptor) in descriptors.iter().enumerate() {
                let name = property(descriptor, "field", budget)?;
                name.coercion_work(budget)?;
                let name = name.text();
                let kind = match property(descriptor, "type", budget)? {
                    R::String(s) => {
                        budget.charge(s.len())?;
                        String::from_utf16_lossy(&s).chars().take(1).collect()
                    }
                    _ => String::new(),
                };
                let value = values.get(i).cloned().unwrap_or(R::Undefined);
                let field = group(&mut fields, &name, budget)?;
                field.kind = kind;
                let bucket = group(&mut field.units, &unit, budget)?;
                merge(bucket, &array(&value, budget)?, &field.kind, false, budget)?;
                if multi {
                    point.push((name, value));
                }
            }
            if multi {
                order(&mut point, budget)?;
                Some(R::object(point))
            } else {
                None
            }
        } else {
            let value = property(entry, "_vgsid_", budget)?;
            let field = group(&mut fields, "_vgsid_", budget)?;
            field.kind = "I".into();
            let bucket = group(&mut field.units, &unit, budget)?;
            budget.items(bucket.len() + 1)?;
            bucket.push(value.clone());
            multi.then(|| R::object([("_vgsid_".into(), value)]))
        };
        if let Some(point) = point {
            let bucket = group(&mut units, &unit, budget)?;
            budget.items(bucket.len() + 1)?;
            bucket.push(point);
        }
    }
    order(&mut fields, budget)?;
    let ids = fields.iter().any(|(name, _)| name == "_vgsid_");
    let mut resolved = Vec::new();
    for (name, mut field) in fields {
        if name == "_vgsid_" {
            field.kind = "I".into();
        }
        order(&mut field.units, budget)?;
        let value = if ids && name != "_vgsid_" {
            R::object(
                field
                    .units
                    .into_iter()
                    .map(|(name, values)| (name, R::array(values))),
            )
        } else {
            if (field.units.len() > 1 || field.kind == "I") && !matches!(op, "union" | "intersect")
            {
                return Err(format!("Unsupported selection resolution: {op}"));
            }
            let mut iter = field.units.into_iter();
            let mut base = iter.next().map(|(_, values)| values).unwrap_or_default();
            if field.kind == "I" {
                let values = std::mem::take(&mut base);
                merge(&mut base, &values, "I", false, budget)?;
            }
            for (_, values) in iter {
                merge(&mut base, &values, &field.kind, op == "intersect", budget)?;
            }
            if field.kind == "I" {
                R::intern_set(base, budget)?
            } else {
                R::array(base)
            }
        };
        resolved.push((name, value));
    }
    if multi && !units.is_empty() {
        order(&mut units, budget)?;
        let value = if op == "union" {
            let mut all = Vec::new();
            for (_, values) in units {
                budget.items(all.len() + values.len())?;
                budget.charge(values.len())?;
                all.extend(values);
            }
            R::object([("or".into(), R::array(all))])
        } else {
            R::object([(
                "and".into(),
                R::array(
                    units
                        .into_iter()
                        .map(|(_, values)| R::object([("or".into(), R::array(values))]))
                        .collect(),
                ),
            )])
        };
        resolved.push((if vl5 { "vlPoint" } else { "vlMulti" }.into(), value));
    }
    budget.items(resolved.len())?;
    Ok(R::object(resolved))
}

#[cfg(test)]
mod tests {
    use crate::{
        Budget,
        context::RenderContext,
        expression::RuntimeValue as R,
        value::{Value, text},
    };
    #[test]
    fn date_range_coercion_preserves_holes_and_replaces_only_the_selection_array() {
        let date = |n| R::Date(std::rc::Rc::new(std::cell::Cell::new(n)));
        let range = R::array(vec![date(100.), R::Undefined, R::Undefined, date(300.)]);
        let R::Array(original) = &range else {
            unreachable!()
        };
        original.borrow_mut().holes.insert(1);
        let row = R::object([
            (
                "fields".into(),
                R::array(vec![R::object([
                    ("field".into(), R::string("x")),
                    ("type".into(), R::string("R")),
                ])]),
            ),
            ("values".into(), R::array(vec![range.clone()])),
        ]);
        let mut budget = Budget::new(10000, 1000);
        assert!(
            super::point(
                &R::object([("x".into(), R::Number(200.))]),
                &row,
                &mut budget
            )
            .unwrap()
        );
        let R::Array(converted) = row.field("values[0]") else {
            unreachable!()
        };
        assert!(!std::rc::Rc::ptr_eq(original, &converted));
        let converted = converted.borrow();
        assert!(converted.holes.contains(&1));
        assert!(!converted.holes.contains(&2));
        assert_eq!(converted.values[2], R::Null);
        assert_eq!(converted.values[0], R::Number(100.));
        assert_eq!(converted.values[3], R::Number(300.));
        assert!(matches!(original.borrow().values[0], R::Date(_)));
    }
    #[test]
    fn selection_tuples_match_recorded_mapping_overrides_and_errors() {
        fn ordered(value: &mut Value) {
            match value {
                Value::Array(values) => values.iter_mut().for_each(ordered),
                Value::Object(fields) => {
                    fields.sort_by(|a, b| a.0.cmp(&b.0));
                    fields.iter_mut().for_each(|(_, value)| ordered(value));
                }
                _ => (),
            }
        }
        let Value::Array(cases) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/selection-tuples-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        for case in cases {
            let mut budget = Budget::new(100_000, 10000);
            let items = R::from_value(case.get("items").unwrap(), &mut budget, 0).unwrap();
            let base = R::from_value(case.get("base").unwrap(), &mut budget, 0).unwrap();
            let result = super::tuples(&items, &base, &mut budget);
            if case.get("error").is_some() {
                assert!(result.is_err(), "{}", text(case.get("name").unwrap()));
            } else {
                let mut actual = result.unwrap().into_value(&mut budget, 0).unwrap();
                let mut expected = case.get("expected").unwrap().clone();
                ordered(&mut actual);
                ordered(&mut expected);
                assert_eq!(actual, expected, "{}", text(case.get("name").unwrap()));
            }
        }
    }
    #[test]
    fn selection_predicates_match_recorded_types_ranges_units_and_ids() {
        let Value::Array(cases) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/selection-test-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        for case in cases {
            let mut budget = Budget::new(1_000_000, 10000);
            let R::Array(rows) = R::from_value(case.get("rows").unwrap(), &mut budget, 0).unwrap()
            else {
                panic!()
            };
            let datum = R::from_value(case.get("datum").unwrap(), &mut budget, 0).unwrap();
            let mut context = RenderContext::default();
            context
                .datasets
                .insert("s".into(), rows.borrow().values.clone());
            context.signals.insert(
                "op".into(),
                R::from_value(case.get("op").unwrap(), &mut budget, 0).unwrap(),
            );
            if case.get("indexed") == Some(&Value::Bool(true)) {
                context
                    .compiled("vlSelectionTest('s',datum,'intersect')", &mut budget)
                    .unwrap();
            }
            let name = if case.get("id") == Some(&Value::Bool(true)) {
                "vlSelectionIdTest"
            } else {
                "vlSelectionTest"
            };
            let result = context
                .evaluate(&format!("{name}('s',datum,op)"), &datum, &mut budget)
                .unwrap_or_else(|error| panic!("{}: {error}", text(case.get("name").unwrap())))
                .into_value(&mut budget, 0)
                .unwrap();
            assert_eq!(
                &result,
                case.get("expected").unwrap(),
                "{} {} indexed={:?}",
                text(case.get("name").unwrap()),
                text(case.get("op").unwrap()),
                case.get("indexed")
            );
        }
    }
    #[test]
    fn intentional_selection_preserves_values_and_checks_budget_before_work() {
        let selected = R::object([("x".into(), R::Number(1.))]);
        let values = R::array(vec![selected.clone(), R::Number(f64::NAN)]);
        let descriptor = R::object([
            ("field".into(), R::string("a")),
            ("type".into(), R::string("E")),
        ]);
        let row = R::object([
            ("unit".into(), R::string("u")),
            ("fields".into(), R::array(vec![descriptor])),
            ("values".into(), R::array(vec![values.clone()])),
        ]);
        let result = super::resolve(
            &[row.clone(), row.clone()],
            "union",
            true,
            false,
            &mut Budget::new(10000, 1000),
        )
        .unwrap();
        assert_eq!(result.field("a[0]"), selected);
        assert!(result.field("a[1]").number().is_nan());
        assert_eq!(result.field("a.length"), R::Number(2.));
        assert_eq!(result.field("vlMulti.or[0].a"), values);
        assert!(
            super::resolve(
                std::slice::from_ref(&row),
                "union",
                true,
                false,
                &mut Budget::new(1, 1000)
            )
            .is_err()
        );
        assert_eq!(row.field("values[0]"), values);
        assert!(super::resolve(&[row], "union", true, false, &mut Budget::new(10000, 0)).is_err());
    }
    #[test]
    fn selection_resolution_matches_reference_without_mutating_store_rows() {
        let Value::Array(cases) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/selection-resolve-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        for case in cases {
            let mut budget = Budget::new(1_000_000, 10000);
            let rows = R::from_value(case.get("rows").unwrap(), &mut budget, 0).unwrap();
            let R::Array(array) = &rows else { panic!() };
            let mut ctx = RenderContext::default();
            ctx.datasets
                .insert("s".into(), array.borrow().values.clone());
            let expression = format!(
                "vlSelectionResolve('s','{}',{},true)",
                text(case.get("op").unwrap()),
                text(case.get("multi").unwrap())
            );
            let result = ctx
                .evaluate(&expression, &R::Undefined, &mut budget)
                .unwrap();
            if let Some(Value::Array(ids)) = case.get("ids") {
                assert_eq!(
                    result.field("_vgsid_.size"),
                    R::Number(ids.len() as f64),
                    "Identity selections require an InternSet"
                );
                let R::Set(set) = result.field("_vgsid_") else {
                    panic!("Identity selection is not a Set")
                };
                let set = set.borrow();
                assert!(set.intern.is_some());
                assert_eq!(
                    set.values
                        .iter()
                        .cloned()
                        .map(|v| v.into_value(&mut budget, 0).unwrap())
                        .collect::<Vec<_>>(),
                    *ids
                );
            }
            let result = result.into_value(&mut budget, 0).unwrap();
            assert_eq!(
                &result,
                case.get("expected").unwrap(),
                "{} {expression}",
                text(case.get("name").unwrap())
            );
            assert_eq!(
                &rows.into_value(&mut budget, 0).unwrap(),
                case.get("rows").unwrap()
            );
        }
    }
}
