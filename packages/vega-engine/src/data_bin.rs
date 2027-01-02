use super::*;
#[derive(Clone, Debug)]
pub(crate) struct State {
    definition: Value,
    slots: BTreeMap<Vec<usize>, R>,
    accessor: R,
    field: Rc<fields::Metadata>,
    inputs: std::collections::BTreeSet<u64>,
}
pub(super) fn apply(
    rows: &mut [R],
    source: &Value,
    index: usize,
    context: &mut RenderContext,
    budget: &mut Budget,
    pulse: &mut Pulse,
) -> Result<R> {
    let key = format!("{}:bin:{}:{index}", context.scope, context.active_dataset);
    let field = fields::resolve(
        source.get("field").ok_or("Bin requires a field")?,
        context,
        budget,
    )?;
    let mut slots = BTreeMap::new();
    let op = resolve_parameter(source, &mut Vec::new(), &mut slots, context, budget)?;
    let states = context.bin_states.borrow();
    let previous = states.get(&key);
    if let Some(state) = previous {
        budget.charge(state.inputs.len() + state.slots.len())?;
    }
    let changed = previous.as_ref().is_none_or(|state| {
        state.definition != *source || state.slots != slots || !Rc::ptr_eq(&state.field, &field)
    });
    let accessor = if changed {
        parameters(&op, &field, budget)?
    } else {
        previous.as_ref().unwrap().accessor.clone()
    };
    let field_changed = if let Some(names) = field.fields.as_array() {
        budget.charge(names.len())?;
        let mut changed = false;
        for name in names.iter() {
            name.coercion_work(budget)?;
            changed |= pulse.fields.contains(&name.text());
        }
        changed
    } else {
        false
    };
    budget.items(rows.len())?;
    let mut inputs = std::collections::BTreeSet::new();
    let mut selected = Vec::with_capacity(rows.len());
    for row in rows.iter() {
        let (identity, tuple_id) = {
            let mut graph = context.graph.borrow_mut();
            (
                graph.stable_id(row, budget)?,
                graph.tuple_id(row).ok_or("Bin input must be ingested")?,
            )
        };
        let added = previous
            .as_ref()
            .is_none_or(|state| !state.inputs.contains(&identity))
            || pulse.added.contains(&tuple_id);
        inputs.insert(identity);
        let process = added || changed || field_changed && pulse.modified.contains(&tuple_id);
        selected.push(process);
        if process && !added {
            pulse.modified.insert(tuple_id);
        }
    }
    write_bins(
        rows.iter_mut()
            .zip(selected)
            .filter_map(|(row, selected)| selected.then_some(row)),
        &op,
        &accessor,
        budget,
    )?;
    let mut output = as_names(&op, &["bin0", "bin1"]);
    if matches!(get(&op, "interval"), Value::Bool(false)) {
        output.truncate(1);
    }
    pulse.fields.extend(output);
    budget.items(states.len() + usize::from(previous.is_none()))?;
    drop(states);
    context.bin_states.borrow_mut().insert(
        key,
        State {
            definition: source.clone(),
            slots,
            accessor: accessor.clone(),
            field,
            inputs,
        },
    );
    Ok(accessor)
}
fn resolve_parameter(
    value: &Value,
    path: &mut Vec<usize>,
    slots: &mut BTreeMap<Vec<usize>, R>,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<Value> {
    budget.charge(1)?;
    if path.len() > 128 {
        return Err("Transform parameter nesting limit exceeded".into());
    }
    if value.get("type").is_none()
        && let Some(source) = value.get("signal")
    {
        let source = text(source);
        budget.charge(source.len() + path.len())?;
        // Signal references retain their actual value; computed parameters retain
        // the cached expression result until its dependencies cause reevaluation.
        let runtime = if let Some(value) = context.signals.get(&source) {
            value.clone()
        } else {
            crate::prepare::evaluate_cached(
                &source,
                format!("{}:bin-parameter:{source}", context.scope),
                None,
                context,
                budget,
            )?
        };
        budget.items(slots.len() + 1)?;
        slots.insert(path.clone(), runtime.clone());
        return runtime.into_value(budget, 0);
    }
    Ok(match value {
        Value::Array(values) => {
            budget.items(values.len())?;
            let mut output = Vec::with_capacity(values.len());
            for (index, value) in values.iter().enumerate() {
                path.push(index);
                output.push(resolve_parameter(value, path, slots, context, budget)?);
                path.pop();
            }
            Value::Array(output)
        }
        Value::Object(fields) => {
            budget.items(fields.len())?;
            let mut output = Vec::with_capacity(fields.len());
            for (index, (key, value)) in fields.iter().enumerate() {
                budget.charge(key.len())?;
                if path.is_empty() && key.iter().copied().eq("field".encode_utf16()) {
                    output.push((key.clone(), value.clone()));
                    continue;
                }
                path.push(index);
                output.push((
                    key.clone(),
                    resolve_parameter(value, path, slots, context, budget)?,
                ));
                path.pop();
            }
            Value::Object(output)
        }
        Value::String(value) => {
            budget.charge(value.len())?;
            Value::String(value.clone())
        }
        _ => value.clone(),
    })
}
#[cfg(test)]
fn transform(rows: &mut [R], op: &Value, budget: &mut Budget) -> Result<R> {
    let context = RenderContext::default();
    let field = fields::resolve(
        op.get("field").ok_or("Bin requires a field")?,
        &context,
        budget,
    )?;
    let accessor = parameters(op, &field, budget)?;
    write_bins(rows, op, &accessor, budget)?;
    Ok(accessor)
}
fn parameters(op: &Value, field: &fields::Metadata, budget: &mut Budget) -> Result<R> {
    let fieldname = field.path.clone();
    let Value::Array(values) = get(op, "extent") else {
        return Err("Bin requires an extent".into());
    };
    if values.len() != 2 {
        return Err("Bin requires a finite two-value extent".into());
    }
    let extent = [number(&values[0]), number(&values[1])];
    if !extent.iter().all(|n| n.is_finite()) {
        return Err("Bin requires a finite two-value extent".into());
    }
    // Zero-valued tuning options use the grammar's defaults.
    let option = |name: &str, fallback: f64| {
        op.get(name)
            .map(number)
            .filter(|value| *value != 0. && !value.is_nan())
            .unwrap_or(fallback)
    };
    let maxbins = option("maxbins", 20.);
    let base = option("base", 10.);
    let width = extent[1] - extent[0];
    let natural_span = if width != 0. {
        width
    } else if extent[0] != 0. {
        extent[0].abs()
    } else {
        1.
    };
    let span = option("span", natural_span);
    if !maxbins.is_finite()
        || maxbins <= 0.
        || !base.is_finite()
        || base <= 1.
        || !span.is_finite()
        || span <= 0.
    {
        return Err("Bin requires positive finite span/maxbins and base greater than one".into());
    }
    let authored = option("step", 0.);
    let step = if authored != 0. {
        authored
    } else if let Value::Array(steps) = get(op, "steps") {
        if steps.is_empty() {
            return Err("Bin steps must not be empty".into());
        }
        budget.items(steps.len())?;
        let target = span / maxbins;
        let mut index = 0;
        while index < steps.len() && number(&steps[index]) < target {
            budget.charge(1)?;
            index += 1;
        }
        number(&steps[index.saturating_sub(1)])
    } else {
        let log_base = base.ln();
        let exponent = (span.ln() / log_base + 0.5).floor() - (maxbins.ln() / log_base).ceil();
        let minimum = option("minstep", 0.);
        let mut selected = base.powf(exponent).max(minimum);
        if !selected.is_finite() || selected <= 0. {
            return Err("Bin step must be positive and finite".into());
        }
        while (span / selected).ceil() > maxbins {
            budget.charge(1)?;
            selected *= base;
            if !selected.is_finite() {
                return Err("Bin step overflow".into());
            }
        }
        let divide = if let Value::Array(values) = get(op, "divide") {
            values.as_slice()
        } else {
            &[Value::Number(5.), Value::Number(2.)]
        };
        budget.charge(divide.len())?;
        for divisor in divide {
            let candidate = selected / number(divisor);
            if candidate >= minimum && span / candidate <= maxbins {
                selected = candidate;
            }
        }
        selected
    };
    if !step.is_finite() || step <= 0. {
        return Err("Bin step must be positive and finite".into());
    }
    let (mut start, mut stop) = (extent[0], extent[1]);
    if !matches!(get(op, "nice"), Value::Bool(false)) {
        let logarithm = step.ln();
        let digits = if logarithm >= 0. {
            0.
        } else {
            (-logarithm / base.ln()).trunc() + 1.
        };
        let correction = base.powf(-digits - 1.);
        let lower = (start / step + correction).floor() * step;
        start = if start < lower { lower - step } else { lower };
        stop = (stop / step).ceil() * step;
    }
    if start == stop {
        stop += step;
    }
    stop = start + ((stop - start) / step).ceil() * step;
    if let Some(anchor) = op
        .get("anchor")
        .filter(|value| !matches!(value, Value::Null))
    {
        let anchor = number(anchor);
        if !anchor.is_finite() {
            return Err("Bin anchor must be finite".into());
        }
        let shift = anchor - (start + step * ((anchor - start) / step).floor());
        start += shift;
        stop += shift;
    }
    let descriptor = crate::expression::accessor::BinDescriptor::new(
        fieldname.clone(),
        start,
        stop,
        step,
        budget,
    )?;
    let name = op
        .get("name")
        .map(text)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("bin_{}", field.name));
    descriptor.accessor(name, field.fields.clone(), budget)
}
fn write_bins<'a>(
    rows: impl IntoIterator<Item = &'a mut R>,
    op: &Value,
    accessor: &R,
    budget: &mut Budget,
) -> Result<()> {
    let output = as_names(op, &["bin0", "bin1"]);
    let start = accessor.get("start").unwrap_or(R::Undefined);
    let step = accessor.get("step").unwrap_or(R::Undefined);
    start.coercion_work(budget)?;
    step.coercion_work(budget)?;
    let (start, step) = (start.number(), step.number());
    for row in rows {
        let low = accessor.invoke(std::slice::from_ref(row), budget)?;
        let high = if matches!(low, R::Null) {
            R::Null
        } else {
            R::Number(start + step * (1. + (low.number() - start) / step))
        };
        row.set_field(output_name(&output, 0)?, low, budget)?;
        if !matches!(get(op, "interval"), Value::Bool(false)) {
            row.set_field(output_name(&output, 1)?, high, budget)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn json(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }
    pub(super) fn runtime(value: &Value, budget: &mut Budget) -> R {
        if value.get("$undefined").is_some() {
            return R::Undefined;
        }
        if let Some(tag) = value.get("$number") {
            return R::Number(match text(tag).as_str() {
                "NaN" => f64::NAN,
                "Infinity" => f64::INFINITY,
                _ => f64::NEG_INFINITY,
            });
        }
        match value {
            Value::Object(fields) => R::object(
                fields
                    .iter()
                    .map(|(key, value)| (String::from_utf16_lossy(key), runtime(value, budget))),
            ),
            Value::Array(values) => {
                R::array(values.iter().map(|value| runtime(value, budget)).collect())
            }
            _ => R::from_value(value, budget, 0).unwrap(),
        }
    }
    fn equivalent(actual: &R, expected: &R, label: &str) {
        match (actual, expected) {
            (R::Number(a), R::Number(b)) => assert!(
                a == b
                    || a.is_nan() && b.is_nan()
                    || a.is_finite()
                        && b.is_finite()
                        && (a - b).abs() <= 4. * f64::EPSILON * a.abs().max(b.abs()),
                "{label}: {a} != {b}"
            ),
            (R::Object(a), R::Object(b)) => {
                let a = a.borrow();
                let b = b.borrow();
                assert_eq!(a.len(), b.len(), "{label}");
                for (key, value) in b.iter() {
                    equivalent(
                        &a.iter().find(|(name, _)| name == key).unwrap().1,
                        value,
                        label,
                    );
                }
            }
            (R::Array(a), R::Array(b)) => {
                let a = a.borrow();
                let b = b.borrow();
                assert_eq!(a.values.len(), b.values.len(), "{label}");
                for (a, b) in a.values.iter().zip(&b.values) {
                    equivalent(a, b, label);
                }
            }
            _ => assert_eq!(actual, expected, "{label}"),
        }
    }
    #[test]
    fn bin_anchor_boundaries_match_recorded_upstream() {
        let Value::Array(cases) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/bin-boundaries-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        for case in cases {
            let mut budget = Budget::new(100000, 10000);
            let mut context = RenderContext::default();
            let rows = runtime(get(&case, "rows"), &mut budget)
                .as_array()
                .unwrap()
                .to_vec();
            let originals = rows.clone();
            let result = crate::data::transform(
                rows,
                std::slice::from_ref(get(&case, "op")),
                &mut context,
                &mut budget,
            )
            .unwrap();
            assert_eq!(result, originals, "tuple identity");
            equivalent(
                &R::array(result),
                &runtime(get(&case, "expected"), &mut budget),
                &text(get(&case, "name")),
            );
            equivalent(
                &R::object(
                    ["start", "stop", "step"]
                        .into_iter()
                        .map(|key| (key.into(), context.signals["bins"].get(key).unwrap())),
                ),
                &runtime(get(&case, "parameters"), &mut budget),
                &text(get(&case, "name")),
            );
        }
    }
    #[test]
    fn required_inputs_are_not_inferred_from_rows() {
        for spec in [
            r#"{"type":"bin","field":"x"}"#,
            r#"{"type":"bin","extent":[0,1]}"#,
        ] {
            let mut rows = vec![R::object([("x".into(), R::Number(0.2))])];
            assert!(transform(&mut rows, &json(spec), &mut Budget::new(10000, 1000)).is_err());
        }
    }
    #[test]
    fn step_selection_limits_fail_before_writing_rows() {
        let mut rows = vec![R::object([("x".into(), R::Number(0.2))])];
        let op = json(
            r#"{"type":"bin","field":"x","extent":[0,1],"base":1.0000000000000002,"maxbins":0.5}"#,
        );
        let error = transform(&mut rows, &op, &mut Budget::new(8, 1000)).unwrap_err();
        assert!(error.contains("operation limit"), "{error}");
        assert!(rows[0].get("bin0").is_none());
        let op = json(r#"{"type":"bin","field":"x","extent":[0,1],"steps":[1,2,3]}"#);
        let error = transform(&mut rows, &op, &mut Budget::new(1000, 2)).unwrap_err();
        assert!(error.contains("item limit"), "{error}");
        assert!(rows[0].get("bin0").is_none());
        for source in [
            r#"{"type":"bin","field":"x","extent":[0,1],"base":1}"#,
            r#"{"type":"bin","field":"x","extent":[0,1],"step":-1}"#,
            r#"{"type":"bin","field":"x","extent":[0,1],"steps":[]}"#,
        ] {
            assert!(transform(&mut rows, &json(source), &mut Budget::new(1000, 100)).is_err());
        }
    }
    #[test]
    fn step_selection_matches_recorded_upstream_options() {
        let Value::Array(cases) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/bin-steps-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        for case in cases {
            let mut budget = Budget::new(100000, 10000);
            let mut context = RenderContext::default();
            let rows = runtime(get(&case, "rows"), &mut budget)
                .as_array()
                .unwrap()
                .to_vec();
            let result = crate::data::transform(
                rows,
                std::slice::from_ref(get(&case, "op")),
                &mut context,
                &mut budget,
            )
            .unwrap_or_else(|error| panic!("{}: {error}", text(get(&case, "name"))));
            equivalent(
                &R::array(result),
                &runtime(get(&case, "expected"), &mut budget),
                &text(get(&case, "name")),
            );
            equivalent(
                &R::object(
                    ["start", "stop", "step"]
                        .into_iter()
                        .map(|key| (key.into(), context.signals["bins"].get(key).unwrap())),
                ),
                &runtime(get(&case, "parameters"), &mut budget),
                &text(get(&case, "name")),
            );
        }
    }
    #[test]
    fn dynamic_anchor_updates_the_existing_tuples_and_signal_bounds() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let rows = vec![
            R::object([("x".into(), R::Number(0.7))]),
            R::object([("x".into(), R::Number(1.2))]),
        ];
        let op = json(
            r#"{"type":"bin","field":"x","extent":[0,3],"step":1,"anchor":{"signal":"anchor"},"signal":"bins"}"#,
        );
        for (anchor, expected) in [(0., vec![0., 1.]), (0.5, vec![0.5, 0.5])] {
            context.signals.insert("anchor".into(), R::Number(anchor));
            let mut pulse = Pulse::default();
            let result = crate::data::transform_with_pulse(
                rows.clone(),
                std::slice::from_ref(&op),
                &mut context,
                &mut budget,
                &mut pulse,
            )
            .unwrap();
            assert_eq!(result, rows);
            assert_eq!(
                result
                    .iter()
                    .map(|row| row.field("bin0").number())
                    .collect::<Vec<_>>(),
                expected
            );
            assert_eq!(context.signals["bins"].field("start"), R::Number(anchor));
            assert_eq!(
                context.signals["bins"].field("stop"),
                R::Number(3. + anchor)
            );
            // Recorded upstream Bin pulse: initial add=2/mod=0; anchor update add=0/mod=2.
            let modified = if anchor == 0. {
                std::collections::BTreeSet::new()
            } else {
                rows.iter()
                    .map(|row| context.graph.borrow().tuple_id(row).unwrap())
                    .collect()
            };
            assert_eq!(pulse.modified, modified);
        }
    }
}

#[cfg(test)]
mod accessor_tests {
    use super::*;
    #[test]
    fn callable_inputs_match_recorded_upstream() {
        let reference = mcp_protocol_rust::json::parse(
            include_bytes!("../test/bin-accessor-reference.json"),
            Default::default(),
        )
        .unwrap();
        let op = mcp_protocol_rust::json::parse(
            br#"{"field":"x","extent":[0,1],"step":0.1}"#,
            Default::default(),
        )
        .unwrap();
        let mut budget = Budget::new(100000, 10000);
        let f = transform(&mut [], &op, &mut budget).unwrap();
        let Value::Array(cases) = reference.get("calls").unwrap() else {
            panic!()
        };
        for case in cases {
            let input = case.get("input").unwrap();
            let input = super::tests::runtime(input, &mut budget);
            let actual = f.invoke(&[input], &mut budget);
            let expected = case.get("result").unwrap();
            if expected.get("error").is_some() {
                assert!(actual.is_err());
            } else {
                let expected = if let Some(tag) = expected.get("$number") {
                    R::Number(if text(tag) == "Infinity" {
                        f64::INFINITY
                    } else {
                        f64::NEG_INFINITY
                    })
                } else {
                    R::from_value(expected, &mut budget, 0).unwrap()
                };
                assert_eq!(actual.unwrap(), expected, "{case:?}");
            }
        }
        let keys = R::array(
            f.enumerable_fields(&mut budget)
                .unwrap()
                .into_iter()
                .map(|(key, _)| R::String(key))
                .collect(),
        )
        .into_value(&mut budget, 0)
        .unwrap();
        assert_eq!(&keys, reference.get("keys").unwrap());
        let mut variables = BTreeMap::new();
        variables.insert("bins".into(), f);
        let expression = Expression::parse("bins({x:0.2})", &mut budget).unwrap();
        assert!(
            expression
                .evaluate_runtime(&variables, &mut budget, &|_, _, _| Ok(None))
                .is_err()
        );
    }
    #[test]
    fn bin_accessor_invocation_and_metadata_are_independent() {
        let op = mcp_protocol_rust::json::parse(
            br#"{"type":"bin","field":"x","extent":[0,1],"step":0.1,"name":"custom"}"#,
            Default::default(),
        )
        .unwrap();
        let mut budget = Budget::new(100000, 10000);
        let mut f = transform(&mut [], &op, &mut budget).unwrap();
        assert_eq!(f.get("fname"), Some(R::string("custom")));
        assert_eq!(f.get("name"), Some(R::string("f")));
        assert_eq!(f.get("length"), Some(R::Number(1.)));
        let datum = R::object([("x".into(), R::Number(0.25))]);
        assert_eq!(
            f.invoke(std::slice::from_ref(&datum), &mut budget).unwrap(),
            R::Number(0.2)
        );
        f.set_field("start", R::Number(99.), &mut budget).unwrap();
        f.set_field("step", R::Number(20.), &mut budget).unwrap();
        f.set_field("fields", R::array(vec![R::string("y")]), &mut budget)
            .unwrap();
        assert_eq!(
            f.invoke(&[datum, R::Number(123.)], &mut budget).unwrap(),
            R::Number(0.2)
        );
        assert!(f.invoke(&[], &mut budget).is_err());
        assert!(f.invoke(&[R::Null], &mut budget).is_err());
        assert_eq!(f.invoke(&[R::object([])], &mut budget).unwrap(), R::Null);
        assert!(
            f.invoke(&[R::object([])], &mut Budget::new(0, 100))
                .is_err()
        );
        assert!(R::Number(1.).invoke(&[], &mut budget).is_err());
    }
    #[test]
    fn bin_signal_keeps_identity_for_data_changes_but_replaces_for_parameters() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let op = mcp_protocol_rust::json::parse(
            br#"{"type":"bin","field":"x","extent":[0,1],"step":0.1,"signal":"bins"}"#,
            Default::default(),
        )
        .unwrap();
        crate::data::transform(vec![], std::slice::from_ref(&op), &mut context, &mut budget)
            .unwrap();
        let first = context.signals["bins"].clone();
        crate::data::transform(
            vec![R::object([("x".into(), R::Number(0.25))])],
            std::slice::from_ref(&op),
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(first, context.signals["bins"]);
        let mut changed = op.clone();
        crate::value::set_field(&mut changed, "step", Value::Number(0.2)).unwrap();
        crate::data::transform(vec![], &[changed], &mut context, &mut budget).unwrap();
        assert_ne!(first, context.signals["bins"]);
    }
}

#[cfg(test)]
mod incremental_tests {
    use super::*;
    use std::{cell::RefCell, rc::Rc};
    fn json(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }
    fn force(context: &RenderContext, name: &str) {
        let mut state = context.state.as_ref().unwrap().borrow_mut();
        *state
            .signal_versions
            .entry(context.scope.clone())
            .or_default()
            .entry(name.into())
            .or_default() += 1;
    }
    #[test]
    fn runtime_parameter_identity_matches_recorded_reference() {
        let fixture = json(include_str!(
            "../test/bin-runtime-parameters-reference.json"
        ));
        for mode in ["whole", "element", "derived-array", "derived-scalar"] {
            let mut budget = Budget::new(1000000, 10000);
            let mut context = RenderContext::default();
            context
                .signals
                .insert("ext".into(), R::array(vec![R::Number(0.), R::Number(3.)]));
            context.signals.insert("hi".into(), R::Number(3.));
            let mut state = crate::events::State::default();
            state.signals.insert("$".into(), context.signals.clone());
            context.state = Some(Rc::new(RefCell::new(state)));
            let param = match mode {
                "element" => r#"[0,{"signal":"hi"}]"#,
                "derived-array" => r#"{"signal":"[0,hi]"}"#,
                _ => r#"{"signal":"ext"}"#,
            };
            let step = if mode == "derived-scalar" {
                r#"{"signal":"hi/3"}"#
            } else {
                "1"
            };
            let op = json(&format!(
                r#"{{"type":"bin","field":"x","extent":{param},"step":{step},"signal":"bins"}}"#
            ));
            let mut rows = crate::data::transform(
                vec![R::object([("x".into(), R::Number(1.7))])],
                std::slice::from_ref(&op),
                &mut context,
                &mut budget,
            )
            .unwrap();
            let mut previous = context.signals["bins"].clone();
            let Value::Array(stages) = fixture.get(mode).unwrap() else {
                panic!()
            };
            for stage in stages {
                let action = text(stage.get("action").unwrap());
                match action.as_str() {
                    "rows" | "rows-again" => {
                        rows = vec![
                            R::object([("x".into(), R::Number(1.7))]),
                            R::object([("x".into(), R::Number(2.7))]),
                        ]
                    }
                    "equal-ext" => {
                        context
                            .signals
                            .insert("ext".into(), R::array(vec![R::Number(0.), R::Number(3.)]));
                    }
                    "same-ext-force" => force(&context, "ext"),
                    "same-hi-force" => force(&context, "hi"),
                    "change-hi" => {
                        context.signals.insert("hi".into(), R::Number(4.));
                    }
                    _ => panic!(),
                }
                rows = crate::data::transform(
                    rows,
                    std::slice::from_ref(&op),
                    &mut context,
                    &mut budget,
                )
                .unwrap();
                let current = &context.signals["bins"];
                assert_eq!(
                    current == &previous,
                    stage.get("same") == Some(&Value::Bool(true)),
                    "{mode}/{action}"
                );
                for key in ["start", "stop", "step"] {
                    assert_eq!(
                        current.get(key).unwrap().number(),
                        number(stage.get(key).unwrap()),
                        "{mode}/{action}/{key}"
                    );
                }
                previous = current.clone();
            }
        }
    }
    #[test]
    fn computed_parameter_evaluates_once_and_is_retained_for_row_only_updates() {
        // Recorded upstream random() anchor: one call initially, still one after row replacement.
        let mut budget = Budget::new(100000, 10000);
        let mut context = RenderContext::default();
        let reference = RenderContext::default();
        let anchor = reference
            .evaluate("random()", &R::Undefined, &mut budget)
            .unwrap();
        let op = json(
            r#"{"type":"bin","field":"x","extent":[0,3],"step":1,"anchor":{"signal":"random()"},"signal":"bins"}"#,
        );
        for x in [0.7, 1.7] {
            crate::data::transform(
                vec![R::object([("x".into(), R::Number(x))])],
                std::slice::from_ref(&op),
                &mut context,
                &mut budget,
            )
            .unwrap();
            assert_eq!(context.random.get(), reference.random.get());
            assert_eq!(context.signals["bins"].get("start"), Some(anchor.clone()));
        }
    }
    #[test]
    fn mutation_of_retained_array_does_not_rebuild_until_reference_changes() {
        let mut budget = Budget::new(100000, 10000);
        let mut context = RenderContext::default();
        let mut extent = R::array(vec![R::Number(0.), R::Number(3.)]);
        context.signals.insert("ext".into(), extent.clone());
        let op = json(
            r#"{"type":"bin","field":"x","extent":{"signal":"ext"},"step":1,"signal":"bins"}"#,
        );
        let rows = crate::data::transform(
            vec![R::object([("x".into(), R::Number(4.))])],
            std::slice::from_ref(&op),
            &mut context,
            &mut budget,
        )
        .unwrap();
        let original = context.signals["bins"].clone();
        extent.set_field("1", R::Number(5.), &mut budget).unwrap();
        let rows =
            crate::data::transform(rows, std::slice::from_ref(&op), &mut context, &mut budget)
                .unwrap();
        assert_eq!(context.signals["bins"], original);
        assert_eq!(original.get("stop"), Some(R::Number(3.)));
        assert_eq!(rows[0].get("bin0"), Some(R::Number(f64::INFINITY)));
        context
            .signals
            .insert("ext".into(), R::array(vec![R::Number(0.), R::Number(5.)]));
        let rows =
            crate::data::transform(rows, std::slice::from_ref(&op), &mut context, &mut budget)
                .unwrap();
        assert_ne!(context.signals["bins"], original);
        assert_eq!(rows[0].get("bin0"), Some(R::Number(4.)));
    }
    #[test]
    fn bin_membership_does_not_keep_removed_cycles_alive_and_work_is_bounded() {
        let mut budget = Budget::new(100000, 10000);
        let mut context = RenderContext::default();
        budget.graph = Some(context.graph.clone());
        let mut row = R::object([("x".into(), R::Number(1.))]);
        row.set_field("self", row.clone(), &mut budget).unwrap();
        let R::Object(fields) = &row else { panic!() };
        let weak = Rc::downgrade(fields);
        let op = json(r#"{"type":"bin","field":"x","extent":[0,3],"step":1}"#);
        drop(
            crate::data::transform(
                vec![row],
                std::slice::from_ref(&op),
                &mut context,
                &mut budget,
            )
            .unwrap(),
        );
        context.graph.borrow_mut().collect(&mut budget).unwrap();
        assert!(weak.upgrade().is_none());
        let input = R::object([("x".into(), R::Number(1.))]);
        assert!(
            crate::data::transform(
                vec![input.clone()],
                std::slice::from_ref(&op),
                &mut context,
                &mut Budget::new(5, 1000)
            )
            .is_err()
        );
        assert!(input.get("bin0").is_none());
        assert!(
            crate::data::transform(
                vec![input.clone()],
                &[op],
                &mut context,
                &mut Budget::new(10000, 1)
            )
            .is_err()
        );
        assert!(input.get("bin0").is_none());
    }
    #[test]
    fn failed_bin_write_retains_authoritative_accessor_and_input_membership() {
        let mut budget = Budget::new(100000, 10000);
        let mut context = RenderContext::default();
        let output = R::array(vec![R::string("lo"), R::string("hi")]);
        context.signals.insert("output".into(), output.clone());
        let op = json(
            r#"{"type":"bin","field":"x","extent":[0,3],"step":1,"as":{"signal":"output"},"signal":"bins"}"#,
        );
        let first = R::object([("x".into(), R::Number(0.7))]);
        crate::data::transform(
            vec![first.clone()],
            std::slice::from_ref(&op),
            &mut context,
            &mut budget,
        )
        .unwrap();
        let accessor = context.signals["bins"].clone();
        let first_id = context
            .graph
            .borrow_mut()
            .stable_id(&first, &mut budget)
            .unwrap();
        let mut added = R::object([("x".into(), R::Number(1.7))]);
        context
            .signals
            .insert("output".into(), R::array(vec![R::string("lo")]));
        assert_eq!(
            crate::data::transform(
                vec![added.clone(), first.clone()],
                std::slice::from_ref(&op),
                &mut context,
                &mut budget,
            )
            .unwrap_err(),
            "Missing transform output name"
        );
        assert_eq!(added.field("lo"), R::Number(1.));
        assert_eq!(added.field("hi"), R::Undefined);
        assert_eq!(context.signals["bins"], accessor);
        {
            let states = context.bin_states.borrow();
            assert_eq!(states.len(), 1);
            let state = states.values().next().unwrap();
            assert_eq!(state.accessor, accessor);
            assert_eq!(state.inputs.len(), 1);
            assert!(state.inputs.contains(&first_id));
            assert!(state.slots.values().any(|value| *value == output));
        }
        added.set_field("lo", R::Number(999.), &mut budget).unwrap();
        context.signals.insert("output".into(), output);
        let rows = crate::data::transform(
            vec![added.clone(), first.clone()],
            &[op],
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(rows, vec![added.clone(), first]);
        assert_eq!(added.field("lo"), R::Number(1.));
        assert_eq!(added.field("hi"), R::Number(2.));
        assert_eq!(context.signals["bins"], accessor);
        let states = context.bin_states.borrow();
        let state = states.values().next().unwrap();
        assert_eq!(state.accessor, accessor);
        assert_eq!(state.inputs.len(), 2);
    }
    #[test]
    fn add_mod_remove_and_reflow_match_recorded_reference() {
        let fixture = json(include_str!("../test/bin-routing-reference.json"));
        let Value::Array(stages) = fixture else {
            panic!()
        };
        let mut budget = Budget::new(1000000, 10000);
        let mut context = RenderContext::default();
        context.signals.insert("step".into(), R::Number(1.));
        let op = json(
            r#"{"type":"bin","field":"x","extent":[0,3],"step":{"signal":"step"},"signal":"bins"}"#,
        );
        let mut a = R::object([("x".into(), R::Number(0.7)), ("y".into(), R::Number(0.))]);
        let b = R::object([("x".into(), R::Number(1.7)), ("y".into(), R::Number(0.))]);
        let c = R::object([("x".into(), R::Number(2.7)), ("y".into(), R::Number(0.))]);
        let mut rows = vec![a.clone(), b.clone()];
        let mut initial = None;
        for stage in stages {
            let action = text(stage.get("action").unwrap());
            let mut pulse = Pulse::default();
            match action.as_str() {
                "initial" => {}
                "metadata-only" => {
                    let f = context.signals.get_mut("bins").unwrap();
                    f.set_field("start", R::Number(100.), &mut budget).unwrap();
                    f.set_field("step", R::Number(100.), &mut budget).unwrap();
                }
                "unrelated-mod" | "same-x-mod" | "changed-x-mod" => {
                    let (key, value) = match action.as_str() {
                        "unrelated-mod" => ("y", 2.),
                        "same-x-mod" => ("x", 0.7),
                        _ => ("x", 1.7),
                    };
                    a.set_field(key, R::Number(value), &mut budget).unwrap();
                    pulse.fields.insert(key.into());
                    pulse
                        .modified
                        .insert(context.graph.borrow().tuple_id(&a).unwrap());
                }
                "add" => rows.push(c.clone()),
                "remove" => rows.retain(|r| r != &a),
                "reinsert" => rows.push(a.clone()),
                "parameter" => {
                    context.signals.insert("step".into(), R::Number(2.));
                }
                _ => panic!(),
            }
            rows = crate::data::transform_with_pulse(
                rows,
                std::slice::from_ref(&op),
                &mut context,
                &mut budget,
                &mut pulse,
            )
            .unwrap();
            if initial.is_none() {
                initial = Some(context.signals["bins"].clone());
            }
            assert_eq!(
                context.signals.get("bins") == initial.as_ref(),
                stage.get("same") == Some(&Value::Bool(true)),
                "{action}"
            );
            let actual = R::array(rows.clone()).into_value(&mut budget, 0).unwrap();
            assert_eq!(&actual, stage.get("rows").unwrap(), "{action}");
            if action == "metadata-only" {
                assert!(pulse.modified.is_empty());
            }
            if action == "same-x-mod" {
                assert_eq!(pulse.modified.len(), 1);
                assert!(
                    pulse
                        .modified
                        .contains(&context.graph.borrow().tuple_id(&a).unwrap())
                );
            }
        }
        assert!(rows.contains(&a) && rows.contains(&b) && rows.contains(&c));
    }
}

#[cfg(test)]
mod shared_fields_tests {
    use super::*;
    fn json(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }
    #[test]
    fn field_metadata_is_shared_across_bins_and_survives_recreation_and_rebinding() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        context.signals.insert("step".into(), R::Number(1.));
        let op = json(
            r#"{"type":"bin","field":"a\\.b","extent":[0,3],"step":{"signal":"step"},"signal":"bins"}"#,
        );
        context.active_dataset = "a".into();
        crate::data::transform(vec![], std::slice::from_ref(&op), &mut context, &mut budget)
            .unwrap();
        let a = context.signals["bins"].clone();
        context.active_dataset = "b".into();
        crate::data::transform(vec![], std::slice::from_ref(&op), &mut context, &mut budget)
            .unwrap();
        let b = context.signals["bins"].clone();
        let mut fields = a.get("fields").unwrap();
        assert_eq!(b.get("fields"), Some(fields.clone()));
        assert_eq!(a.get("fname"), Some(R::string("bin_a.b")));
        fields
            .set_field("0", R::string("changed"), &mut budget)
            .unwrap();
        context.signals.insert("step".into(), R::Number(0.5));
        crate::data::transform(vec![], std::slice::from_ref(&op), &mut context, &mut budget)
            .unwrap();
        let mut next = context.signals["bins"].clone();
        assert_ne!(next, b);
        assert_eq!(next.get("fields"), Some(fields.clone()));
        next.set_field(
            "fields",
            R::array(vec![R::string("replacement")]),
            &mut budget,
        )
        .unwrap();
        context.signals.insert("step".into(), R::Number(0.25));
        crate::data::transform(vec![], &[op], &mut context, &mut budget).unwrap();
        assert_eq!(context.signals["bins"].get("fields"), Some(fields));
        assert_eq!(
            context.signals["bins"]
                .invoke(&[R::object([("a.b".into(), R::Number(0.6))])], &mut budget)
                .unwrap(),
            R::Number(0.5)
        );
    }
    #[test]
    fn original_field_metadata_controls_modification_routing_after_property_rebind() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let op = json(r#"{"type":"bin","field":"x","extent":[0,3],"step":1,"signal":"bins"}"#);
        let mut row = R::object([("x".into(), R::Number(0.7))]);
        crate::data::transform(
            vec![row.clone()],
            std::slice::from_ref(&op),
            &mut context,
            &mut budget,
        )
        .unwrap();
        let f = context.signals.get_mut("bins").unwrap();
        f.get("fields")
            .unwrap()
            .set_field("0", R::string("y"), &mut budget)
            .unwrap();
        f.set_field("fields", R::array(vec![R::string("z")]), &mut budget)
            .unwrap();
        row.set_field("x", R::Number(1.7), &mut budget).unwrap();
        let id = context.graph.borrow().tuple_id(&row).unwrap();
        for (field, expected) in [("x", 0.), ("z", 0.), ("y", 1.)] {
            let mut pulse = Pulse {
                fields: [field.into()].into_iter().collect(),
                modified: [id].into_iter().collect(),
                ..Default::default()
            };
            crate::data::transform_with_pulse(
                vec![row.clone()],
                std::slice::from_ref(&op),
                &mut context,
                &mut budget,
                &mut pulse,
            )
            .unwrap();
            assert_eq!(row.get("bin0"), Some(R::Number(expected)), "{field}");
        }
    }
}
