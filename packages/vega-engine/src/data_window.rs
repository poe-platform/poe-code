use super::*;
pub(super) fn transform(
    rows: &mut [R],
    spec: &Value,
    context: &RenderContext,
    budget: &mut Budget,
    pulse: &mut Pulse,
) -> Result<()> {
    let groupby = names(get(spec, "groupby"));
    let ops = names(get(spec, "ops"));
    let fields = if let Value::Array(v) = get(spec, "fields") {
        v.clone()
    } else {
        vec![]
    };
    let params = if let Value::Array(v) = get(spec, "params") {
        v.clone()
    } else {
        vec![]
    };
    let aliases = names(get(spec, "as"));
    let outputs: Vec<_> = ops
        .iter()
        .enumerate()
        .map(|(i, op)| {
            aliases.get(i).cloned().unwrap_or_else(|| {
                fields
                    .get(i)
                    .filter(|value| !matches!(value, Value::Null))
                    .map_or_else(|| op.clone(), |field| format!("{op}_{}", text(field)))
            })
        })
        .collect();

    let exponential_indices: Vec<_> = ops
        .iter()
        .enumerate()
        .filter(|(_, op)| matches!(op.as_str(), "exponential" | "exponentialb"))
        .map(|(i, _)| i)
        .collect();
    budget.charge(ops.len().saturating_mul(exponential_indices.len() + 1))?;
    let all_fields: Vec<_> = (0..ops.len())
        .map(|i| {
            fields
                .get(i)
                .filter(|value| !matches!(value, Value::Null))
                .map(text)
        })
        .collect();
    let exponential_ops: Vec<_> = exponential_indices
        .iter()
        .map(|&i| ops[i].clone())
        .collect();
    let exponential_fields: Vec<_> = exponential_indices
        .iter()
        .map(|&i| all_fields[i].clone())
        .collect();
    if exponential_fields.iter().any(Option::is_none) {
        return Err("Window aggregate operation requires a field".into());
    }
    let exponential_outputs: Vec<_> = exponential_indices.iter().map(usize::to_string).collect();
    let mut measure_fields = Vec::new();
    for field in &exponential_fields {
        if !measure_fields.contains(field) {
            measure_fields.push(field.clone());
        }
    }
    let measure_accessors = measure_fields
        .iter()
        .map(|name| {
            let name = name.as_ref().unwrap();
            let descriptor =
                crate::value::object([("field".into(), string(name)), ("as".into(), string(name))]);
            super::fields::resolve(&descriptor, context, budget).map(super::fields::Field::Path)
        })
        .collect::<Result<Vec<_>>>()?;
    let decays: Vec<_> = measure_fields
        .iter()
        .map(|field| {
            aggregate::exponential_rate(&ops, &all_fields, get(spec, "aggregate_params"), field)
        })
        .collect();
    let sort = get(spec, "sort");
    let sortfields = names(get(sort, "field"));
    let sorted = !sortfields.is_empty();
    let frame = if let Value::Array(v) = get(spec, "frame") {
        v.clone()
    } else {
        vec![Value::Null, Value::Number(0.)]
    };
    if frame.len() != 2 {
        return Err("Window frame must contain two bounds".into());
    }
    let ignore = truthy(get(spec, "ignorePeers"));
    for (_, mut indices) in groups(rows, &groupby, budget)? {
        sort_indices(rows, &mut indices, sort, budget)?;
        let n = indices.len();
        let peers = indices
            .iter()
            .map(|i| {
                sortfields
                    .iter()
                    .map(|f| (rows[*i]).field(f))
                    .collect::<Vec<_>>()
            })
            .collect::<Vec<_>>();
        let mut exponential = (!exponential_indices.is_empty())
            .then(|| aggregate::cell::Cell::new(R::object([]), &decays, false));
        let (mut previous_start, mut previous_end) = (0, 0);
        let mut intervals = BTreeMap::new();
        let mut rank = 1;
        let mut dense = 1;
        for position in 0..n {
            budget.charge(1)?;
            if position > 0 && (!sorted || peers[position] != peers[position - 1]) {
                rank = position + 1;
                dense += 1
            }
            let mut peer_end = position;
            while sorted && peer_end + 1 < n && peers[peer_end + 1] == peers[position] {
                budget.charge(1)?;
                peer_end += 1
            }
            let bound = |v: &Value, default: usize| {
                if matches!(v, Value::Null) {
                    default
                } else {
                    (position as f64 + number(v))
                        .max(0.)
                        .min(n.saturating_sub(1) as f64) as usize
                }
            };
            let mut start = bound(&frame[0], 0);
            let mut end = bound(&frame[1], n.saturating_sub(1));
            if sorted && !ignore {
                while start > 0 && peers[start - 1] == peers[start] {
                    start -= 1;
                    budget.charge(1)?
                }
                while end + 1 < n && peers[end + 1] == peers[end] {
                    end += 1;
                    budget.charge(1)?
                }
            }
            if let Some(cell) = &mut exponential {
                for (positions, adding) in [
                    (previous_start..start, false),
                    (previous_end..end + 1, true),
                ] {
                    for position in positions {
                        let row = &rows[indices[position]];
                        budget.charge(measure_fields.len())?;
                        let values: Vec<_> = measure_fields
                            .iter()
                            .map(|field| row.field(field.as_deref().unwrap()))
                            .collect();
                        let id = context
                            .graph
                            .borrow()
                            .tuple_id(row)
                            .ok_or("Window input must be ingested")?;
                        cell.apply(&values, Some(row), id, adding, budget)?;
                    }
                }
                cell.publish(
                    &exponential_ops,
                    &exponential_fields,
                    &measure_accessors,
                    &exponential_outputs,
                    context,
                    budget,
                )?;
                previous_start = start;
                previous_end = end + 1;
            }
            for (i, op) in ops.iter().enumerate() {
                let fieldname = fields
                    .get(i)
                    .filter(|v| !matches!(v, Value::Null))
                    .map(text);
                let parameter = params
                    .get(i)
                    .filter(|v| !matches!(v, Value::Null))
                    .map(number)
                    .unwrap_or(1.);
                let value = match op.as_str() {
                    "exponential" | "exponentialb" => exponential
                        .as_ref()
                        .unwrap()
                        .tuple
                        .get(&i.to_string())
                        .unwrap(),
                    "row_number" => R::Number((position + 1) as f64),
                    "rank" => R::Number(rank as f64),
                    "dense_rank" => R::Number(dense as f64),
                    "percent_rank" => R::Number(if n < 2 {
                        0.
                    } else {
                        (rank - 1) as f64 / (n - 1) as f64
                    }),
                    "cume_dist" => R::Number((peer_end + 1) as f64 / n as f64),
                    "ntile" => {
                        if parameter < 1. || !parameter.is_finite() {
                            return Err("ntile requires a positive bucket count".into());
                        }
                        R::Number(((position as f64 * parameter) / n as f64).floor() + 1.)
                    }
                    "lag" | "lead" => {
                        let target = if op == "lag" {
                            position as f64 - parameter
                        } else {
                            position as f64 + parameter
                        };
                        if target < 0. || target >= n as f64 {
                            R::Null
                        } else {
                            (rows[indices[target as usize]]).field(
                                fieldname
                                    .as_deref()
                                    .ok_or("Window value operation requires a field")?,
                            )
                        }
                    }
                    "first_value" | "last_value" | "nth_value" => {
                        let target = match op.as_str() {
                            "first_value" => start,
                            "last_value" => end,
                            _ => start.saturating_add(parameter.max(1.) as usize - 1),
                        };
                        if target > end {
                            R::Null
                        } else {
                            (rows[indices[target]]).field(
                                fieldname
                                    .as_deref()
                                    .ok_or("Window value operation requires a field")?,
                            )
                        }
                    }
                    "ci0" | "ci1" => {
                        let key = (start, end, fieldname.clone());
                        if !intervals.contains_key(&key) {
                            let sample = if start <= end {
                                &indices[start..=end]
                            } else {
                                &[]
                            };
                            intervals.insert(
                                key.clone(),
                                aggregate::confidence(
                                    rows,
                                    sample,
                                    fieldname.as_deref(),
                                    context,
                                    budget,
                                )?,
                            );
                        }
                        intervals[&key][usize::from(op == "ci1")].clone()
                    }
                    _ => aggregate::value(
                        rows,
                        if start <= end {
                            &indices[start..=end]
                        } else {
                            &[]
                        },
                        op,
                        fieldname.as_deref(),
                        budget,
                    )?,
                };
                let name = &outputs[i];
                (rows[indices[position]]).set_field(name, value, budget)?
            }
        }
    }
    pulse.fields.extend(outputs);
    Ok(())
}
#[cfg(test)]
mod confidence_tests {
    use super::*;
    use crate::data::fixtures::transform;
    #[test]
    fn identical_frames_share_bootstrap_interval() {
        let parse =
            |s: &str| mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap();
        let Value::Array(rows) = parse(r#"[{"x":1},{"x":2},{"x":10},{"x":20}]"#) else {
            panic!()
        };
        let op = parse(
            r#"{"type":"window","fields":["x","x"],"ops":["ci0","ci1"],"as":["lo","hi"],"frame":[null,null]}"#,
        );
        let out = transform(
            rows,
            &[op],
            &mut RenderContext::default(),
            &mut Budget::new(100000, 10000),
        )
        .unwrap();
        for row in out {
            assert_eq!(field(&row, "lo"), Value::Number(1.5));
            assert_eq!(field(&row, "hi"), Value::Number(17.5));
        }
    }
}
#[cfg(test)]
mod exponential_tests {
    use super::*;
    #[test]
    fn exponential_window_parameters_follow_incremental_frame_removals() {
        let Value::Array(cases) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/exponential-window-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        for case in cases {
            let mut context = RenderContext::default();
            let mut budget = Budget::new(100000, 10000);
            let rows =
                crate::data::read_values(get(&case, "rows").clone(), &Value::Null, &mut budget)
                    .unwrap();
            let result = crate::data::transform(
                rows,
                std::slice::from_ref(get(&case, "op")),
                &mut context,
                &mut budget,
            )
            .unwrap();
            let Value::Array(expected) = get(&case, "expected") else {
                panic!()
            };
            for (actual, expected) in result.iter().zip(expected) {
                for field in ["a", "b"] {
                    assert!(
                        (actual.field(field).number() - number(get(expected, field))).abs() < 1e-12,
                        "{actual:?} {expected:?}"
                    );
                }
            }
        }
    }
}

#[cfg(test)]
mod peer_tests {
    use super::*;
    #[test]
    fn absent_sort_uses_distinct_positions_while_explicit_ties_keep_peer_semantics() {
        let Value::Array(cases) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/window-peer-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        for case in cases {
            let name = text(get(&case, "name"));
            let mut context = RenderContext::default();
            let mut budget = Budget::new(100000, 1000);
            let rows =
                crate::data::read_values(get(&case, "rows").clone(), &Value::Null, &mut budget)
                    .unwrap();
            let original = rows.clone();
            let Value::Array(ops) = get(&case, "transforms") else {
                panic!()
            };
            let out = crate::data::transform(rows, ops, &mut context, &mut budget).unwrap();
            let Value::Array(expected) = get(&case, "expected") else {
                panic!()
            };
            assert_eq!(out.len(), expected.len(), "{name}");
            for (actual, expected) in out.iter().zip(expected) {
                assert!(
                    original.iter().any(|row| row == actual),
                    "{name}: tuple identity"
                );
                let Value::Object(fields) = expected else {
                    panic!()
                };
                for (field, value) in fields {
                    let field = String::from_utf16_lossy(field);
                    assert_eq!(
                        actual
                            .get(&field)
                            .unwrap()
                            .into_value(&mut budget, 0)
                            .unwrap(),
                        *value,
                        "{name}: {field}"
                    );
                }
            }
        }
    }
    #[test]
    fn unsorted_rank_is_linear_and_keeps_the_arc_diagram_nodes_distinct() {
        let mut context = RenderContext::default();
        let rows = (0..77)
            .map(|index| R::object([("index".into(), R::Number(index as f64))]))
            .collect::<Vec<_>>();
        let original = rows.clone();
        let op = mcp_protocol_rust::json::parse(
            br#"{"type":"window","ops":["rank"],"as":["order"]}"#,
            Default::default(),
        )
        .unwrap();
        let out =
            crate::data::transform(rows, &[op], &mut context, &mut Budget::new(3000, 500)).unwrap();
        assert_eq!(out, original);
        for (index, row) in out.iter().enumerate() {
            assert_eq!(row.field("order"), R::Number((index + 1) as f64));
        }
    }
}
