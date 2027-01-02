use super::*;

#[derive(Clone, Debug)]
pub(crate) struct State {
    spec: Value,
    parameters: BTreeMap<String, R>,
    datasets: BTreeMap<String, u64>,
    scales: BTreeMap<String, crate::scale::Scale>,
    projections: BTreeMap<String, geo::Projection>,
    inputs: std::collections::BTreeSet<u64>,
}
pub(super) fn transform(
    mut rows: Vec<R>,
    op: &Value,
    index: usize,
    context: &RenderContext,
    budget: &mut Budget,
    pulse: &mut Pulse,
) -> Result<Vec<R>> {
    let Value::String(output) = get(op, "as") else {
        return Err("Formula requires an output field".into());
    };
    let output = String::from_utf16_lossy(output);
    let expression = context.compiled(&text(get(op, "expr")), budget)?;
    let initonly = matches!(get(op, "initonly"), Value::Bool(true));
    let state_key = format!(
        "{}:formula:{}:{index}",
        context.scope, context.active_dataset
    );
    let parameters = variables(context, &R::Undefined, expression.dependencies())
        .into_iter()
        .filter(|(key, _)| key != "datum")
        .collect::<BTreeMap<_, _>>();
    let datasets = expression
        .dataset_dependencies()
        .iter()
        .map(|name| {
            (
                name.clone(),
                context.revisions.get(name).copied().unwrap_or(0),
            )
        })
        .collect();
    let selected = |name: &String| {
        expression
            .scale_dependencies()
            .is_none_or(|names| names.contains(name))
    };
    let mut scales = BTreeMap::new();
    for (name, scale) in context.scales.iter().filter(|(name, _)| selected(name)) {
        budget.charge(scale.domain.len() + scale.range.len() + 1)?;
        scales.insert(name.clone(), scale.clone());
    }
    let projections = context
        .projections
        .iter()
        .filter(|(name, _)| selected(name))
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect();
    let previous = {
        let states = context.formula_states.borrow();
        if let Some(state) = states.get(&state_key) {
            budget.charge(
                state.inputs.len()
                    + state.parameters.len()
                    + state.datasets.len()
                    + state.scales.len()
                    + state.projections.len(),
            )?;
            Some(state.clone())
        } else {
            None
        }
    };
    let parameter_changed = previous.as_ref().is_none_or(|state| {
        state.spec != *op
            || state.parameters != parameters
            || state.datasets != datasets
            || state.scales != scales
            || state.projections != projections
    });
    let field_changed = pulse.fields.contains(&output)
        || expression
            .datum_fields()
            .iter()
            .any(|name| pulse.fields.contains(name));
    let mut inputs = std::collections::BTreeSet::new();
    for row in &mut rows {
        let (identity, tuple_id) = {
            let mut graph = context.graph.borrow_mut();
            (
                graph.stable_id(row, budget)?,
                graph
                    .tuple_id(row)
                    .ok_or("Formula input must be ingested")?,
            )
        };
        let added = previous
            .as_ref()
            .is_none_or(|state| !state.inputs.contains(&identity))
            || pulse.added.contains(&tuple_id);
        inputs.insert(identity);
        if added
            || (!initonly
                && (parameter_changed || (field_changed && pulse.modified.contains(&tuple_id))))
        {
            let value = expression.evaluate_runtime(
                &variables(context, row, expression.dependencies()),
                budget,
                &|name, args, budget| context.call_runtime(name, args, budget),
            )?;
            row.set_field(&output, value, budget)?;
            if !added && !initonly {
                pulse.modified.insert(tuple_id);
            }
        }
    }
    budget.items(inputs.len())?;
    budget.items(context.formula_states.borrow().len() + usize::from(previous.is_none()))?;
    context.formula_states.borrow_mut().insert(
        state_key,
        State {
            spec: op.clone(),
            parameters,
            datasets,
            scales,
            projections,
            inputs,
        },
    );
    if !initonly {
        pulse.fields.insert(output);
    }
    Ok(rows)
}
