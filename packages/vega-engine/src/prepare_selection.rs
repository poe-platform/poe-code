use crate::{
    Budget,
    context::RenderContext,
    value::{Value, text},
};
use std::collections::BTreeSet;

pub(super) fn plan(
    spec: &Value,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<(), String> {
    scope(spec, context, &BTreeSet::new(), &mut Vec::new(), budget, 0)
}

fn scope<'a>(
    spec: &'a Value,
    context: &RenderContext,
    hidden: &BTreeSet<String>,
    scales: &mut Vec<&'a Value>,
    budget: &mut Budget,
    depth: usize,
) -> Result<(), String> {
    budget.charge(1)?;
    if depth > 128 {
        return Err("Selection planning nesting limit exceeded".into());
    }
    budget.items(scales.len() + 1)?;
    scales.push(spec);
    for key in ["signals", "data", "scales", "projections"] {
        if let Some(value) = spec.get(key) {
            expressions(value, context, hidden, budget, 0)?;
        }
    }
    if depth == 0
        && context.scope == "$"
        && let Some(signals) = context.guide_config.get("signals")
    {
        expressions(signals, context, hidden, budget, 0)?;
    }
    super::guides::visit(
        spec,
        &context.guide_config,
        &|name, budget| super::guides::scale_kind(scales, &context.scales, name, budget),
        budget,
        &mut |_, value, budget| expressions(value, context, hidden, budget, 0),
    )?;
    if let Some(Value::Array(marks)) = spec.get("marks") {
        for mark in marks {
            budget.charge(1)?;
            for key in [
                "encode",
                "on",
                "transform",
                "sort",
                "clip",
                "layout",
                "from",
            ] {
                if let Some(value) = mark.get(key) {
                    expressions(value, context, hidden, budget, 0)?;
                }
            }
            if mark.get("type").is_some_and(|v| text(v) == "group") {
                for name in hidden {
                    budget.charge(name.len() + 1)?;
                }
                let mut local = hidden.clone();
                for key in ["data", "marks"] {
                    if let Some(Value::Array(definitions)) = mark.get(key) {
                        for definition in definitions {
                            budget.charge(1)?;
                            if let Some(name) = definition.get("name") {
                                crate::value::work(name, budget, 0)?;
                                budget.items(local.len() + 1)?;
                                local.insert(text(name));
                            }
                        }
                    }
                }
                if let Some(name) = mark
                    .get("from")
                    .and_then(|f| f.get("facet"))
                    .and_then(|f| f.get("name"))
                {
                    crate::value::work(name, budget, 0)?;
                    budget.items(local.len() + 1)?;
                    local.insert(text(name));
                }
                scope(mark, context, &local, scales, budget, depth + 1)?;
            }
        }
    }
    scales.pop();
    Ok(())
}

fn expressions(
    value: &Value,
    context: &RenderContext,
    hidden: &BTreeSet<String>,
    budget: &mut Budget,
    depth: usize,
) -> Result<(), String> {
    budget.charge(1)?;
    if depth > 128 {
        return Err("Selection planning nesting limit exceeded".into());
    }
    match value {
        Value::Array(values) => {
            for value in values {
                expressions(value, context, hidden, budget, depth + 1)?;
            }
        }
        Value::Object(fields) => {
            for (key, child) in fields {
                budget.charge(key.len() + 1)?;
                let key = String::from_utf16_lossy(key);
                // Literal input rows and signal values may contain arbitrary user
                // fields named signal/update; they are not Vega expressions.
                if matches!(key.as_str(), "value" | "values")
                    && child.get("signal").is_none()
                    && value.get("trigger").is_none()
                {
                    continue;
                }
                if (matches!(
                    key.as_str(),
                    "expr" | "update" | "init" | "test" | "trigger"
                ) || (key == "signal" && value.get("type").is_none())
                    || (value.get("trigger").is_some()
                        && matches!(
                            key.as_str(),
                            "insert" | "remove" | "toggle" | "modify" | "values"
                        )))
                    && matches!(child, Value::String(_))
                {
                    budget.charge(match child {
                        Value::String(s) => s.len(),
                        _ => 0,
                    })?;
                    let expression = context.cached_expression(&text(child), budget)?;
                    for name in &expression.selection_unit_dependencies {
                        budget.charge(name.len() + 1)?;
                        if !hidden.contains(name) {
                            budget.items(context.selection_units.borrow().len() + 1)?;
                            context.selection_units.borrow_mut().insert(name.clone());
                        }
                    }
                } else {
                    expressions(child, context, hidden, budget, depth + 1)?;
                }
            }
        }
        _ => (),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn planning_ignores_literal_payloads_and_local_store_references() {
        let spec = mcp_protocol_rust::json::parse(
            br#"{"signals":[{"name":"payload","value":{"update":"vlSelectionTest('s',{x:2},'intersect')"}}],"data":[{"name":"s","values":[{"signal":"vlSelectionTest('s',{x:2},'intersect')"}]}],"marks":[{"type":"group","data":[{"name":"s","values":[]}],"signals":[{"name":"local","update":"vlSelectionTest('s',{x:2},'intersect')"}]}]}"#,
            Default::default(),
        ).unwrap();
        let context = RenderContext::default();
        let mut budget = Budget::new(100000, 1000);
        plan(&spec, &context, &mut budget).unwrap();
        assert!(context.selection_units.borrow().is_empty());
        // Cached parsing of a child-local call must not suppress a subsequent
        // registration for the same expression in its actual evaluation scope.
        context
            .compiled("vlSelectionTest('s',{x:2},'intersect')", &mut budget)
            .unwrap();
        assert!(context.selection_units.borrow().contains("s"));
    }

    #[test]
    fn planning_limits_nested_uninstantiated_scopes_and_expression_work() {
        let mut spec = mcp_protocol_rust::json::parse(
            br#"{"type":"group","signals":[{"name":"test","update":"vlSelectionTest('s',{x:2},'intersect')"}]}"#,
            Default::default(),
        ).unwrap();
        for _ in 0..4 {
            spec = crate::value::object([
                ("type".into(), crate::value::string("group")),
                ("marks".into(), Value::Array(vec![spec])),
            ]);
        }
        let context = RenderContext::default();
        assert_eq!(
            plan(&spec, &context, &mut Budget::new(8, 100)).unwrap_err(),
            "Vega operation limit exceeded"
        );
        assert_eq!(
            plan(&spec, &context, &mut Budget::new(100000, 2)).unwrap_err(),
            "Vega item limit exceeded"
        );
        plan(&spec, &context, &mut Budget::new(100000, 100)).unwrap();
        assert!(context.selection_units.borrow().contains("s"));
    }
}
