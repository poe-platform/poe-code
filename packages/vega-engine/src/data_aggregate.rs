use super::fields::Field;
use super::*;
fn field_accessors(
    spec: &Value,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<Vec<Option<Field>>> {
    let Some(value) = spec.get("fields") else {
        return Ok(vec![None]);
    };
    if value.get("signal").is_some() {
        return super::fields::resolve_parameter(value, context, budget, true).map(|fields| {
            fields
                .into_iter()
                .map(|field| Some(Field::Path(field)))
                .collect()
        });
    }
    let Value::Array(values) = value else {
        return Err("Aggregate fields must be an array".into());
    };
    budget.items(values.len())?;
    budget.charge(values.len())?;
    values
        .iter()
        .map(|value| {
            if matches!(value, Value::Null) {
                return Ok(None);
            }
            Field::resolve(value, context, budget).map(Some)
        })
        .collect()
}
pub(crate) fn value(
    rows: &[R],
    indices: &[usize],
    op: &str,
    fieldname: Option<&str>,
    budget: &mut Budget,
) -> Result<R> {
    budget.charge(indices.len())?;
    budget.items(indices.len())?;
    let values = indices
        .iter()
        .map(|i| fieldname.map_or(R::Null, |f| rows[*i].field(f)))
        .collect();
    summarize(rows, indices, op, values, budget)
}
fn summarize(
    rows: &[R],
    indices: &[usize],
    op: &str,
    values: Vec<R>,
    budget: &mut Budget,
) -> Result<R> {
    budget.charge(indices.len() + 1)?;
    if indices.is_empty() {
        return Ok(match op {
            "count" | "valid" | "missing" | "distinct" => R::Number(0.),
            "values" => R::array(vec![]),
            "argmin" | "argmax" => R::object([]),
            "sum" | "product" | "mean" | "average" | "variance" | "variancep" | "stdev"
            | "stdevp" | "stderr" | "min" | "max" | "median" | "q1" | "q3" => R::Undefined,
            _ => return Err(format!("Unsupported aggregate operation: {op}")),
        });
    }

    let valid = values
        .iter()
        .enumerate()
        .filter(|(_, v)| {
            !matches!(v, R::Null | R::Undefined) && !matches!(v,R::Number(v) if v.is_nan())
        })
        .collect::<Vec<_>>();
    let numeric = valid
        .iter()
        .map(|(_, v)| v.number())
        .filter(|v| !v.is_nan())
        .collect::<Vec<_>>();
    let n = numeric.len();
    let sum = numeric.iter().sum::<f64>();
    let mean = sum / n as f64;
    let num = |v| Ok(R::Number(v));
    match op {
        "count" => num(indices.len() as f64),
        "valid" => num(valid.len() as f64),
        "missing" => num((values.len() - valid.len()) as f64),
        "distinct" => {
            let mut set = std::collections::BTreeSet::new();
            for v in &values {
                v.coercion_work(budget)?;
                set.insert(key(std::slice::from_ref(v)));
            }
            num(set.len() as f64)
        }
        "sum" => num(sum),
        "product" => num(numeric.iter().product()),
        "mean" | "average" => Ok(if n == 0 { R::Null } else { R::Number(mean) }),
        "variance" | "variancep" | "stdev" | "stdevp" | "stderr" => {
            let sample = !op.ends_with('p');
            if n == 0 || sample && n < 2 {
                return Ok(R::Null);
            }
            let mut m = 0.;
            let mut s = 0.;
            for (i, x) in numeric.iter().enumerate() {
                let delta = x - m;
                m += delta / (i + 1) as f64;
                s += delta * (x - m)
            }
            let variance = s / (n - usize::from(sample)) as f64;
            num(if op == "stderr" {
                variance.sqrt() / (n as f64).sqrt()
            } else if op.starts_with("stdev") {
                variance.sqrt()
            } else {
                variance
            })
        }
        "min" | "max" | "argmin" | "argmax" => {
            let max = op.ends_with("max");
            let best = valid.iter().copied().reduce(|best, next| {
                let cmp = compare(next.1, best.1);
                if max && cmp.is_gt() || !max && cmp.is_lt() {
                    next
                } else {
                    best
                }
            });
            Ok(best.map_or(R::Null, |(i, v)| {
                if op.starts_with("arg") {
                    rows[indices[i]].clone()
                } else {
                    v.clone()
                }
            }))
        }
        "median" | "q1" | "q3" => {
            if n == 0 {
                return Ok(R::Null);
            }
            let p = match op {
                "q1" => 0.25,
                "q3" => 0.75,
                _ => 0.5,
            };
            let mut values = numeric;
            budget.charge(n.saturating_mul((n + 1).ilog2() as usize + 1))?;
            values.sort_by(f64::total_cmp);
            num(quantile(&values, p))
        }
        "values" => Ok(R::array(indices.iter().map(|i| rows[*i].clone()).collect())),
        _ => Err(format!("Unsupported aggregate operation: {op}")),
    }
}
pub(super) fn quantile(values: &[f64], p: f64) -> f64 {
    if values.is_empty() {
        return f64::NAN;
    }
    let position = p.clamp(0., 1.) * (values.len() - 1) as f64;
    let lo = position.floor() as usize;
    let hi = position.ceil() as usize;
    values[lo] + (values[hi] - values[lo]) * (position - lo as f64)
}
#[path = "data_aggregate_cell.rs"]
pub(super) mod cell;
use cell::Cell;
#[derive(Clone, Debug)]
struct Input {
    tuple_id: u64,
    consumed: Vec<R>,
    key: String,
    values: Vec<R>,
}
#[derive(Clone, Debug)]
pub(crate) struct State {
    definition: Value,
    accessors: Vec<Option<Field>>,
    inputs: BTreeMap<u64, Input>,
    input_order: Vec<u64>,
    cells: BTreeMap<String, Cell>,
    output: Vec<R>,
    cell_order: Vec<String>,
}
pub(super) fn exponential_rate(
    ops: &[String],
    fields: &[Option<String>],
    parameters: &Value,
    field: &Option<String>,
) -> f64 {
    let Value::Array(parameters) = parameters else {
        return f64::NAN;
    };
    ops.iter()
        .zip(fields)
        .enumerate()
        .rev()
        .find(|(_, (op, name))| op.as_str() == "exponential" && *name == field)
        .and_then(|(i, _)| parameters.get(i))
        .filter(|value| truthy(value))
        .map(number)
        .unwrap_or(f64::NAN)
}
fn row_key(
    row: &R,
    fields: &[String],
    custom: Option<&str>,
    budget: &mut Budget,
) -> Result<(String, Vec<R>)> {
    budget.charge(fields.len() + 1)?;
    let keys: Vec<_> = fields.iter().map(|field| row.field(field)).collect();
    let key = if let Some(field) = custom {
        let value = row.field(field);
        value.coercion_work(budget)?;
        value.text()
    } else {
        for value in &keys {
            value.coercion_work(budget)?;
        }
        key(&keys)
    };
    budget.charge(key.len())?;
    Ok((key, keys))
}
struct Group {
    id: String,
    keys: Vec<R>,
    indices: Vec<usize>,
}
fn grouped(
    rows: &[R],
    fields: &[String],
    custom: Option<&str>,
    budget: &mut Budget,
) -> Result<Vec<Group>> {
    let mut lookup = BTreeMap::new();
    let mut output: Vec<Group> = Vec::new();
    for (i, row) in rows.iter().enumerate() {
        let (id, keys) = row_key(row, fields, custom, budget)?;
        let position = if let Some(position) = lookup.get(&id) {
            *position
        } else {
            let position = output.len();
            budget.items(position + 1)?;
            lookup.insert(id.clone(), position);
            output.push(Group {
                id,
                keys,
                indices: Vec::new(),
            });
            position
        };
        output[position].indices.push(i);
    }
    Ok(output)
}
fn property_order(keys: &[String]) -> Vec<String> {
    let index = |key: &String| {
        key.parse::<u32>()
            .ok()
            .filter(|&n| n < u32::MAX && n.to_string() == *key)
    };
    let mut keys = keys.to_vec();
    keys.sort_by(|a, b| match (index(a), index(b)) {
        (Some(a), Some(b)) => a.cmp(&b),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        _ => Ordering::Equal,
    });
    keys
}
fn cross_groups(
    groups: &mut Vec<Group>,
    fields: &[String],
    order: &[String],
    previous: Option<&State>,
    budget: &mut Budget,
) -> Result<()> {
    let count = groups
        .len()
        .saturating_add(previous.map_or(0, |state| state.cells.len()));
    budget.charge(
        count
            .saturating_mul(fields.len() + 1)
            .saturating_mul((count + 1).ilog2() as usize + 1),
    )?;

    let mut domains: Vec<(Vec<String>, BTreeMap<String, R>)> = fields
        .iter()
        .map(|_| (Vec::new(), BTreeMap::new()))
        .collect();
    let mut include = |values: Vec<R>| -> Result<()> {
        for (i, value) in values.into_iter().enumerate() {
            value.coercion_work(budget)?;
            let key = value.text();
            budget.charge(key.len() + 1)?;
            if !domains[i].1.contains_key(&key) {
                domains[i].0.push(key.clone());
            }
            domains[i].1.insert(key, value);
        }
        Ok(())
    };
    if let Some(previous) = previous {
        for key in property_order(&previous.cell_order) {
            include(
                fields
                    .iter()
                    .map(|field| {
                        previous.cells[&key]
                            .tuple
                            .get(field)
                            .unwrap_or(R::Undefined)
                    })
                    .collect(),
            )?;
        }
    }
    let indices: BTreeMap<_, _> = groups
        .iter()
        .enumerate()
        .map(|(i, group)| (group.id.clone(), i))
        .collect();
    for key in property_order(order) {
        include(groups[indices[&key]].keys.clone())?;
    }
    let axes: Vec<Vec<(String, R)>> = domains
        .into_iter()
        .map(|(order, mut values)| {
            property_order(&order)
                .into_iter()
                .map(|key| {
                    let value = values.remove(&key).unwrap();
                    (key, value)
                })
                .collect()
        })
        .collect();
    let count = axes.iter().try_fold(1usize, |n, axis| {
        n.checked_mul(axis.len())
            .ok_or("Aggregate cross product limit exceeded")
    })?;
    budget.charge(count.saturating_mul(fields.len()))?;
    let mut present: std::collections::BTreeSet<_> =
        groups.iter().map(|group| group.id.clone()).collect();
    for n in 0..count {
        let mut ordinal = n;
        let mut digits = vec![0; axes.len()];
        for i in (0..axes.len()).rev() {
            digits[i] = ordinal % axes[i].len();
            ordinal /= axes[i].len();
        }
        let mut id = String::new();
        let mut keys = Vec::new();
        for (i, axis) in axes.iter().enumerate() {
            let (key, value) = &axis[digits[i]];
            if !id.is_empty() {
                id.push('|');
            }
            id.push_str(key);
            keys.push(value.clone());
        }
        budget.charge(id.len())?;
        if present.insert(id.clone()) {
            budget.items(groups.len() + 1)?;
            groups.push(Group {
                id,
                keys,
                indices: Vec::new(),
            });
        }
    }
    Ok(())
}
pub(super) fn transform(
    rows: Vec<R>,
    spec: &Value,
    index: usize,
    join: bool,
    context: &RenderContext,
    budget: &mut Budget,
    pulse: &mut super::Pulse,
) -> Result<Vec<R>> {
    let groupby = names(get(spec, "groupby"));
    let ops = if spec.get("ops").is_some() {
        names(get(spec, "ops"))
    } else {
        vec!["count".into()]
    };
    let accessors = field_accessors(spec, context, budget)?;
    let fields: Vec<_> = accessors
        .iter()
        .map(|field| field.as_ref().map(|field| field.name().to_owned()))
        .collect();
    if fields.len() != ops.len() {
        return Err("Aggregate fields and operations must have matching lengths".into());
    }
    if ops
        .iter()
        .zip(&fields)
        .any(|(op, field)| op != "count" && field.is_none())
    {
        return Err("Non-count aggregate operations require a field".into());
    }
    let aliases = names(get(spec, "as"));
    let outputs: Vec<String> = ops
        .iter()
        .enumerate()
        .map(|(i, op)| {
            aliases
                .get(i)
                .filter(|name| !name.is_empty())
                .cloned()
                .unwrap_or_else(|| {
                    fields[i]
                        .as_ref()
                        .filter(|name| !name.is_empty())
                        .map_or_else(|| op.clone(), |name| format!("{op}_{name}"))
                })
        })
        .collect();
    let custom = spec.get("key").map(text);
    let mut groups = grouped(&rows, &groupby, custom.as_deref(), budget)?;
    if join {
        let computed = compute(&rows, spec, &groups, &accessors, context, budget)?;
        let mut rows = rows;
        for (group, result) in groups.iter().zip(computed) {
            let fields = result.enumerable_fields(budget)?;
            for &index in &group.indices {
                for (key, value) in &fields {
                    rows[index].set_field(&String::from_utf16_lossy(key), value.clone(), budget)?;
                }
            }
        }
        pulse.fields.extend(outputs);
        budget.charge(rows.len())?;
        let graph = context.graph.borrow();
        pulse
            .modified
            .extend(rows.iter().filter_map(|row| graph.tuple_id(row)));
        return Ok(rows);
    }
    let state_key = format!(
        "{}:aggregate:{}:{index}",
        context.scope, context.active_dataset
    );
    let mut measure_fields = Vec::new();
    let mut measure_accessors = Vec::new();
    for ((op, field), accessor) in ops.iter().zip(&fields).zip(&accessors) {
        if op != "count" && !measure_fields.contains(field) {
            measure_fields.push(field.clone());
            measure_accessors.push(accessor.as_ref().unwrap().clone());
        }
    }
    budget.charge(measure_fields.len().saturating_mul(ops.len()))?;
    let decays: Vec<_> = measure_fields
        .iter()
        .map(|field| exponential_rate(&ops, &fields, get(spec, "aggregate_params"), field))
        .collect();
    let mut consumed: std::collections::BTreeSet<_> = groupby.iter().cloned().collect();
    let mut dynamic_datum = false;
    for field in &measure_accessors {
        match field {
            Field::Path(metadata) => {
                let fields = metadata.fields.as_array().unwrap();
                budget.charge(fields.len())?;
                consumed.extend(fields.iter().map(R::text));
            }
            Field::Expression { expression, .. } => {
                budget.charge(expression.datum_fields().len())?;
                consumed.extend(expression.datum_fields().iter().cloned());
                dynamic_datum |= expression.has_dynamic_datum_access();
            }
        }
    }
    budget.charge(groupby.len().saturating_mul(consumed.len()))?;
    let group_indices: Vec<_> = groupby
        .iter()
        .map(|field| consumed.iter().position(|name| name == field).unwrap())
        .collect();
    let store = ops.iter().any(|op| {
        [
            "values", "distinct", "ci0", "ci1", "median", "q1", "q3", "min", "max", "argmin",
            "argmax",
        ]
        .contains(&op.as_str())
    });
    let previous = {
        let states = context.aggregate_states.borrow();
        if let Some(state) = states.get(&state_key) {
            let cost = state
                .inputs
                .values()
                .map(|input| input.consumed.len() + input.values.len() + input.key.len() + 1)
                .sum::<usize>()
                .saturating_add(state.cells.len())
                .saturating_add(state.output.len())
                .saturating_add(state.input_order.len());
            budget.charge(cost)?;
            Some(state.clone())
        } else {
            None
        }
    };
    budget.items(rows.len().saturating_mul(consumed.len().max(1)))?;
    let snapshot = |row: &R, tuple_id: u64, budget: &mut Budget| -> Result<Input> {
        let (key, _) = row_key(row, &groupby, custom.as_deref(), budget)?;
        budget.charge(consumed.len() + measure_fields.len())?;
        Ok(Input {
            tuple_id,
            key,
            consumed: consumed.iter().map(|name| row.field(name)).collect(),
            values: measure_accessors
                .iter()
                .map(|field| field.read(row, context, budget))
                .collect::<Result<_>>()?,
        })
    };
    let mut inputs = BTreeMap::new();
    let mut input_order = Vec::new();
    for row in &rows {
        let (id, tuple_id) = {
            let mut graph = context.graph.borrow_mut();
            (
                graph.stable_id(row, budget)?,
                graph
                    .tuple_id(row)
                    .ok_or("Aggregate input must be ingested")?,
            )
        };
        inputs.insert(id, snapshot(row, tuple_id, budget)?);
        input_order.push(id);
    }
    let rebuild = previous.as_ref().is_some_and(|state| {
        state.definition != *spec
            || state.accessors.len() != accessors.len()
            || state
                .accessors
                .iter()
                .zip(&accessors)
                .any(|(a, b)| match (a, b) {
                    (Some(a), Some(b)) => !a.same(b),
                    (None, None) => false,
                    _ => true,
                })
            || (dynamic_datum && !pulse.fields.is_empty())
            || !pulse.fields.is_disjoint(&consumed)
            || inputs.iter().any(|(id, input)| {
                if pulse.removed.contains(&input.tuple_id) && pulse.added.contains(&input.tuple_id)
                {
                    return false;
                }
                state.inputs.get(id).is_some_and(|old| {
                    old.values.len() != input.values.len()
                        || old
                            .values
                            .iter()
                            .zip(&input.values)
                            .any(|(a, b)| !equal(a, b))
                        || old.consumed.len() != input.consumed.len()
                        || old
                            .consumed
                            .iter()
                            .zip(&input.consumed)
                            .any(|(a, b)| !equal(a, b))
                })
            })
    });
    let mut cells = if rebuild {
        BTreeMap::new()
    } else {
        previous
            .as_ref()
            .map(|state| state.cells.clone())
            .unwrap_or_default()
    };
    let mut cell_order = if rebuild {
        vec![]
    } else {
        previous
            .as_ref()
            .map(|state| state.cell_order.clone())
            .unwrap_or_default()
    };
    let mut touched = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    let mut changes = 0usize;
    let mut apply = |input: &Input, row: Option<&R>, adding, budget: &mut Budget| -> Result<()> {
        changes += 1;
        budget.items(changes)?;
        if !cells.contains_key(&input.key) {
            budget.items(cells.len() + 1)?;
            let tuple = R::object(
                groupby.iter().cloned().zip(
                    group_indices
                        .iter()
                        .map(|&index| input.consumed[index].clone()),
                ),
            );
            let tuple = if rebuild
                && let Some(prior) = previous
                    .as_ref()
                    .and_then(|state| state.cells.get(&input.key))
            {
                context
                    .graph
                    .borrow_mut()
                    .replace_tuple(&prior.tuple, tuple, budget)?
            } else {
                context.graph.borrow_mut().ingest(tuple, budget)?
            };
            budget.charge(decays.len())?;
            cells.insert(input.key.clone(), Cell::new(tuple, &decays, store));
            cell_order.push(input.key.clone());
        }
        cells.get_mut(&input.key).unwrap().apply(
            &input.values,
            row,
            input.tuple_id,
            adding,
            budget,
        )?;
        if seen.insert(input.key.clone()) {
            touched.push(input.key.clone());
        }
        Ok(())
    };
    if !rebuild && let Some(state) = &previous {
        for id in &state.input_order {
            if !inputs.contains_key(id) || pulse.removed.contains(&state.inputs[id].tuple_id) {
                let old = &state.inputs[id];
                let row = context.graph.borrow().live_value(*id);
                if let Some(row) = &row {
                    let input = snapshot(row, old.tuple_id, budget)?;
                    apply(&input, Some(row), false, budget)?;
                } else {
                    apply(old, None, false, budget)?;
                }
            }
        }
    }
    for (id, row) in input_order.iter().zip(&rows) {
        if rebuild
            || pulse.added.contains(&inputs[id].tuple_id)
            || previous
                .as_ref()
                .is_none_or(|state| !state.inputs.contains_key(id))
        {
            apply(&inputs[id], Some(row), true, budget)?;
        }
    }
    let cross = truthy(get(spec, "cross")) && groupby.len() > 1;
    let drop = !cross && !matches!(get(spec, "drop"), Value::Bool(false));
    if cross {
        groups = cell_order
            .iter()
            .map(|id| Group {
                id: id.clone(),
                keys: groupby
                    .iter()
                    .map(|field| cells[id].tuple.get(field).unwrap_or(R::Undefined))
                    .collect(),
                indices: vec![],
            })
            .collect();
        cross_groups(
            &mut groups,
            &groupby,
            &cell_order,
            previous.as_ref().filter(|_| rebuild),
            budget,
        )?;
        for group in groups {
            if !cells.contains_key(&group.id) {
                budget.items(cells.len() + 1)?;
                let tuple = R::object(groupby.iter().cloned().zip(group.keys));
                let tuple = if rebuild
                    && let Some(prior) = previous
                        .as_ref()
                        .and_then(|state| state.cells.get(&group.id))
                {
                    context
                        .graph
                        .borrow_mut()
                        .replace_tuple(&prior.tuple, tuple, budget)?
                } else {
                    context.graph.borrow_mut().ingest(tuple, budget)?
                };
                budget.charge(decays.len())?;
                cells.insert(group.id.clone(), Cell::new(tuple, &decays, store));
                cell_order.push(group.id.clone());
                seen.insert(group.id.clone());
                touched.push(group.id);
            }
        }
    }
    let mut modified = std::collections::BTreeSet::new();
    for key in &touched {
        let cell = cells.get_mut(key).unwrap();
        cell.publish(&ops, &fields, &measure_accessors, &outputs, context, budget)?;
        if !rebuild
            && let Some(prior) = previous.as_ref().and_then(|state| state.cells.get(key))
            && (prior.count != 0 || !drop)
            && (cell.count != 0 || !drop)
        {
            modified.insert(context.graph.borrow().tuple_id(&cell.tuple).unwrap());
        }
    }
    let mut result = previous
        .as_ref()
        .map(|state| state.output.clone())
        .unwrap_or_default();
    if rebuild && let Some(previous) = &previous {
        let removed: std::collections::BTreeSet<_> = previous
            .cells
            .values()
            .filter(|cell| cell.count != 0 || !drop)
            .map(|cell| context.graph.borrow_mut().stable_id(&cell.tuple, budget))
            .collect::<Result<_>>()?;
        let mut retained = Vec::new();
        for row in result {
            if !removed.contains(&context.graph.borrow_mut().stable_id(&row, budget)?) {
                retained.push(row);
            }
        }
        result = retained;
    }
    for key in touched {
        let cell = &cells[&key];
        let added = rebuild
            || previous
                .as_ref()
                .and_then(|state| state.cells.get(&key))
                .is_none_or(|prior| prior.count == 0 && drop);
        if added {
            budget.items(result.len() + 1)?;
            result.push(cell.tuple.clone());
        } else if cell.count == 0 && drop {
            budget.charge(result.len())?;
            result.retain(|row| *row != cell.tuple);
        }
    }
    if pulse.clean && drop {
        cells.retain(|_, cell| cell.count != 0);
        cell_order.retain(|key| cells.contains_key(key));
    }
    budget.items(result.len())?;
    budget.items(context.aggregate_states.borrow().len() + usize::from(previous.is_none()))?;
    context.aggregate_states.borrow_mut().insert(
        state_key,
        State {
            definition: spec.clone(),
            accessors,
            inputs,
            input_order,
            cells,
            output: result.clone(),
            cell_order,
        },
    );
    pulse.fields = groupby.into_iter().chain(outputs).collect();
    pulse.modified = modified;
    Ok(result)
}

fn compute(
    rows: &[R],
    spec: &Value,
    groups: &[Group],
    accessors: &[Option<Field>],
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<Vec<R>> {
    let groupby = names(get(spec, "groupby"));
    let ops = if spec.get("ops").is_some() {
        names(get(spec, "ops"))
    } else {
        vec!["count".into()]
    };
    let fields: Vec<_> = accessors
        .iter()
        .map(|field| field.as_ref().map(|field| field.name().to_owned()))
        .collect();
    if fields.len() != ops.len() {
        return Err("Aggregate fields and operations must have matching lengths".into());
    }
    let aliases = names(get(spec, "as"));
    let outputs: Vec<_> = ops
        .iter()
        .zip(&fields)
        .enumerate()
        .map(|(i, (op, field))| {
            aliases
                .get(i)
                .filter(|name| !name.is_empty())
                .cloned()
                .unwrap_or_else(|| {
                    field
                        .as_ref()
                        .filter(|name| !name.is_empty())
                        .map_or_else(|| op.clone(), |field| format!("{op}_{field}"))
                })
        })
        .collect();
    let mut measure_fields = Vec::new();
    let mut measure_accessors = Vec::new();
    budget.charge(ops.len().saturating_mul(ops.len() + 1))?;
    for ((op, field), accessor) in ops.iter().zip(&fields).zip(accessors) {
        if op != "count" && !measure_fields.contains(field) {
            measure_fields.push(field.clone());
            measure_accessors.push(accessor.as_ref().unwrap().clone());
        }
    }
    let store = ops.iter().any(|op| {
        [
            "values", "distinct", "ci0", "ci1", "median", "q1", "q3", "min", "max", "argmin",
            "argmax",
        ]
        .contains(&op.as_str())
    });
    // JoinAggregate does not declare aggregate_params in its grammar.
    let decays = vec![f64::NAN; measure_fields.len()];
    let mut output = Vec::new();
    for group in groups {
        budget.charge(measure_fields.len() + 1)?;
        let mut cell = Cell::new(
            R::object(groupby.iter().cloned().zip(group.keys.iter().cloned())),
            &decays,
            store,
        );
        for &index in &group.indices {
            let row = &rows[index];
            budget.charge(measure_fields.len())?;
            let values = measure_accessors
                .iter()
                .map(|field| field.read(row, context, budget))
                .collect::<Result<Vec<_>>>()?;
            let id = context
                .graph
                .borrow()
                .tuple_id(row)
                .ok_or("Aggregate input must be ingested")?;
            cell.apply(&values, Some(row), id, true, budget)?;
        }
        cell.publish(&ops, &fields, &measure_accessors, &outputs, context, budget)?;
        output.push(cell.tuple);
    }
    Ok(output)
}

pub(super) fn confidence(
    rows: &[R],
    indices: &[usize],
    fieldname: Option<&str>,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<[R; 2]> {
    budget.charge(indices.len())?;
    let values = indices
        .iter()
        .map(|&i| fieldname.map_or(R::Null, |fieldname| (rows[i]).field(fieldname)))
        .collect::<Vec<_>>();
    confidence_values(values, context, budget)
}
fn confidence_values(
    values: Vec<R>,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<[R; 2]> {
    budget.items(values.len())?;
    budget.charge(values.len())?;
    let values = values
        .into_iter()
        .filter(|v| !matches!(v, R::Null | R::Undefined))
        .map(|v| v.number())
        .filter(|v| !v.is_nan())
        .collect::<Vec<_>>();
    if values.is_empty() {
        return Ok([R::Undefined, R::Undefined]);
    }
    budget.items(1000)?;
    let mut means = Vec::with_capacity(1000);
    for _ in 0..1000 {
        let mut sum = 0.;
        for _ in 0..values.len() {
            let random = (context
                .call_runtime("random", &[], budget)?
                .unwrap_or(R::Number(0.)))
            .number();
            sum += values[(random * values.len() as f64) as usize];
        }
        means.push(sum / values.len() as f64);
    }
    budget.charge(10000)?;
    means.sort_by(f64::total_cmp);
    Ok([
        R::Number(quantile(&means, 0.025)),
        R::Number(quantile(&means, 0.975)),
    ])
}

#[cfg(test)]
mod identity_tests {
    use super::*;
    fn op(s: &str) -> Value {
        mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap()
    }
    fn row(g: &str, x: f64) -> R {
        R::object([("g".into(), R::string(g)), ("x".into(), R::Number(x))])
    }
    fn assert_json(actual: &Value, expected: &Value, label: &str) {
        match (actual, expected) {
            (Value::Object(a), Value::Object(b)) => {
                assert_eq!(a.len(), b.len(), "{label}");
                for (key, value) in b {
                    assert_json(&a.iter().find(|(k, _)| k == key).unwrap().1, value, label);
                }
            }
            (Value::Array(a), Value::Array(b)) => {
                assert_eq!(a.len(), b.len(), "{label}");
                for (a, b) in a.iter().zip(b) {
                    assert_json(a, b, label);
                }
            }
            (Value::Number(a), Value::Null) if !a.is_finite() => {}
            (Value::Number(a), Value::Number(b)) => assert!(
                (a - b).abs() <= 1e-12 * (1. + b.abs()),
                "{label}: {a} != {b}"
            ),
            _ => assert_eq!(actual, expected, "{label}"),
        }
    }
    #[test]
    fn remove_and_add_can_emit_a_new_zero_count_cell() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let spec = op(r#"{"type":"aggregate","key":"k","groupby":["k"]}"#);
        let mut a = R::object([("k".into(), R::string("a"))]);
        crate::data::transform(
            vec![a.clone()],
            std::slice::from_ref(&spec),
            &mut context,
            &mut budget,
        )
        .unwrap();
        a.set_field("k", R::string("c"), &mut budget).unwrap();
        let c = R::object([("k".into(), R::string("c"))]);
        let first = crate::data::transform(
            vec![c.clone()],
            std::slice::from_ref(&spec),
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(
            first
                .iter()
                .map(|r| (r.field("k").text(), r.field("count").number()))
                .collect::<Vec<_>>(),
            vec![("a".into(), 1.), ("c".into(), 0.)]
        );
        let second = crate::data::transform(vec![c], &[spec], &mut context, &mut budget).unwrap();
        assert_eq!(first, second);
    }
    #[test]
    fn non_count_aggregates_require_a_field() {
        for op_name in ["sum", "values", "valid", "mean"] {
            let spec = object([
                ("type".into(), string("aggregate")),
                ("ops".into(), Value::Array(vec![string(op_name)])),
            ]);
            let error = crate::data::transform(
                vec![row("a", 1.)],
                &[spec],
                &mut RenderContext::default(),
                &mut Budget::new(10000, 1000),
            )
            .unwrap_err();
            assert!(error.contains("field"), "{op_name}: {error}");
        }
    }
    #[test]
    fn numeric_membership_is_weak_and_removals_read_live_keys_when_available() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let spec = op(
            r#"{"type":"aggregate","key":"k","groupby":["g"],"drop":false,"ops":["count","sum"],"fields":[null,"x"],"as":["n","sum"]}"#,
        );
        let mut a = R::object([
            ("g".into(), R::string("a")),
            ("k".into(), R::string("a")),
            ("x".into(), R::Number(2.)),
        ]);
        let b = R::object([
            ("g".into(), R::string("b")),
            ("k".into(), R::string("b")),
            ("x".into(), R::Number(10.)),
        ]);
        let R::Object(fields) = &a else { panic!() };
        let weak = Rc::downgrade(fields);
        let first = crate::data::transform(
            vec![a.clone(), b.clone()],
            std::slice::from_ref(&spec),
            &mut context,
            &mut budget,
        )
        .unwrap();
        a.set_field("k", R::string("b"), &mut budget).unwrap();
        let next = crate::data::transform(
            vec![b.clone()],
            std::slice::from_ref(&spec),
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(first, next);
        assert_eq!(next[0].field("n"), R::Number(1.));
        assert_eq!(next[1].field("n"), R::Number(0.));
        drop(a);
        assert!(weak.upgrade().is_none());
        drop(b);
        let next = crate::data::transform(vec![], &[spec], &mut context, &mut budget).unwrap();
        assert_eq!(next[1].field("n"), R::Number(-1.));
        assert_eq!(next[1].field("sum"), R::Number(-2.));
    }
    #[test]
    fn tuple_store_arrays_preserve_addition_aliases_and_replace_on_removal() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let spec = op(
            r#"{"type":"aggregate","ops":["values","count"],"fields":["x",null],"as":["rows","n"]}"#,
        );
        let a = row("a", 1.);
        let b = row("a", 2.);
        let first = crate::data::transform(
            vec![a.clone()],
            std::slice::from_ref(&spec),
            &mut context,
            &mut budget,
        )
        .unwrap();
        let values = first[0].field("rows");
        let next = crate::data::transform(
            vec![a, b.clone()],
            std::slice::from_ref(&spec),
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(first, next);
        assert_eq!(values, next[0].field("rows"));
        assert_eq!(values.as_array().unwrap().len(), 2);
        let next = crate::data::transform(vec![b], &[spec], &mut context, &mut budget).unwrap();
        assert_eq!(first, next);
        assert_ne!(values, next[0].field("rows"));
        assert_eq!(values.as_array().unwrap().len(), 2);
        assert_eq!(next[0].field("rows").as_array().unwrap().len(), 1);
    }
    #[test]
    fn count_only_aggregation_does_not_keep_discarded_formula_cycles_alive() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let input = R::object([]);
        let R::Object(fields) = &input else { panic!() };
        let weak = Rc::downgrade(fields);
        let Value::Array(ops) =
            op(r#"[{"type":"formula","expr":"datum","as":"self"},{"type":"aggregate"}]"#)
        else {
            panic!()
        };
        let result = crate::data::transform(vec![input], &ops, &mut context, &mut budget).unwrap();
        context.graph.borrow_mut().collect(&mut budget).unwrap();
        assert!(weak.upgrade().is_none());
        assert_eq!(result[0].field("count"), R::Number(1.));
    }
    #[test]
    fn retained_custom_key_cells_obey_item_limits() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 100);
        let spec = op(r#"{"type":"aggregate","key":"k"}"#);
        let mut a = R::object([("k".into(), R::string("a"))]);
        crate::data::transform(
            vec![a.clone()],
            std::slice::from_ref(&spec),
            &mut context,
            &mut budget,
        )
        .unwrap();
        a.set_field("k", R::string("b"), &mut budget).unwrap();
        crate::data::transform(
            vec![],
            std::slice::from_ref(&spec),
            &mut context,
            &mut budget,
        )
        .unwrap();
        let b = R::object([("k".into(), R::string("c"))]);
        let error =
            crate::data::transform(vec![b], &[spec], &mut context, &mut Budget::new(100000, 2))
                .unwrap_err();
        assert!(error.contains("item limit"), "{error}");
        assert!(
            context
                .aggregate_states
                .borrow()
                .values()
                .all(|state| state.cells.len() == 2)
        );
    }

    #[test]
    fn joinaggregate_exponential_has_no_parameter_in_its_grammar() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let input = vec![row("a", 1.), row("a", 2.)];
        let result=crate::data::transform(input.clone(),&[op(r#"{"type":"joinaggregate","fields":["x","x"],"ops":["exponential","exponentialb"],"aggregate_params":[0.5,0.5],"as":["a","b"]}"#)],&mut context,&mut budget).unwrap();
        assert_eq!(input, result);
        for row in result {
            assert!(row.field("a").number().is_nan());
            assert!(row.field("b").number().is_nan());
        }
    }
    #[test]
    fn exponential_parameters_match_recorded_add_remove_and_rebuild_states() {
        let Value::Array(cases) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/exponential-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        for case in cases {
            let mut context = RenderContext::default();
            let mut budget = Budget::new(1000000, 10000);
            let mut rows =
                crate::data::read_values(get(&case, "source").clone(), &Value::Null, &mut budget)
                    .unwrap();
            let mut first = None;
            let Value::Array(stages) = get(&case, "stages") else {
                panic!()
            };
            for (stage, expected) in stages.iter().enumerate() {
                let mut pulse = Pulse::default();
                match stage {
                    1 => {
                        rows.remove(0);
                    }
                    2 => rows.push(R::object([("x".into(), R::Number(8.))])),
                    3 => {
                        rows[0].set_field("x", R::Number(3.), &mut budget).unwrap();
                        pulse.fields.insert("x".into());
                        pulse
                            .modified
                            .insert(context.graph.borrow().tuple_id(&rows[0]).unwrap());
                    }
                    4 => rows.clear(),
                    _ => {}
                }
                let result = crate::data::transform_with_pulse(
                    rows.clone(),
                    std::slice::from_ref(get(&case, "op")),
                    &mut context,
                    &mut budget,
                    &mut pulse,
                )
                .unwrap_or_else(|e| panic!("{}: {e}", text(get(&case, "name"))));
                let original = first.get_or_insert_with(|| result[0].clone());
                assert_eq!(result[0] == *original, truthy(get(expected, "same")));
                let Value::Array(values) = get(expected, "values") else {
                    panic!()
                };
                for (i, expected) in values.iter().enumerate() {
                    let actual = result[0].field(&format!("r{i}"));
                    match expected.get("$number").map(text).as_deref() {
                        Some("undefined") => assert_eq!(actual, R::Undefined),
                        Some("NaN") => assert!(actual.number().is_nan()),
                        Some("Infinity") => assert_eq!(actual, R::Number(f64::INFINITY)),
                        Some("-Infinity") => assert_eq!(actual, R::Number(f64::NEG_INFINITY)),
                        _ => assert!(
                            (actual.number() - number(expected)).abs() < 1e-12,
                            "{} stage {stage}: {:?} != {:?}",
                            text(get(&case, "name")),
                            actual,
                            expected
                        ),
                    }
                }
            }
        }
    }
    #[test]
    fn custom_key_removals_route_using_the_current_key_and_keep_cell_identity() {
        let Value::Array(cases) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/aggregate-incremental-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        for case in cases {
            let mut context = RenderContext::default();
            let mut budget = Budget::new(1000000, 10000);
            let mut rows =
                crate::data::read_values(get(&case, "source").clone(), &Value::Null, &mut budget)
                    .unwrap();
            let a = rows[0].clone();
            let b = rows[2].clone();
            let mut original = vec![];
            let Value::Array(stages) = get(&case, "stages") else {
                panic!()
            };
            for (stage, expected) in stages.iter().enumerate() {
                let mut pulse = Pulse::default();
                match stage {
                    1 => {
                        let mut a = a.clone();
                        a.set_field(
                            "k",
                            R::from_value(get(&case, "destination"), &mut budget, 0).unwrap(),
                            &mut budget,
                        )
                        .unwrap();
                        pulse.fields.insert("k".into());
                        pulse
                            .modified
                            .insert(context.graph.borrow().tuple_id(&a).unwrap());
                    }
                    2 => rows.retain(|r| *r != a),
                    3 => rows.retain(|r| *r != b),
                    4 => rows.push(R::object([
                        ("g".into(), R::string("a")),
                        ("k".into(), R::string("a")),
                        ("x".into(), R::Number(6.)),
                    ])),
                    _ => {}
                }
                let result = crate::data::transform_with_pulse(
                    rows.clone(),
                    std::slice::from_ref(get(&case, "spec")),
                    &mut context,
                    &mut budget,
                    &mut pulse,
                )
                .unwrap();
                if stage == 0 {
                    original = result.clone();
                }
                let actual = Value::Array(
                    result
                        .iter()
                        .map(|row| {
                            object([
                                ("same".into(), Value::Bool(original.contains(row))),
                                (
                                    "row".into(),
                                    row.clone().into_value(&mut budget, 0).unwrap(),
                                ),
                            ])
                        })
                        .collect(),
                );
                assert_json(
                    &actual,
                    expected,
                    &format!("{} stage {stage}", text(get(&case, "name"))),
                );
            }
        }
    }

    #[test]
    fn retained_empty_groups_modify_downstream_formulas_on_removal_and_reentry() {
        let Value::Array(ops) = op(
            r#"[{"type":"aggregate","groupby":["g"],"drop":false,"fields":["x"],"ops":["sum"],"as":["sum"]},{"type":"formula","expr":"isValid(datum.sum)?datum.sum:-1","as":"n"}]"#,
        ) else {
            panic!()
        };
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let a = row("a", 1.);
        let b = row("b", 2.);
        let initial =
            crate::data::transform(vec![a, b.clone()], &ops, &mut context, &mut budget).unwrap();
        let empty =
            crate::data::transform(vec![b.clone()], &ops, &mut context, &mut budget).unwrap();
        assert_eq!(empty, initial);
        assert_eq!(empty[0].field("n"), R::Number(-1.));
        let restored =
            crate::data::transform(vec![b, row("a", 3.)], &ops, &mut context, &mut budget).unwrap();
        assert_eq!(restored, initial);
        assert_eq!(restored[0].field("n"), R::Number(3.));
    }

    #[test]
    fn bootstrap_recomputes_only_affected_groups_and_reports_their_ids() {
        let spec = op(
            r#"{"type":"aggregate","groupby":["g"],"fields":["x","x"],"ops":["ci0","ci1"],"as":["lo","hi"]}"#,
        );
        let mut context = RenderContext::default();
        let expected = RenderContext::default();
        let mut budget = Budget::new(1000000, 10000);
        let mut rows = vec![row("a", 1.), row("a", 5.), row("b", 10.), row("b", 20.)];
        let mut prior = Vec::new();
        for (stage, draws) in [4000, 0, 3000, 2000, 4000, 0].into_iter().enumerate() {
            let mut pulse = Pulse::default();
            match stage {
                1 => {
                    rows[0].set_field("z", R::Number(1.), &mut budget).unwrap();
                    pulse.fields.insert("z".into());
                    pulse
                        .modified
                        .insert(context.graph.borrow().tuple_id(&rows[0]).unwrap());
                }
                2 => rows.push(row("a", 9.)),
                3 => {
                    rows.remove(0);
                }
                4 => {
                    rows[0].set_field("x", R::Number(6.), &mut budget).unwrap();
                    pulse.fields.insert("x".into());
                    pulse
                        .modified
                        .insert(context.graph.borrow().tuple_id(&rows[0]).unwrap());
                }
                5 => rows.retain(|row| row.field("g").text() != "a"),
                _ => {}
            }
            let result = crate::data::transform_with_pulse(
                rows.clone(),
                std::slice::from_ref(&spec),
                &mut context,
                &mut budget,
                &mut pulse,
            )
            .unwrap();
            for _ in 0..draws {
                expected.call_runtime("random", &[], &mut budget).unwrap();
            }
            assert_eq!(
                context.random.get(),
                expected.random.get(),
                "stage {stage}: random draws"
            );
            if stage == 2 || stage == 3 {
                assert_eq!(result[0], prior[0]);
                assert_eq!(result[1], prior[1]);
                assert_eq!(
                    pulse.modified,
                    [context.graph.borrow().tuple_id(&result[0]).unwrap()]
                        .into_iter()
                        .collect()
                );
            } else {
                assert!(
                    pulse.modified.is_empty(),
                    "stage {stage}: {:?}",
                    pulse.modified
                );
            }
            prior = result;
        }
    }

    #[test]
    fn default_window_and_dotbin_output_names_reach_downstream_aggregate_pulses() {
        for (transform, field) in [
            (r#"{"type":"window","ops":["row_number"]}"#, "row_number"),
            (r#"{"type":"dotbin","field":"x","step":1}"#, "bin"),
        ] {
            let mut context = RenderContext::default();
            let mut budget = Budget::new(100000, 10000);
            let row = row("a", 1.);
            let aggregate = object([
                ("type".into(), string("aggregate")),
                ("fields".into(), Value::Array(vec![string(field)])),
                ("ops".into(), Value::Array(vec![string("sum")])),
            ]);
            let ops = vec![op(transform), aggregate];
            let first =
                crate::data::transform(vec![row.clone()], &ops, &mut context, &mut budget).unwrap();
            let second =
                crate::data::transform(vec![row], &ops, &mut context, &mut budget).unwrap();
            assert_ne!(first[0], second[0], "{field}");
            assert_eq!(
                context.graph.borrow().tuple_id(&first[0]),
                context.graph.borrow().tuple_id(&second[0])
            );
        }
    }
    #[test]
    fn explicit_modified_fields_and_clean_pulses_preserve_upstream_identity_rules() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let aggregate =
            op(r#"{"type":"aggregate","groupby":["g"],"fields":["x"],"ops":["sum"],"as":["n"]}"#);
        let count = op(r#"{"type":"aggregate","groupby":["g"],"ops":["count"],"as":["n"]}"#);
        let row = row("a", 1.);
        context.active_dataset = "sum".into();
        let first = crate::data::transform(
            vec![row.clone()],
            std::slice::from_ref(&aggregate),
            &mut context,
            &mut budget,
        )
        .unwrap();
        let mut pulse = crate::data::Pulse {
            fields: ["x".into()].into_iter().collect(),
            clean: false,
            ..Default::default()
        };
        let second = crate::data::transform_with_pulse(
            vec![row.clone()],
            std::slice::from_ref(&aggregate),
            &mut context,
            &mut budget,
            &mut pulse,
        )
        .unwrap();
        assert_ne!(first[0], second[0]);
        assert_eq!(
            context.graph.borrow().tuple_id(&first[0]),
            context.graph.borrow().tuple_id(&second[0])
        );
        context.active_dataset = "count".into();
        let counted = crate::data::transform(
            vec![row.clone()],
            std::slice::from_ref(&count),
            &mut context,
            &mut budget,
        )
        .unwrap();
        let mut pulse = crate::data::Pulse {
            fields: ["x".into()].into_iter().collect(),
            clean: false,
            ..Default::default()
        };
        let unchanged = crate::data::transform_with_pulse(
            vec![row.clone()],
            std::slice::from_ref(&count),
            &mut context,
            &mut budget,
            &mut pulse,
        )
        .unwrap();
        assert_eq!(counted, unchanged);
        let mut pulse = crate::data::Pulse {
            clean: true,
            ..Default::default()
        };
        crate::data::transform_with_pulse(
            vec![],
            std::slice::from_ref(&count),
            &mut context,
            &mut budget,
            &mut pulse,
        )
        .unwrap();
        let restored =
            crate::data::transform(vec![row], &[count], &mut context, &mut budget).unwrap();
        assert_ne!(
            context.graph.borrow().tuple_id(&restored[0]),
            context.graph.borrow().tuple_id(&counted[0])
        );
    }
    #[test]
    fn aggregate_operator_state_is_isolated_by_scope_dataset_and_index() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let op = op(r#"{"type":"aggregate","groupby":["g"],"ops":["count"],"as":["n"]}"#);
        let row = row("a", 1.);
        let mut ids = Vec::new();
        for (scope, dataset) in [("$", "a"), ("$", "b"), ("$/child", "a")] {
            context.scope = scope.into();
            context.active_dataset = dataset.into();
            let out = crate::data::transform(
                vec![row.clone()],
                &[op.clone(), op.clone()],
                &mut context,
                &mut budget,
            )
            .unwrap();
            ids.push(context.graph.borrow().tuple_id(&out[0]).unwrap());
        }
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), 3);
        assert_eq!(context.aggregate_states.borrow().len(), 6);
        context.scope = "$".into();
        context.prune_scopes(&mut budget).unwrap();
        assert_eq!(context.aggregate_states.borrow().len(), 4);
    }
    #[test]
    fn membership_updates_reuse_groups_but_consumed_field_updates_replace_with_same_id() {
        let mut context = RenderContext {
            active_dataset: "totals".into(),
            ..Default::default()
        };
        let mut budget = Budget::new(100000, 10000);
        let aggregate = op(
            r#"{"type":"aggregate","groupby":["g"],"fields":["x"],"ops":["sum"],"as":["total"]}"#,
        );
        let mut a = row("a", 1.);
        let b = row("b", 2.);
        let c = row("a", 3.);
        let first = crate::data::transform(
            vec![a.clone(), b.clone()],
            std::slice::from_ref(&aggregate),
            &mut context,
            &mut budget,
        )
        .unwrap();
        let second = crate::data::transform(
            vec![a.clone(), b.clone(), c.clone()],
            std::slice::from_ref(&aggregate),
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(first[0], second[0]);
        assert_eq!(first[1], second[1]);
        assert_eq!(first[0].field("total"), R::Number(4.));
        a.set_field("x", R::Number(5.), &mut budget).unwrap();
        let third = crate::data::transform(
            vec![a.clone(), b.clone(), c.clone()],
            std::slice::from_ref(&aggregate),
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_ne!(third[0], second[0]);
        assert_ne!(third[1], second[1]);
        for i in 0..2 {
            assert_eq!(
                context.graph.borrow().tuple_id(&third[i]),
                context.graph.borrow().tuple_id(&second[i])
            );
        }
        assert_eq!(third[0].field("total"), R::Number(8.));
        assert_eq!(second[0].field("total"), R::Number(4.));
        a.set_field("unrelated", R::Bool(true), &mut budget)
            .unwrap();
        let fourth = crate::data::transform(
            vec![a, b, c],
            std::slice::from_ref(&aggregate),
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(third, fourth);
        let empty = crate::data::transform(
            vec![],
            std::slice::from_ref(&aggregate),
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert!(empty.is_empty());
        let restored =
            crate::data::transform(vec![row("a", 9.)], &[aggregate], &mut context, &mut budget)
                .unwrap();
        assert_eq!(restored[0], fourth[0]);
        assert_eq!(fourth[0].field("total"), R::Number(9.));
    }
}

#[cfg(test)]
mod option_tests {
    use super::*;
    fn json(s: &str) -> Value {
        mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap()
    }
    fn rows(s: &str, budget: &mut Budget) -> Vec<R> {
        crate::data::read_data(s, &Value::Null, budget).unwrap()
    }
    #[test]
    fn cross_generates_ordered_empty_cells_and_retains_them_after_removals() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(1000000, 10000);
        let spec = json(
            r#"{"type":"aggregate","groupby":["a","b"],"cross":true,"drop":true,"fields":[null,"x","x"],"ops":["count","sum","mean"],"as":["n","sum","mean"]}"#,
        );
        let input = rows(
            r#"[{"a":"b","b":2,"x":3},{"a":"a","b":1,"x":4}]"#,
            &mut budget,
        );
        let output = crate::data::transform(
            input,
            std::slice::from_ref(&spec),
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(output.len(), 4);
        assert_eq!(
            output
                .iter()
                .map(|r| (
                    r.field("a").text(),
                    r.field("b").number(),
                    r.field("n").number()
                ))
                .collect::<Vec<_>>(),
            vec![
                ("b".into(), 2., 1.),
                ("a".into(), 1., 1.),
                ("b".into(), 1., 0.),
                ("a".into(), 2., 0.)
            ]
        );
        assert_eq!(output[2].get("sum"), Some(R::Undefined));
        assert_eq!(output[3].get("mean"), Some(R::Undefined));
        let empty = crate::data::transform(
            vec![],
            std::slice::from_ref(&spec),
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(empty, output);
        assert!(
            empty
                .iter()
                .all(|r| r.field("n") == R::Number(0.) && r.field("sum") == R::Undefined)
        );
        let mut bounded = RenderContext::default();
        let mut tiny = Budget::new(100000, 5);
        let input = rows(
            r#"[{"a":"a","b":1},{"a":"b","b":2},{"a":"c","b":3}]"#,
            &mut budget,
        );
        assert!(crate::data::transform(input, &[spec], &mut bounded, &mut tiny).is_err());
    }
    #[test]
    fn custom_keys_keep_cell_identity_separate_from_displayed_group_labels() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let spec = json(
            r#"{"type":"aggregate","groupby":["g"],"key":"k","fields":["x"],"ops":["sum"],"as":["s"]}"#,
        );
        let input = rows(
            r#"[{"g":"a","k":"same","x":1},{"g":"b","k":"same","x":2},{"g":"a","k":"other","x":3}]"#,
            &mut budget,
        );
        let output = crate::data::transform(
            input.clone(),
            std::slice::from_ref(&spec),
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(output.len(), 2);
        assert_eq!(output[0].field("g"), R::string("a"));
        assert_eq!(output[0].field("s"), R::Number(3.));
        assert_eq!(output[1].field("s"), R::Number(3.));
        assert_ne!(
            context.graph.borrow().tuple_id(&output[0]),
            context.graph.borrow().tuple_id(&output[1])
        );
        let after = crate::data::transform(input[1..].to_vec(), &[spec], &mut context, &mut budget)
            .unwrap();
        assert_eq!(after[0], output[0]);
        assert_eq!(after[0].field("g"), R::string("a"));
        assert_eq!(after[0].field("s"), R::Number(2.));
        let joined=crate::data::transform(input,&[json(r#"{"type":"joinaggregate","groupby":["g"],"key":"k","fields":["x"],"ops":["sum"],"as":["s"]}"#)],&mut context,&mut budget).unwrap();
        assert_eq!(joined[1].field("g"), R::string("a"));
        assert_eq!(joined[1].field("s"), R::Number(3.));
    }
    #[test]
    fn cross_rebuild_unions_previous_domains_and_preserves_js_key_coercion_order() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(1000000, 10000);
        let spec = json(r#"{"type":"aggregate","groupby":["a","b"],"cross":true}"#);
        let input = rows(r#"[{"a":"b","b":2},{"a":"a","b":1}]"#, &mut budget);
        let first = crate::data::transform(
            input,
            std::slice::from_ref(&spec),
            &mut context,
            &mut budget,
        )
        .unwrap();
        let next = rows(r#"[{"a":"c","b":3}]"#, &mut budget);
        let mut pulse = Pulse {
            fields: ["a".into(), "b".into()].into_iter().collect(),
            ..Default::default()
        };
        let second = crate::data::transform_with_pulse(
            next,
            std::slice::from_ref(&spec),
            &mut context,
            &mut budget,
            &mut pulse,
        )
        .unwrap();
        assert_eq!(
            second
                .iter()
                .map(|row| (row.field("a").text(), row.field("b").number()))
                .collect::<Vec<_>>(),
            vec![
                ("c".into(), 3.),
                ("b".into(), 1.),
                ("b".into(), 2.),
                ("b".into(), 3.),
                ("a".into(), 1.),
                ("a".into(), 2.),
                ("a".into(), 3.),
                ("c".into(), 1.),
                ("c".into(), 2.)
            ]
        );
        assert_ne!(first[0], second[2]);
        assert_eq!(
            context.graph.borrow().tuple_id(&first[0]),
            context.graph.borrow().tuple_id(&second[2])
        );
        let input = rows(
            r#"[{"a":"","b":"x"},{"a":1,"b":"y"},{"a":"1","b":"z"}]"#,
            &mut budget,
        );
        let output =
            crate::data::transform(input, &[spec], &mut RenderContext::default(), &mut budget)
                .unwrap();
        assert_eq!(
            output
                .iter()
                .map(|row| (
                    row.field("a").text(),
                    row.field("b").text(),
                    row.field("count").number()
                ))
                .collect::<Vec<_>>(),
            vec![
                ("".into(), "x".into(), 1.),
                ("1".into(), "y".into(), 1.),
                ("1".into(), "z".into(), 1.),
                ("1".into(), "x".into(), 0.),
                ("".into(), "x".into(), 0.),
                ("".into(), "y".into(), 0.),
                ("".into(), "z".into(), 0.)
            ]
        );
    }
    #[test]
    fn cross_with_custom_key_preserves_distinct_synthetic_cell() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let input = rows(r#"[{"a":"x","b":"y","k":"custom"}]"#, &mut budget);
        let output = crate::data::transform(
            input,
            &[json(
                r#"{"type":"aggregate","groupby":["a","b"],"key":"k","cross":true}"#,
            )],
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(output.len(), 2);
        assert_eq!(output[0].field("count"), R::Number(1.));
        assert_eq!(output[1].field("count"), R::Number(0.));
        assert_ne!(output[0], output[1]);
    }
}

#[cfg(test)]
mod descriptor_tests {
    use super::*;
    fn parse(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }
    #[test]
    fn expression_fields_preserve_stored_tuple_identity_after_removal_and_in_join() {
        // Vega 6.5.0: min/argmin of -x are -5/x5, then -3/x3 after removal.
        for kind in ["aggregate", "joinaggregate"] {
            let mut context = RenderContext::default();
            let mut budget = Budget::new(100000, 1000);
            let rows = [1., 3., 5.]
                .into_iter()
                .map(|x| R::object([("x".into(), R::Number(x))]))
                .collect::<Vec<_>>();
            let mut op = parse(
                r#"{"type":"aggregate","fields":[{"expr":"-datum.x"},{"expr":"-datum.x"}],"ops":["min","argmin"],"as":["min","row"]}"#,
            );
            crate::value::set_field(&mut op, "type", string(kind)).unwrap();
            let first = crate::data::transform(
                rows.clone(),
                std::slice::from_ref(&op),
                &mut context,
                &mut budget,
            )
            .unwrap();
            assert_eq!(first[0].field("min"), R::Number(-5.));
            assert_eq!(first[0].field("row"), rows[2]);
            let next = crate::data::transform(rows[..2].to_vec(), &[op], &mut context, &mut budget)
                .unwrap();
            assert_eq!(next[0].field("min"), R::Number(-3.));
            assert_eq!(next[0].field("row"), rows[1]);
            if kind == "joinaggregate" {
                assert_eq!(next, rows[..2]);
            }
        }
    }
    #[test]
    fn equal_expression_results_still_rebuild_on_changed_referenced_signal() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 1000);
        context.signals.insert("factor".into(), R::Number(2.));
        let rows = [1., 3.]
            .into_iter()
            .map(|x| R::object([("x".into(), R::Number(x))]))
            .collect::<Vec<_>>();
        let op = parse(
            r#"{"type":"aggregate","fields":[{"expr":"floor(factor)*datum.x"}],"ops":["sum"]}"#,
        );
        let first = crate::data::transform(
            rows.clone(),
            std::slice::from_ref(&op),
            &mut context,
            &mut budget,
        )
        .unwrap();
        let id = context.graph.borrow().tuple_id(&first[0]);
        context.signals.insert("factor".into(), R::Number(2.1));
        let next = crate::data::transform(rows, &[op], &mut context, &mut budget).unwrap();
        assert_eq!(next[0].field("sum"), R::Number(8.));
        assert_ne!(next[0], first[0]);
        assert_eq!(context.graph.borrow().tuple_id(&next[0]), id);
    }
    #[test]
    fn inherited_dynamic_fields_keep_the_declaring_scope_while_expressions_use_local_signals() {
        let mut root = RenderContext::default();
        let mut budget = Budget::new(100000, 1000);
        root.signals.insert("field".into(), R::string("x"));
        let declarations = parse(
            r#"{"data":[{"transform":[{"type":"aggregate","fields":[{"signal":"field"}]}]}]}"#,
        );
        crate::data::register_fields(&declarations, &root, &mut budget).unwrap();
        crate::data::resolve_fields(&root, &mut budget).unwrap();
        let mut child = root.clone();
        child.scope = "$/child".into();
        child.signals.insert("field".into(), R::string("y"));
        child.signals.insert("factor".into(), R::Number(3.));
        let op = parse(
            r#"{"type":"aggregate","fields":[{"signal":"field","as":"ignored"},{"expr":"datum.y*factor"}],"ops":["sum","sum"]}"#,
        );
        let rows = vec![R::object([
            ("x".into(), R::Number(1.)),
            ("y".into(), R::Number(10.)),
        ])];
        let output = crate::data::transform(rows, &[op], &mut child, &mut budget).unwrap();
        assert_eq!(output[0].field("sum_x"), R::Number(1.));
        assert_eq!(output[0].field("sum"), R::Number(30.));
    }
    #[test]
    fn descriptor_evaluation_obeys_limits_before_join_mutates_rows() {
        for (source, operations, items) in
            [("sequence(0,10000)", 100000, 100), ("datum.x * 2", 0, 100)]
        {
            let mut context = RenderContext::default();
            let row = R::object([("x".into(), R::Number(1.))]);
            let mut op = parse(
                r#"{"type":"joinaggregate","fields":[{"expr":""}],"ops":["sum"],"as":["out"]}"#,
            );
            if let Value::Array(fields) = op.get("fields").unwrap() {
                let mut fields = fields.clone();
                crate::value::set_field(&mut fields[0], "expr", string(source)).unwrap();
                crate::value::set_field(&mut op, "fields", Value::Array(fields)).unwrap();
            }
            assert!(
                crate::data::transform(
                    vec![row.clone()],
                    &[op],
                    &mut context,
                    &mut Budget::new(operations, items)
                )
                .unwrap_err()
                .contains("limit")
            );
            assert_eq!(row.get("out"), None);
        }
    }
    #[test]
    fn field_descriptors_match_recorded_names_values_updates_and_tuple_identity() {
        let Value::Array(cases) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/aggregate-field-descriptors-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        for case in cases {
            let name = text(case.get("name").unwrap());
            let spec = case.get("spec").unwrap();
            let mut budget = Budget::new(1000000, 10000);
            let mut context =
                crate::prepare::prepare(spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
            let Value::Array(steps) = case.get("steps").unwrap() else {
                panic!()
            };
            for step in steps {
                let previous = context.datasets["out"][0].clone();
                let previous_id = context.graph.borrow().tuple_id(&previous);
                let Value::Object(signals) = step.get("signals").unwrap() else {
                    panic!()
                };
                for (key, value) in signals {
                    let key = String::from_utf16_lossy(key);
                    let value = R::from_value(value, &mut budget, 0).unwrap();
                    context.signals.insert(key.clone(), value.clone());
                    context
                        .state
                        .as_ref()
                        .unwrap()
                        .borrow_mut()
                        .signals
                        .get_mut("$")
                        .unwrap()
                        .insert(key, value);
                }
                crate::prepare::refresh(&mut context, spec, &mut budget).unwrap();
                let actual = R::array(context.datasets["out"].clone())
                    .into_value(&mut budget, 0)
                    .unwrap();
                assert_eq!(actual, *step.get("output").unwrap(), "{name}: {step:?}");
                let current = &context.datasets["out"][0];
                if let Some(Value::Bool(same)) = step.get("same") {
                    assert_eq!(previous == *current, *same, "{name}: output reference");
                }
                if let Some(Value::Bool(same)) = step.get("sameTupleId") {
                    assert_eq!(
                        previous_id == context.graph.borrow().tuple_id(current),
                        *same,
                        "{name}: tuple ID"
                    );
                }
                if name == "expr_extremes" {
                    assert_eq!(current.field("lo"), context.datasets["source"][1]);
                    assert_eq!(current.field("hi"), context.datasets["source"][0]);
                }
            }
        }
    }
}
