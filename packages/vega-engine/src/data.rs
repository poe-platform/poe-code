use crate::{
    Budget,
    context::RenderContext,
    expression::{Expression, RuntimeValue as R},
    value::{Value, field, number, object, set_field, string, text, truthy},
};
use std::{cmp::Ordering, collections::BTreeMap, rc::Rc};
#[path = "data_aggregate.rs"]
pub(crate) mod aggregate;
#[path = "data_fields.rs"]
pub(crate) mod fields;
pub use fields::{register_fields, resolve_fields};
#[path = "data_bin.rs"]
pub(crate) mod bin;
#[path = "data_formula.rs"]
pub(crate) mod formula;
#[path = "data_identifier.rs"]
pub(crate) mod identifier;
#[path = "data_read.rs"]
mod read;
#[path = "data_reshape.rs"]
mod reshape;
#[path = "data_statistics.rs"]
mod statistics;
#[path = "data_window.rs"]
mod window;
pub(crate) use read::{ReadError, read_loaded, read_runtime};
pub use read::{read_data, read_values};
#[path = "data_density.rs"]
mod density;
#[path = "data_geo.rs"]
pub mod geo;
#[path = "data_heatmap.rs"]
mod heatmap;
#[path = "data_hierarchy.rs"]
pub mod hierarchy;
#[path = "data_layout.rs"]
mod layout;
pub(crate) use layout::force;
#[path = "data_pack.rs"]
mod pack;
#[path = "data_path.rs"]
mod path;
#[path = "data_spatial.rs"]
mod spatial;
#[path = "data_time.rs"]
mod time;
#[path = "data_topology.rs"]
mod topology;
type Result<T> = std::result::Result<T, String>;
#[cfg(test)]
mod tuple_tests {
    use super::*;
    #[test]
    fn identifier_preserves_authored_values_and_shares_one_view_counter() {
        let op = mcp_protocol_rust::json::parse(
            br#"{"type":"identifier","as":"id"}"#,
            Default::default(),
        )
        .unwrap();
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let rows = vec![
            R::object([("id".into(), R::Number(7.))]),
            R::object([("id".into(), R::Number(0.))]),
            R::object([("id".into(), R::Bool(false))]),
            R::object([("id".into(), R::string(""))]),
            R::object([("id".into(), R::Null)]),
            R::object([]),
        ];
        context.active_dataset = "a".into();
        let result = transform(
            rows.clone(),
            std::slice::from_ref(&op),
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(result, rows);
        assert_eq!(
            result
                .iter()
                .map(|row| row.field("id").number())
                .collect::<Vec<_>>(),
            vec![7., 1., 2., 3., 4., 5.]
        );
        context.active_dataset = "b".into();
        let result = transform(
            vec![R::object([])],
            std::slice::from_ref(&op),
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(result[0].field("id"), R::Number(6.));
        let mut child = context.clone();
        child.scope = "$/group".into();
        child.active_dataset = "nested".into();
        let result = transform(
            vec![R::object([])],
            std::slice::from_ref(&op),
            &mut child,
            &mut budget,
        )
        .unwrap();
        assert_eq!(result[0].field("id"), R::Number(7.));
        let result = transform(
            vec![R::object([])],
            &[op],
            &mut RenderContext::default(),
            &mut budget,
        )
        .unwrap();
        assert_eq!(result[0].field("id"), R::Number(1.));
    }
    #[test]
    fn identifier_processes_additions_not_modified_retained_rows() {
        let op = mcp_protocol_rust::json::parse(
            br#"{"type":"identifier","as":"id"}"#,
            Default::default(),
        )
        .unwrap();
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let mut a = R::object([("id".into(), R::Number(99.))]);
        let b = R::object([]);
        transform(
            vec![a.clone()],
            std::slice::from_ref(&op),
            &mut context,
            &mut budget,
        )
        .unwrap();
        a.set_field("id", R::Number(0.), &mut budget).unwrap();
        transform(
            vec![a.clone(), b.clone()],
            std::slice::from_ref(&op),
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(a.field("id"), R::Number(0.));
        assert_eq!(b.field("id"), R::Number(1.));
        transform(
            vec![b.clone()],
            std::slice::from_ref(&op),
            &mut context,
            &mut budget,
        )
        .unwrap();
        transform(vec![a.clone(), b], &[op], &mut context, &mut budget).unwrap();
        assert_eq!(a.field("id"), R::Number(2.));
    }

    #[test]
    fn formula_reflows_on_parameters_but_visits_only_modified_input_tuples() {
        let op = mcp_protocol_rust::json::parse(
            br#"{"type":"formula","expr":"datum.x+amount","as":"x"}"#,
            Default::default(),
        )
        .unwrap();
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        context.signals.insert("amount".into(), R::Number(1.));
        let mut a = R::object([("x".into(), R::Number(1.))]);
        let b = R::object([("x".into(), R::Number(2.))]);
        transform(
            vec![a.clone(), b.clone()],
            std::slice::from_ref(&op),
            &mut context,
            &mut budget,
        )
        .unwrap();
        context.signals.insert("amount".into(), R::Number(2.));
        transform(
            vec![a.clone(), b.clone()],
            std::slice::from_ref(&op),
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(a.field("x"), R::Number(4.));
        assert_eq!(b.field("x"), R::Number(5.));
        a.set_field("x", R::Number(3.), &mut budget).unwrap();
        let id = context.graph.borrow().tuple_id(&a).unwrap();
        let mut pulse = Pulse {
            fields: ["x".into()].into_iter().collect(),
            modified: [id].into_iter().collect(),
            ..Default::default()
        };
        transform_with_pulse(
            vec![a.clone(), b.clone()],
            &[op],
            &mut context,
            &mut budget,
            &mut pulse,
        )
        .unwrap();
        assert_eq!(a.field("x"), R::Number(5.));
        assert_eq!(b.field("x"), R::Number(5.));
        assert_eq!(pulse.modified, [id].into_iter().collect());
    }

    #[test]
    fn initonly_formula_uses_membership_not_output_field_presence() {
        let op = mcp_protocol_rust::json::parse(
            br#"{"type":"formula","expr":"datum.x*factor","as":"n","initonly":true}"#,
            Default::default(),
        )
        .unwrap();
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        context.signals.insert("factor".into(), R::Number(3.));
        let a = R::object([("x".into(), R::Number(1.)), ("n".into(), R::Number(99.))]);
        let b = R::object([("x".into(), R::Number(2.))]);
        let mut pulse = Pulse::default();
        transform_with_pulse(
            vec![a.clone()],
            std::slice::from_ref(&op),
            &mut context,
            &mut budget,
            &mut pulse,
        )
        .unwrap();
        assert_eq!(a.field("n"), R::Number(3.));
        assert!(pulse.fields.is_empty());
        context.signals.insert("factor".into(), R::Number(4.));
        transform(
            vec![a.clone(), b.clone()],
            std::slice::from_ref(&op),
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(a.field("n"), R::Number(3.));
        assert_eq!(b.field("n"), R::Number(8.));
        transform(
            vec![b.clone()],
            std::slice::from_ref(&op),
            &mut context,
            &mut budget,
        )
        .unwrap();
        context.signals.insert("factor".into(), R::Number(5.));
        transform(
            vec![a.clone(), b.clone()],
            std::slice::from_ref(&op),
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(a.field("n"), R::Number(5.));
        assert_eq!(b.field("n"), R::Number(8.));
        let replacement = context
            .graph
            .borrow_mut()
            .replace_tuple(&a, R::object([("x".into(), R::Number(3.))]), &mut budget)
            .unwrap();
        transform(
            vec![replacement.clone(), b],
            &[op],
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(replacement.field("n"), R::Number(15.));
        assert_eq!(a.field("n"), R::Number(5.));
    }

    #[test]
    fn interval_false_marks_only_the_lower_bound_field() {
        let parse =
            |s: &str| mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap();
        for (spec, lower, upper) in [
            (
                r#"{"type":"bin","field":"x","extent":[0,10],"step":1,"interval":false}"#,
                "bin0",
                "bin1",
            ),
            (
                r#"{"type":"timeunit","field":"x","units":["year"],"interval":false}"#,
                "unit0",
                "unit1",
            ),
        ] {
            let mut context = RenderContext::default();
            let mut budget = Budget::new(10000, 1000);
            let mut pulse = Pulse::default();
            let rows = transform_with_pulse(
                vec![R::object([("x".into(), R::Number(0.))])],
                &[parse(spec)],
                &mut context,
                &mut budget,
                &mut pulse,
            )
            .unwrap();
            assert!(rows[0].get(lower).is_some());
            assert!(rows[0].get(upper).is_none(), "{upper}");
            assert_eq!(pulse.fields, [lower.to_owned()].into_iter().collect());
        }
    }

    #[test]
    fn array_tuple_formula_and_lookup_preserve_named_field_aliases() {
        let mut budget = Budget::new(10000, 1000);
        let mut context = RenderContext::default();
        let row = R::array(vec![R::Number(1.), R::Number(2.)]);
        let foreign = R::array(vec![R::Number(1.), R::Number(9.)]);
        context
            .datasets
            .insert("foreign".into(), vec![foreign.clone()]);
        let Value::Array(ops) = mcp_protocol_rust::json::parse(
            br#"[
          {"type":"formula","expr":"datum[0]+datum[1]","as":"sum"},
          {"type":"lookup","from":"foreign","key":"0","fields":["0"],"as":["matched"]},
          {"type":"formula","expr":"datum.matched[1]","as":"value"}
        ]"#,
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        let output = transform(vec![row.clone()], &ops, &mut context, &mut budget).unwrap();
        assert_eq!(output[0], row);
        assert_eq!(row.field("sum"), R::Number(3.));
        assert_eq!(row.field("value"), R::Number(9.));
        assert_eq!(row.field("matched"), foreign);
        assert!(context.graph.borrow().tuple_id(&row).is_some());
    }

    #[test]
    fn collect_window_and_stack_break_explicit_sort_ties_by_ingestion_id() {
        let parse =
            |s: &str| mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap();
        for source in [
            r#"{"type":"collect","sort":{"field":"k"}}"#,
            r#"{"type":"window","sort":{"field":"k"},"ops":["row_number"],"as":["position"]}"#,
            r#"{"type":"stack","sort":{"field":"k"},"field":"amount"}"#,
        ] {
            let mut context = RenderContext::default();
            let mut budget = Budget::new(10000, 1000);
            let rows = (1..=3)
                .map(|n| {
                    R::object([
                        ("n".into(), R::Number(n as f64)),
                        ("k".into(), R::Number(0.)),
                        ("amount".into(), R::Number(1.)),
                    ])
                })
                .collect();
            let op = parse(source);
            let output = transform(
                rows,
                &[
                    parse(r#"{"type":"collect","sort":{"field":"n","order":"descending"}}"#),
                    op.clone(),
                ],
                &mut context,
                &mut budget,
            )
            .unwrap();
            match text(get(&op, "type")).as_str() {
                "collect" => assert_eq!(
                    output.iter().map(|row| row.field("n")).collect::<Vec<_>>(),
                    vec![R::Number(1.), R::Number(2.), R::Number(3.)]
                ),
                "window" => {
                    for row in output {
                        assert_eq!(row.field("position"), row.field("n"));
                    }
                }
                _ => {
                    for row in output {
                        assert_eq!(row.field("y0").number(), row.field("n").number() - 1.);
                    }
                }
            }
        }
    }
    #[test]
    fn input_and_generated_rows_are_tuples_before_expressions_run() {
        let parse =
            |s: &str| mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap();
        let nested = R::object([]);
        let row = R::object([
            ("a".into(), R::Number(1.)),
            ("nested".into(), nested.clone()),
        ]);
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let kept=transform(vec![row.clone()],&[parse(r#"{"type":"formula","expr":"isTuple(datum) && !isTuple(datum.nested)","as":"tuple"}"#)],&mut context,&mut budget).unwrap();
        assert_eq!(kept[0], row);
        assert_eq!(row.field("tuple"), R::Bool(true));
        let original = context.graph.borrow().tuple_id(&row).unwrap();
        let output = transform(
            vec![row.clone()],
            &[
                parse(r#"{"type":"fold","fields":["a","nested"]}"#),
                parse(r#"{"type":"formula","expr":"isTuple(datum)","as":"tuple"}"#),
            ],
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert!(output.iter().all(|row| row.field("tuple") == R::Bool(true)));
        let ids = output
            .iter()
            .map(|row| context.graph.borrow().tuple_id(row).unwrap())
            .collect::<Vec<_>>();
        assert_ne!(ids[0], ids[1]);
        assert!(!ids.contains(&original));
        assert_eq!(output[1].field("value"), nested);
        assert_eq!(context.graph.borrow().tuple_id(&nested), None);
    }
}
fn get<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}
fn names(value: &Value) -> Vec<String> {
    match value {
        Value::Array(v) => v.iter().map(text).collect(),
        Value::String(_) => vec![text(value)],
        _ => vec![],
    }
}
fn as_names(op: &Value, defaults: &[&str]) -> Vec<String> {
    let values = names(get(op, "as"));
    if values.is_empty() {
        defaults.iter().map(|s| (*s).into()).collect()
    } else {
        values
    }
}
fn output_name(names: &[String], i: usize) -> Result<&str> {
    names
        .get(i)
        .map(String::as_str)
        .ok_or_else(|| "Missing transform output name".into())
}
fn equal(a: &R, b: &R) -> bool {
    a == b || matches!((a,b),(R::Number(a),R::Number(b)) if a.is_nan()&&b.is_nan())
}
fn compare(a: &R, b: &R) -> Ordering {
    match (a, b) {
        (R::Null | R::Undefined, R::Null | R::Undefined) => Ordering::Equal,
        (R::Null | R::Undefined, _) => Ordering::Less,
        (_, R::Null | R::Undefined) => Ordering::Greater,
        (R::String(a), R::String(b)) => a.cmp(b),
        _ => a
            .number()
            .partial_cmp(&b.number())
            .unwrap_or(Ordering::Equal),
    }
}
fn sort_indices(
    rows: &[R],
    indices: &mut [usize],
    sort: &Value,
    budget: &mut Budget,
) -> Result<()> {
    let fields = names(get(sort, "field"));
    if fields.is_empty() {
        return Ok(());
    }
    let orders = names(get(sort, "order"));
    budget.charge(
        indices
            .len()
            .saturating_mul((indices.len() + 1).ilog2() as usize + 1)
            .saturating_mul(fields.len()),
    )?;
    let graph = budget.graph.as_ref().map(|graph| graph.borrow());
    indices.sort_by(|a, b| {
        for (i, key) in fields.iter().enumerate() {
            let mut order = compare(&(rows[*a]).field(key), &(rows[*b]).field(key));
            if orders.get(i).is_some_and(|s| s == "descending") {
                order = order.reverse()
            }
            if order != Ordering::Equal {
                return order;
            }
        }
        graph
            .as_ref()
            .and_then(|graph| graph.tuple_id(&rows[*a]).zip(graph.tuple_id(&rows[*b])))
            .map_or(Ordering::Equal, |(a, b)| a.cmp(&b))
    });
    Ok(())
}
fn key(values: &[R]) -> String {
    values.iter().map(R::text).collect::<Vec<_>>().join("|")
}
fn groups(rows: &[R], fields: &[String], budget: &mut Budget) -> Result<Vec<(Vec<R>, Vec<usize>)>> {
    let mut index = BTreeMap::new();
    let mut groups: Vec<(Vec<R>, Vec<usize>)> = Vec::new();
    for (i, row) in rows.iter().enumerate() {
        budget.charge(fields.len() + 1)?;
        let values = fields.iter().map(|f| (row).field(f)).collect::<Vec<_>>();
        for value in &values {
            value.coercion_work(budget)?;
        }
        let id = key(&values);
        let group = if let Some(g) = index.get(&id) {
            *g
        } else {
            let g = groups.len();
            index.insert(id, g);
            groups.push((values, vec![]));
            budget.items(groups.len())?;
            g
        };
        groups[group].1.push(i)
    }
    Ok(groups)
}
fn variables(context: &RenderContext, datum: &R, dependencies: &[String]) -> BTreeMap<String, R> {
    dependencies
        .iter()
        .filter_map(|name| {
            let value = match name.as_str() {
                "datum" => datum.clone(),
                "width" => R::Number(context.width),
                "height" => R::Number(context.height),
                _ => context.signals.get(name)?.clone(),
            };
            Some((name.clone(), value))
        })
        .collect()
}

pub(crate) fn resolve(
    value: &Value,
    context: &RenderContext,
    budget: &mut Budget,
    depth: usize,
) -> Result<Value> {
    budget.charge(1)?;
    if depth > 128 {
        return Err("Transform parameter nesting limit exceeded".into());
    }
    if value.get("type").is_none()
        && let Some(source) = value.get("signal")
    {
        return context
            .evaluate(&text(source), &R::Null, budget)?
            .into_value(budget, 0);
    }
    Ok(match value {
        Value::Array(v) => Value::Array(
            v.iter()
                .map(|v| resolve(v, context, budget, depth + 1))
                .collect::<Result<_>>()?,
        ),
        Value::Object(v) => Value::Object(
            v.iter()
                .map(|(k, v)| Ok((k.clone(), resolve(v, context, budget, depth + 1)?)))
                .collect::<Result<_>>()?,
        ),
        _ => value.clone(),
    })
}
#[derive(Clone, Debug, Default)]
pub(crate) struct Pulse {
    pub added: std::collections::BTreeSet<u64>,
    pub removed: std::collections::BTreeSet<u64>,
    pub fields: std::collections::BTreeSet<String>,
    pub modified: std::collections::BTreeSet<u64>,
    pub clean: bool,
}
pub fn transform(
    rows: Vec<R>,
    ops: &[Value],
    context: &mut RenderContext,
    budget: &mut Budget,
) -> Result<Vec<R>> {
    transform_with_pulse(rows, ops, context, budget, &mut Pulse::default())
}
pub(crate) fn transform_with_pulse(
    mut rows: Vec<R>,
    ops: &[Value],
    context: &mut RenderContext,
    budget: &mut Budget,
    pulse: &mut Pulse,
) -> Result<Vec<R>> {
    budget.items(rows.len())?;
    budget.graph = Some(context.graph.clone());
    {
        let mut graph = context.graph.borrow_mut();
        rows = rows
            .into_iter()
            .map(|row| {
                if graph.tuple_id(&row).is_some() {
                    Ok(row)
                } else {
                    graph.ingest(row, budget)
                }
            })
            .collect::<Result<_>>()?;
    }
    for (index, source) in ops.iter().enumerate() {
        rows = apply(rows, source, index, context, budget, pulse)?;
        if text(get(source, "type")) == "force" {
            budget.charge(ops.len() - index - 1)?;
            let key = format!("{}:force:{}:{index}", context.scope, context.active_dataset);
            if let Some(state) = context.force_states.borrow_mut().get_mut(&key) {
                state.tail = ops[index + 1..].to_vec();
            }
        }
    }
    Ok(rows)
}
fn apply(
    mut rows: Vec<R>,
    source: &Value,
    index: usize,
    context: &mut RenderContext,
    budget: &mut Budget,
    pulse: &mut Pulse,
) -> Result<Vec<R>> {
    // Bin parameters keep runtime reference identity until the operator compares
    // them. Resolving them through JSON first would discard that identity.
    if source.get("type").is_some_and(|kind| text(kind) == "bin") {
        budget.charge(rows.len() + 1)?;
        budget.items(rows.len())?;
        let value = bin::apply(&mut rows, source, index, context, budget, pulse)?;
        if let Some(signal) = source.get("signal") {
            context.signals.insert(text(signal), value);
        }
        return Ok(rows);
    }
    let kind = text(get(source, "type"));
    let descriptor_parameter = match kind.as_str() {
        "aggregate" | "joinaggregate" => Some("fields"),
        "timeunit" => Some("field"),
        _ => None,
    };
    let op = if let Some(descriptor_parameter) = descriptor_parameter {
        let Value::Object(parameters) = source else {
            unreachable!()
        };
        budget.items(parameters.len())?;
        budget.charge(parameters.len())?;
        Value::Object(
            parameters
                .iter()
                .map(|(name, value)| {
                    let value = if name.iter().copied().eq(descriptor_parameter.encode_utf16()) {
                        value.clone()
                    } else {
                        resolve(value, context, budget, 0)?
                    };
                    Ok((name.clone(), value))
                })
                .collect::<Result<_>>()?,
        )
    } else {
        resolve(source, context, budget, 0)?
    };
    let kind = text(get(&op, "type"));
    budget.charge(rows.len() + 1)?;
    match kind.as_str() {
        "sample" => {
            let size = op.get("size").map(number).unwrap_or(1000.);
            if !size.is_finite() || size < 0. {
                return Err("Sample size must be nonnegative".into());
            }
            let size = size.floor() as usize;
            budget.items(size.min(rows.len()))?;
            let mut sample = Vec::with_capacity(size.min(rows.len()));
            for (index, row) in rows.into_iter().enumerate() {
                budget.charge(1)?;
                if sample.len() < size {
                    sample.push(row);
                } else {
                    let random = context
                        .call_runtime("random", &[], budget)?
                        .unwrap_or(R::Number(0.))
                        .number();
                    let slot = ((index + 1) as f64 * random) as usize;
                    if slot < sample.len() {
                        sample[slot] = row;
                    }
                }
            }
            rows = sample;
        }

        "voronoi" => spatial::voronoi(&mut rows, &op, budget)?,
        "crossfilter" => spatial::crossfilter(&mut rows, &op, context, budget)?,
        "resolvefilter" => rows = spatial::resolvefilter(rows, &op, budget)?,
        "timeunit" => time::transform(&mut rows, &op, context, budget)?,
        "kde" | "density" | "loess" | "kde2d" | "isocontour" | "contour" => {
            rows = density::transform(rows, &op, context, budget)?
        }
        "heatmap" => heatmap::transform(&mut rows, &op, context, budget)?,
        "wordcloud" => layout::wordcloud::transform(&mut rows, &op, context, budget)?,
        "force" => force::transform(&mut rows, &op, index, context, budget)?,
        "dotbin" => layout::dotbin(&mut rows, &op, context, budget)?,
        "geopoint" | "geoshape" | "geopath" | "geojson" | "graticule" => {
            geo::transform(&mut rows, &op, &kind, context, budget)?
        }
        "linkpath" => path::links(&mut rows, &op, context, budget)?,
        "nest" => hierarchy::nest(&mut rows, &op, context, budget)?,
        "stratify" => hierarchy::stratify(&rows, &op, context, budget)?,
        "treelinks" => rows = hierarchy::links(rows, context, budget)?,
        "tree" | "treemap" | "partition" | "pack" => {
            hierarchy::layout(&mut rows, &op, &kind, context, budget)?
        }
        "formula" => rows = formula::transform(rows, &op, index, context, budget, pulse)?,
        "filter" => {
            let expr = context.compiled(&text(get(&op, "expr")), budget)?;
            let mut next = Vec::new();
            for row in rows {
                let value = expr.evaluate_runtime(
                    &variables(context, &row, expr.dependencies()),
                    budget,
                    &|name, args, budget| context.call_runtime(name, args, budget),
                )?;
                if value.truthy() {
                    next.push(row);
                }
            }
            rows = next;
        }
        "cross" => rows = reshape::cross(rows, &op, context, budget)?,
        "pivot" => rows = reshape::pivot(rows, &op, budget)?,
        "impute" => rows = reshape::impute(rows, &op, budget)?,
        "quantile" => rows = statistics::quantiles(rows, &op, budget)?,
        "regression" => rows = statistics::regression(rows, &op, budget)?,
        "countpattern" => rows = reshape::countpattern(rows, &op, budget)?,
        "aggregate" | "joinaggregate" => {
            rows = aggregate::transform(
                rows,
                &op,
                index,
                kind == "joinaggregate",
                context,
                budget,
                pulse,
            )?
        }
        "window" => window::transform(&mut rows, &op, context, budget, pulse)?,
        "collect" => {
            let mut indices = (0..rows.len()).collect::<Vec<_>>();
            sort_indices(&rows, &mut indices, get(&op, "sort"), budget)?;
            rows = indices.into_iter().map(|i| rows[i].clone()).collect()
        }
        "fold" => {
            let fields = names(get(&op, "fields"));
            let output = as_names(&op, &["key", "value"]);
            let count = rows
                .len()
                .checked_mul(fields.len())
                .ok_or("Vega item limit exceeded")?;
            budget.items(count)?;
            budget.charge(count)?;
            let mut out = Vec::new();
            for row in rows {
                for f in &fields {
                    let mut r = row.shallow_copy(budget)?;
                    (r).set_field(output_name(&output, 0)?, R::string(f), budget)?;
                    (r).set_field(output_name(&output, 1)?, (row).field(f), budget)?;
                    out.push(r)
                }
            }
            rows = out
        }
        "flatten" => {
            let fields = names(get(&op, "fields"));
            let output = if op.get("as").is_some() {
                names(get(&op, "as"))
            } else {
                fields.clone()
            };
            let mut out = Vec::new();
            for row in rows {
                let values = fields.iter().map(|f| (row).field(f)).collect::<Vec<_>>();
                let len = values
                    .iter()
                    .map(|v| {
                        if let R::Array(v) = v {
                            v.borrow().values.len()
                        } else {
                            0
                        }
                    })
                    .max()
                    .unwrap_or(0);
                budget.items(out.len().saturating_add(len))?;
                budget.charge(len.saturating_mul(fields.len()))?;
                for i in 0..len {
                    let mut r = row.shallow_copy(budget)?;
                    for (j, v) in values.iter().enumerate() {
                        let value = if let R::Array(v) = v {
                            v.borrow().values.get(i).cloned().unwrap_or(R::Null)
                        } else {
                            R::Null
                        };
                        (r).set_field(output_name(&output, j)?, value, budget)?
                    }
                    if let Some(index) = op.get("index") {
                        (r).set_field(&text(index), R::Number(i as f64), budget)?
                    }
                    out.push(r)
                }
            }
            rows = out
        }
        "project" => {
            let fields = names(get(&op, "fields"));
            let output = if op.get("as").is_some() {
                names(get(&op, "as"))
            } else {
                fields.clone()
            };
            rows = rows
                .iter()
                .map(|row| {
                    let mut out = R::object([]);
                    for (i, f) in fields.iter().enumerate() {
                        (out).set_field(output_name(&output, i)?, (row).field(f), budget)?
                    }
                    Ok(out)
                })
                .collect::<Result<_>>()?
        }
        "identifier" => identifier::transform(&mut rows, &op, index, context, budget)?,
        "sequence" => {
            let start = op.get("start").map(number).unwrap_or(0.);
            let stop = number(get(&op, "stop"));
            let step = op.get("step").map(number).unwrap_or(1.);
            let count = if step == 0. {
                0.
            } else {
                ((stop - start) / step).ceil().max(0.)
            };
            if !count.is_finite() || count > usize::MAX as f64 {
                return Err("Vega item limit exceeded".into());
            }
            let count = count as usize;
            budget.items(count)?;
            budget.charge(count)?;
            let output = op.get("as").map(text).unwrap_or_else(|| "data".into());
            rows = (0..count)
                .map(|i| R::object([(output.clone(), R::Number(start + i as f64 * step))]))
                .collect()
        }
        "stack" => stack(&mut rows, &op, budget)?,
        "pie" => pie(&mut rows, &op, budget)?,
        "lookup" => lookup(&mut rows, &op, context, budget)?,
        "extent" => {
            let f = text(get(&op, "field"));
            let mut extent = crate::diagnostics::Extent::default();
            for row in &rows {
                budget.charge(1)?;
                extent.add(&row.field(&f));
            }
            let extent = extent.finish(&f, None, None, context, budget)?;
            if let Some(signal) = op.get("signal") {
                context
                    .signals
                    .insert(text(signal), R::array(extent.into()));
            }
        }
        "label" => crate::data_label::transform(&mut rows, &op, context, budget)?,
        _ => return Err(format!("Unsupported Vega transform: {kind}")),
    }
    let defaults: Option<&[&str]> = match kind.as_str() {
        "stack" => Some(&["y0", "y1"]),
        "pie" => Some(&["startAngle", "endAngle"]),
        "timeunit" => Some(&["unit0", "unit1"]),
        "geopoint" => Some(&["x", "y"]),
        "geoshape" => Some(&["shape"]),
        "geopath" | "linkpath" | "voronoi" => Some(&["path"]),
        "force" => Some(&["x", "y", "vx", "vy"]),
        "heatmap" => Some(&["image"]),
        "dotbin" => Some(&["bin"]),
        "cross" => Some(&["a", "b"]),
        "fold" => Some(&["key", "value"]),
        "countpattern" => Some(&["text", "count"]),
        "tree" => Some(&["x", "y", "depth", "children"]),
        "pack" => Some(&["x", "y", "r", "depth", "children"]),
        "treemap" | "partition" => Some(&["x0", "y0", "x1", "y1", "depth", "children"]),
        "wordcloud" => Some(&[
            "x",
            "y",
            "font",
            "fontSize",
            "fontStyle",
            "fontWeight",
            "angle",
        ]),
        "label" => Some(&["x", "y", "opacity", "align", "baseline"]),
        _ => None,
    };
    if let Some(defaults) = defaults {
        let mut output = as_names(&op, defaults);
        if kind == "timeunit" && matches!(get(&op, "interval"), Value::Bool(false)) {
            output.truncate(1);
        }
        pulse.fields.extend(output);
    }
    if matches!(kind.as_str(), "tree" | "pack" | "treemap" | "partition") {
        pulse.fields.insert("leaf".into());
    }
    if kind == "lookup" {
        pulse.fields.extend(if op.get("as").is_some() {
            names(get(&op, "as"))
        } else {
            names(get(&op, "values"))
        });
    }
    if kind == "flatten" {
        pulse.fields.extend(if op.get("as").is_some() {
            names(get(&op, "as"))
        } else {
            names(get(&op, "fields"))
        });
        if let Some(index) = op.get("index") {
            pulse.fields.insert(text(index));
        }
    }
    // These operators write every retained output row. Fresh generated rows have
    // no tuple ID yet and enter downstream operators as additions instead.
    if defaults.is_some() || matches!(kind.as_str(), "window" | "lookup") {
        budget.charge(rows.len())?;
        let graph = context.graph.borrow();
        pulse
            .modified
            .extend(rows.iter().filter_map(|row| graph.tuple_id(row)));
    }
    budget.items(rows.len())?;
    {
        let mut graph = context.graph.borrow_mut();
        rows = rows
            .into_iter()
            .map(|row| {
                if graph.tuple_id(&row).is_some() {
                    Ok(row)
                } else {
                    graph.ingest(row, budget)
                }
            })
            .collect::<Result<_>>()?;
    }
    Ok(rows)
}

fn stack(rows: &mut [R], op: &Value, budget: &mut Budget) -> Result<()> {
    let groupby = names(get(op, "groupby"));
    let groups = groups(rows, &groupby, budget)?;
    let output = as_names(op, &["y0", "y1"]);
    let value = op.get("field").map(text);
    let amount = |row: &R| {
        let value = value
            .as_ref()
            .map(|key| ((row).field(key)).number())
            .unwrap_or(1.);
        if value.is_finite() { value } else { 0. }
    };
    let offset = op.get("offset").map(text).unwrap_or_else(|| "zero".into());
    if !["zero", "normalize", "center"].contains(&offset.as_str()) {
        return Err(format!("Unsupported stack offset: {offset}"));
    }
    let totals = groups
        .iter()
        .map(|(_, indices)| indices.iter().map(|&i| amount(&rows[i]).abs()).sum::<f64>())
        .collect::<Vec<_>>();
    let maximum = totals.iter().copied().fold(0., f64::max);
    for ((_, mut indices), total) in groups.into_iter().zip(totals) {
        sort_indices(rows, &mut indices, get(op, "sort"), budget)?;
        let (mut positive, mut negative) = (0., 0.);
        for i in indices {
            let v = amount(&rows[i]);
            let v = if offset == "zero" { v } else { v.abs() };
            let (start, end) = if v < 0. {
                let start = negative;
                negative += v;
                (start, negative)
            } else {
                let start = positive;
                positive += v;
                (start, positive)
            };
            let adjust = |n| match offset.as_str() {
                "normalize" => {
                    if total == 0. {
                        0.
                    } else {
                        n / total
                    }
                }
                "center" => n + (maximum - total) / 2.,
                _ => n,
            };
            (rows[i]).set_field(output_name(&output, 0)?, R::Number(adjust(start)), budget)?;
            (rows[i]).set_field(output_name(&output, 1)?, R::Number(adjust(end)), budget)?
        }
    }
    Ok(())
}
fn pie(rows: &mut [R], op: &Value, budget: &mut Budget) -> Result<()> {
    let output = as_names(op, &["startAngle", "endAngle"]);
    let fieldname = op.get("field").map(text);
    let values = rows
        .iter()
        .map(|r| fieldname.as_ref().map_or(1., |f| ((r).field(f)).number()))
        .collect::<Vec<_>>();
    let mut indices = (0..rows.len()).collect::<Vec<_>>();
    if truthy(get(op, "sort")) {
        budget.charge(
            rows.len()
                .saturating_mul((rows.len() + 1).ilog2() as usize + 1),
        )?;
        indices.sort_by(|a, b| {
            values[*b]
                .partial_cmp(&values[*a])
                .unwrap_or(Ordering::Equal)
        })
    }
    let start = op.get("startAngle").map(number).unwrap_or(0.);
    let end = op
        .get("endAngle")
        .map(number)
        .unwrap_or(std::f64::consts::TAU);
    let sum = values.iter().filter(|v| **v > 0.).sum::<f64>();
    let span = (end - start).clamp(-std::f64::consts::TAU, std::f64::consts::TAU);
    let mut angle = start;
    for i in indices {
        let next = angle
            + if sum > 0. {
                values[i].max(0.) / sum * span
            } else {
                0.
            };
        (rows[i]).set_field(output_name(&output, 0)?, R::Number(angle), budget)?;
        (rows[i]).set_field(output_name(&output, 1)?, R::Number(next), budget)?;
        angle = next
    }
    Ok(())
}
fn lookup(rows: &mut [R], op: &Value, context: &RenderContext, budget: &mut Budget) -> Result<()> {
    let from = text(get(op, "from"));
    let data = context
        .data(&from)
        .ok_or_else(|| format!("Unknown Vega dataset: {from}"))?;
    let foreign = text(get(op, "key"));
    let fields = names(get(op, "fields"));
    let values = names(get(op, "values"));
    let output = names(get(op, "as"));
    let fallback = R::from_value(get(op, "default"), budget, 0)?;
    let mut index = BTreeMap::new();
    for row in data {
        budget.charge(1)?;
        let foreign_key = row.field(&foreign);
        foreign_key.coercion_work(budget)?;
        index.insert(key(&[foreign_key]), row);
    }
    for row in rows {
        for (i, f) in fields.iter().enumerate() {
            budget.charge(1)?;
            let local_key = row.field(f);
            local_key.coercion_work(budget)?;
            let matched = index.get(&key(&[local_key]));
            if values.is_empty() {
                (row).set_field(
                    output_name(&output, i)?,
                    matched.map_or_else(|| fallback.clone(), |r| (*r).clone()),
                    budget,
                )?
            } else {
                for (j, value) in values.iter().enumerate() {
                    let output = output
                        .get(i * values.len() + j)
                        .map(String::as_str)
                        .unwrap_or(value);
                    (row).set_field(
                        output,
                        matched.map_or_else(|| fallback.clone(), |r| (r).field(value)),
                        budget,
                    )?
                }
            }
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::fixtures::{read_data, transform};
    fn parse(s: &str) -> Value {
        mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap()
    }
    fn run(rows: &str, ops: &str) -> Vec<Value> {
        let Value::Array(rows) = parse(rows) else {
            panic!()
        };
        let Value::Array(ops) = parse(ops) else {
            panic!()
        };
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        transform(rows, &ops, &mut context, &mut budget).unwrap()
    }
    #[test]
    fn filters_formulas_and_aggregation() {
        let rows = run(
            r#"[{"g":"A","x":1},{"g":"A","x":3},{"g":"B","x":2}]"#,
            r#"[{"type":"filter","expr":"datum.x>1"},{"type":"formula","expr":"datum.x*2","as":"v"},{"type":"aggregate","groupby":["g"],"fields":["v",null],"ops":["sum","count"],"as":["total","n"]}]"#,
        );
        assert_eq!(
            rows,
            vec![
                parse(r#"{"g":"A","total":6,"n":1}"#),
                parse(r#"{"g":"B","total":4,"n":1}"#)
            ]
        );
    }
    #[test]
    fn fold_flatten_stack_and_sequence() {
        let folded = run(
            r#"[{"a":1,"b":2}]"#,
            r#"[{"type":"fold","fields":["a","b"]}]"#,
        );
        assert_eq!(folded.len(), 2);
        assert_eq!(field(&folded[1], "value"), Value::Number(2.));
        let flat = run(
            r#"[{"a":[1,2],"b":[3]}]"#,
            r#"[{"type":"flatten","fields":["a","b"]}]"#,
        );
        assert_eq!(flat[1].get("b"), Some(&Value::Null));
        let stack = run(
            r#"[{"x":2},{"x":3},{"x":-1}]"#,
            r#"[{"type":"stack","field":"x"}]"#,
        );
        assert_eq!(field(&stack[1], "y1"), Value::Number(5.));
        assert_eq!(field(&stack[2], "y1"), Value::Number(-1.));
        assert_eq!(
            run("[]", r#"[{"type":"sequence","start":1,"stop":4,"as":"n"}]"#),
            vec![
                parse(r#"{"n":1}"#),
                parse(r#"{"n":2}"#),
                parse(r#"{"n":3}"#)
            ]
        );
    }
    #[test]
    fn window_rank_and_running_sum() {
        let rows = run(
            r#"[{"x":3},{"x":1},{"x":3}]"#,
            r#"[{"type":"window","sort":{"field":"x"},"ops":["rank","sum"],"fields":[null,"x"],"as":["r","total"]}]"#,
        );
        assert_eq!(field(&rows[0], "r"), Value::Number(2.));
        assert_eq!(field(&rows[0], "total"), Value::Number(7.));
    }
    #[test]
    fn generators_fail_before_unbounded_allocation() {
        let mut budget = Budget::new(100, 10);
        let spec = parse(r#"{"type":"sequence","stop":1000000000}"#);
        assert!(
            transform(vec![], &[spec], &mut RenderContext::default(), &mut budget)
                .unwrap_err()
                .contains("limit")
        );
    }
    #[test]
    fn csv_quotes_and_parse_types() {
        let format = parse(r#"{"type":"csv","parse":{"n":"number"}}"#);
        let rows = read_data(
            "name,n\n\"a,\"\"b\",2\n",
            &format,
            &mut Budget::new(1000, 100),
        )
        .unwrap();
        assert_eq!(field(&rows[0], "name"), string("a,\"b"));
        assert_eq!(field(&rows[0], "n"), Value::Number(2.));
    }
}

#[cfg(test)]
mod additional_tests {
    use super::*;
    use crate::data::fixtures::transform;
    fn parse(s: &str) -> Value {
        mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap()
    }
    fn run(rows: &str, ops: &str) -> Vec<Value> {
        let Value::Array(rows) = parse(rows) else {
            panic!()
        };
        let Value::Array(ops) = parse(ops) else {
            panic!()
        };
        transform(
            rows,
            &ops,
            &mut RenderContext::default(),
            &mut Budget::new(1000000, 10000),
        )
        .unwrap()
    }
    #[test]
    fn pivot_and_impute_grouped_data() {
        let rows = run(
            r#"[{"g":"A","k":"x","v":1},{"g":"A","k":"x","v":2},{"g":"B","k":"y","v":4}]"#,
            r#"[{"type":"pivot","groupby":["g"],"field":"k","value":"v"}]"#,
        );
        assert_eq!(
            rows,
            vec![
                parse(r#"{"g":"A","x":3,"y":null}"#),
                parse(r#"{"g":"B","x":null,"y":4}"#)
            ]
        );
        let rows = run(
            r#"[{"g":"A","k":1,"v":2},{"g":"A","k":3,"v":4},{"g":"B","k":2,"v":8}]"#,
            r#"[{"type":"impute","groupby":["g"],"key":"k","field":"v","method":"mean"}]"#,
        );
        assert_eq!(rows.len(), 6);
        assert_eq!(field(&rows[3], "v"), Value::Number(3.));
        assert_eq!(field(&rows[3], "_impute"), Value::Bool(true));
    }
    #[test]
    fn cross_quantile_and_regression() {
        assert_eq!(
            run(
                r#"[{"x":1},{"x":2}]"#,
                r#"[{"type":"cross","filter":"datum.a.x < datum.b.x"}]"#
            )
            .len(),
            1
        );
        let rows = run(
            r#"[{"x":0},{"x":10}]"#,
            r#"[{"type":"quantile","field":"x","probs":[0,0.25,0.5,1]}]"#,
        );
        assert_eq!(
            rows.iter()
                .map(|r| number(&field(r, "value")))
                .collect::<Vec<_>>(),
            vec![0., 2.5, 5., 10.]
        );
        let rows = run(
            r#"[{"x":0,"y":1},{"x":1,"y":3},{"x":2,"y":5}]"#,
            r#"[{"type":"regression","x":"x","y":"y","params":true}]"#,
        );
        assert_eq!(
            field(&rows[0], "coef"),
            Value::Array(vec![Value::Number(1.), Value::Number(2.)])
        );
        assert_eq!(field(&rows[0], "rSquared"), Value::Number(1.));
    }
    #[test]
    fn pattern_counting_is_case_aware() {
        let rows = run(
            r#"[{"text":"Cat cat DOG"}]"#,
            r#"[{"type":"countpattern","field":"text","case":"lower","stopwords":"dog"}]"#,
        );
        assert_eq!(rows, vec![parse(r#"{"text":"cat","count":2}"#)]);
    }
}

#[cfg(test)]
mod topology_tests {
    use super::*;
    use crate::data::fixtures::read_data;
    fn parse(s: &str) -> Value {
        mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap()
    }
    #[test]
    fn topojson_delta_transform_and_reversed_arcs() {
        let source = r#"{"type":"Topology","transform":{"scale":[0.1,0.1],"translate":[1,2]},"arcs":[[[0,0],[10,0],[0,10]],[[10,10],[-10,0],[0,-10]]],"objects":{"region":{"type":"GeometryCollection","geometries":[{"type":"Polygon","arcs":[[0,1]],"id":7,"properties":{"name":"box"}},{"type":"Polygon","arcs":[[-2,-1]]}]}}}"#;
        let rows = read_data(
            source,
            &parse(r#"{"type":"topojson","feature":"region"}"#),
            &mut Budget::new(100000, 1000),
        )
        .unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(field(&rows[0], "id"), Value::Number(7.));
        assert_eq!(field(&rows[0], "properties.name"), string("box"));
        assert_eq!(
            field(&rows[0], "geometry.coordinates[0]"),
            parse("[[1,2],[2,2],[2,3],[1,3],[1,2]]")
        );
        assert_eq!(
            field(&rows[1], "geometry.coordinates[0]"),
            parse("[[1,2],[1,3],[2,3],[2,2],[1,2]]")
        );
    }
    #[test]
    fn topojson_mesh_selects_shared_boundaries_and_rejects_bad_indices() {
        let source = r#"{"type":"Topology","arcs":[[[0,0],[0,1]],[[1,0],[1,1]],[[2,0],[2,1]]],"objects":{"regions":{"type":"GeometryCollection","geometries":[{"type":"Polygon","arcs":[[0,1]]},{"type":"Polygon","arcs":[[-2,2]]}]}}}"#;
        let rows = read_data(
            source,
            &parse(r#"{"type":"topojson","mesh":"regions","filter":"interior"}"#),
            &mut Budget::new(100000, 1000),
        )
        .unwrap();
        assert_eq!(field(&rows[0], "coordinates"), parse("[[[1,0],[1,1]]]"));
        let bad = r#"{"type":"Topology","arcs":[],"objects":{"region":{"type":"LineString","arcs":[4]}}}"#;
        assert!(
            read_data(
                bad,
                &parse(r#"{"type":"topojson","feature":"region"}"#),
                &mut Budget::new(1000, 100)
            )
            .is_err()
        );
    }
}

#[cfg(test)]
mod link_tests {
    use super::*;
    use crate::data::fixtures::transform;
    #[test]
    fn linkpaths_support_cartesian_and_radial_controls() {
        let parse =
            |s: &str| mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap();
        let rows = vec![parse(
            r#"{"source":{"x":0,"y":10},"target":{"x":100,"y":50}}"#,
        )];
        let mut c = RenderContext::default();
        let mut b = Budget::new(1000, 100);
        let out = transform(
            rows.clone(),
            &[parse(
                r#"{"type":"linkpath","orient":"horizontal","shape":"diagonal"}"#,
            )],
            &mut c,
            &mut b,
        )
        .unwrap();
        assert_eq!(field(&out[0], "path"), string("M0,10C50,10 50,50 100,50"));
        let out = transform(
            rows,
            &[parse(
                r#"{"type":"linkpath","orient":"vertical","shape":"orthogonal"}"#,
            )],
            &mut c,
            &mut b,
        )
        .unwrap();
        assert_eq!(field(&out[0], "path"), string("M0,10H100V50"));
    }
}

#[cfg(test)]
mod empty_aggregate_tests {
    use super::*;
    use crate::data::fixtures::transform;
    #[test]
    fn empty_aggregate_emits_no_synthetic_row() {
        let op=mcp_protocol_rust::json::parse(br#"{"type":"aggregate","ops":["count","argmin"],"fields":[null,"x"],"as":["count","minimum"],"drop":false}"#,Default::default()).unwrap();
        assert!(
            transform(
                vec![],
                &[op],
                &mut RenderContext::default(),
                &mut Budget::new(1000, 100)
            )
            .unwrap()
            .is_empty()
        );
    }
}

#[cfg(test)]
mod supporting_transforms_tests {
    use super::*;
    use crate::data::fixtures::transform;
    fn parse(s: &str) -> Value {
        mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap()
    }
    #[test]
    fn crossfilter_resolves_selected_dimensions() {
        let Value::Array(rows) = parse(r#"[{"x":0,"y":0},{"x":5,"y":5},{"x":10,"y":10}]"#) else {
            panic!()
        };
        let mut context = RenderContext::default();
        let mut budget = Budget::new(10000, 100);
        let data = transform(
            rows,
            &[parse(
                r#"{"type":"crossfilter","signal":"f","fields":["x","y"],"query":[[0,6],[5,11]]}"#,
            )],
            &mut context,
            &mut budget,
        )
        .unwrap();
        let out = transform(
            data.clone(),
            &[parse(
                r#"{"type":"resolvefilter","filter":{"signal":"f"},"ignore":0}"#,
            )],
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(field(&out[0], "x"), Value::Number(5.));
        let out = transform(
            data,
            &[parse(
                r#"{"type":"resolvefilter","filter":{"signal":"f"},"ignore":1}"#,
            )],
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(out.len(), 2);
    }
    #[test]
    fn voronoi_clips_cells_and_suppresses_duplicate_points() {
        let Value::Array(rows) = parse(r#"[{"x":2,"y":5},{"x":8,"y":5},{"x":2,"y":5}]"#) else {
            panic!()
        };
        let out = transform(
            rows,
            &[parse(
                r#"{"type":"voronoi","x":"x","y":"y","size":[10,10]}"#,
            )],
            &mut RenderContext::default(),
            &mut Budget::new(10000, 100),
        )
        .unwrap();
        let path = text(get(&out[0], "path"));
        for vertex in ["0,0", "5,0", "5,10", "0,10"] {
            assert!(path.contains(vertex), "{path}");
        }
        assert_eq!(field(&out[2], "path"), Value::Null);
    }
    #[test]
    fn bootstrap_interval_reuses_one_sample_distribution() {
        let Value::Array(rows) = parse(r#"[{"x":1},{"x":2},{"x":10},{"x":20}]"#) else {
            panic!()
        };
        let out = transform(
            rows,
            &[parse(
                r#"{"type":"aggregate","fields":["x","x"],"ops":["ci0","ci1"],"as":["lo","hi"]}"#,
            )],
            &mut RenderContext::default(),
            &mut Budget::new(100000, 10000),
        )
        .unwrap();
        assert_eq!(field(&out[0], "lo"), Value::Number(1.5));
        assert_eq!(field(&out[0], "hi"), Value::Number(17.5));
    }
}
#[cfg(test)]
mod sample_tests {
    use super::*;
    use crate::data::fixtures::transform;
    #[test]
    fn seeded_reservoir_sample_matches_reference() {
        let rows = (0..10)
            .map(|i| object([("i".into(), Value::Number(i as f64))]))
            .collect();
        let op = object([
            ("type".into(), string("sample")),
            ("size".into(), Value::Number(3.)),
        ]);
        let out = transform(
            rows,
            &[op],
            &mut RenderContext::default(),
            &mut Budget::new(1000, 100),
        )
        .unwrap();
        assert_eq!(
            out.iter()
                .map(|row| number(&field(row, "i")) as usize)
                .collect::<Vec<_>>(),
            vec![0, 8, 4]
        );
    }
}
#[cfg(test)]
mod stack_default_tests {
    use super::*;
    use crate::data::fixtures::transform;
    #[test]
    fn stack_without_field_counts_rows() {
        let rows = vec![object([]), object([]), object([])];
        let op = object([("type".into(), string("stack"))]);
        let out = transform(
            rows,
            &[op],
            &mut RenderContext::default(),
            &mut Budget::new(1000, 100),
        )
        .unwrap();
        assert_eq!(
            out.iter()
                .map(|row| number(&field(row, "y1")))
                .collect::<Vec<_>>(),
            vec![1., 2., 3.]
        );
    }
}
#[cfg(test)]
mod stack_offset_tests {
    use super::*;
    use crate::data::fixtures::transform;
    #[test]
    fn normalized_and_centered_stacks_use_absolute_values() {
        let parse =
            |s: &str| mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap();
        for (offset, expected) in [
            ("normalize", vec![1. / 6., 0.5, 1.]),
            ("center", vec![1., 3., 6.]),
        ] {
            let Value::Array(rows) = parse(r#"[{"v":1},{"v":-2},{"v":3}]"#) else {
                panic!()
            };
            let out = transform(
                rows,
                &[object([
                    ("type".into(), string("stack")),
                    ("field".into(), string("v")),
                    ("offset".into(), string(offset)),
                ])],
                &mut RenderContext::default(),
                &mut Budget::new(1000, 100),
            )
            .unwrap();
            assert_eq!(
                out.iter()
                    .map(|row| number(&field(row, "y1")))
                    .collect::<Vec<_>>(),
                expected
            );
        }
    }
}

#[cfg(test)]
mod runtime_identity_tests {
    use super::*;
    #[test]
    fn pass_through_lookup_and_formula_keep_tuple_aliases() {
        let mut budget = Budget::new(100_000, 1000);
        let a = R::object([("id".into(), R::Number(1.))]);
        let duplicate = R::object([("id".into(), R::Number(1.))]);
        let foreign = R::object([("id".into(), R::Number(1.))]);
        let mut context = RenderContext::default();
        context
            .datasets
            .insert("foreign".into(), vec![foreign.clone()]);
        let Value::Array(ops)=mcp_protocol_rust::json::parse(br#"[{"type":"filter","expr":"true"},{"type":"collect","sort":{"field":"id"}},{"type":"formula","expr":"datum.id+1","as":"n"},{"type":"lookup","from":"foreign","key":"id","fields":["id"],"as":["match"]}]"#,Default::default()).unwrap() else {panic!()};
        let output = transform(
            vec![a.clone(), duplicate.clone()],
            &ops,
            &mut context,
            &mut budget,
        )
        .unwrap();
        assert_eq!(output[0], a);
        assert_eq!(output[1], duplicate);
        assert_ne!(a, duplicate);
        assert_eq!(a.field("n"), R::Number(2.));
        assert_eq!(a.field("match"), foreign);
        let mut matched = a.field("match");
        matched
            .set_field("saved", R::Bool(true), &mut budget)
            .unwrap();
        assert_eq!(foreign.field("saved"), R::Bool(true));
    }
    #[test]
    fn fold_creates_distinct_rows_and_preserves_nested_aliases() {
        let mut budget = Budget::new(100_000, 1000);
        let nested = R::object([]);
        let row = R::object([("a".into(), nested.clone()), ("b".into(), R::Number(2.))]);
        let op = mcp_protocol_rust::json::parse(
            br#"{"type":"fold","fields":["a","b"]}"#,
            Default::default(),
        )
        .unwrap();
        let output = transform(
            vec![row.clone()],
            &[op],
            &mut RenderContext::default(),
            &mut budget,
        )
        .unwrap();
        assert_ne!(output[0], output[1]);
        assert_ne!(output[0], row);
        assert_eq!(output[0].field("value"), nested);
        assert_eq!(row.field("key"), R::Undefined);
    }
}

#[cfg(test)]
mod fixtures {
    use super::*;
    pub(super) fn runtime(value: &Value) -> R {
        R::from_value(value, &mut Budget::new(10_000_000, 1_000_000), 0).unwrap()
    }
    pub(super) fn json(value: &R) -> Value {
        value
            .clone()
            .into_value(&mut Budget::new(10_000_000, 1_000_000), 0)
            .unwrap()
    }
    pub(super) fn transform(
        rows: Vec<Value>,
        ops: &[Value],
        context: &mut RenderContext,
        budget: &mut Budget,
    ) -> Result<Vec<Value>> {
        let rows = rows
            .iter()
            .map(|v| R::from_value(v, budget, 0))
            .collect::<Result<Vec<_>>>()?;
        super::transform(rows, ops, context, budget)?
            .into_iter()
            .map(|v| v.into_value(budget, 0))
            .collect()
    }
    pub(super) fn read_data(
        source: &str,
        format: &Value,
        budget: &mut Budget,
    ) -> Result<Vec<Value>> {
        super::read_data(source, format, budget)?
            .into_iter()
            .map(|v| v.into_value(budget, 0))
            .collect()
    }
}

#[cfg(test)]
mod coerced_key_tests {
    use super::*;
    use crate::data::fixtures::transform;
    #[test]
    fn grouped_and_distinct_keys_match_recorded_javascript_coercion() {
        let parse =
            |s: &str| mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap();
        let Value::Array(rows) =
            parse(r#"[{"g":1},{"g":"1"},{"g":null},{},{"g":{}},{"g":{}},{"g":[]},{"g":[1]}]"#)
        else {
            panic!()
        };
        let mut budget = Budget::new(100000, 1000);
        let out = transform(
            rows.clone(),
            &[parse(
                r#"{"type":"aggregate","groupby":["g"],"ops":["count"],"as":["n"]}"#,
            )],
            &mut RenderContext::default(),
            &mut budget,
        )
        .unwrap();
        assert_eq!(
            out.iter()
                .map(|row| number(&field(row, "n")))
                .collect::<Vec<_>>(),
            [3., 1., 1., 2., 1.]
        );
        let out = transform(
            rows,
            &[parse(
                r#"{"type":"aggregate","fields":["g"],"ops":["distinct"],"as":["n"]}"#,
            )],
            &mut RenderContext::default(),
            &mut budget,
        )
        .unwrap();
        assert_eq!(field(&out[0], "n"), Value::Number(5.));
    }
}

#[cfg(test)]
mod transient_cycle_tests {
    use super::*;
    #[test]
    fn a_formula_cycle_discarded_by_filter_is_collected() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 1000);
        budget.graph = Some(context.graph.clone());
        let row = R::object([]);
        let R::Object(value) = &row else { panic!() };
        let weak = Rc::downgrade(value);
        let Value::Array(ops) = mcp_protocol_rust::json::parse(
            br#"[{"type":"formula","expr":"datum","as":"self"},{"type":"filter","expr":"false"}]"#,
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        assert!(
            transform(vec![row], &ops, &mut context, &mut budget)
                .unwrap()
                .is_empty()
        );
        context.graph.borrow_mut().collect(&mut budget).unwrap();
        assert!(weak.upgrade().is_none());
    }
}
