use super::*;

#[derive(Clone, Debug)]
pub(crate) struct State {
    pub key: String,
    url: R,
    pub format: R,
    versions: BTreeMap<String, u64>,
    generation: u64,
}

fn expression(value: &Value, output: &mut String, budget: &mut Budget) -> Result<(), String> {
    budget.charge(1)?;
    if let Some(Value::String(source)) = value.get("signal") {
        budget.charge(source.len() + 2)?;
        output.push('(');
        output.push_str(&String::from_utf16_lossy(source));
        output.push(')');
    } else {
        match value {
            Value::Array(values) => {
                output.push('[');
                for (index, value) in values.iter().enumerate() {
                    if index != 0 {
                        output.push(',');
                    }
                    expression(value, output, budget)?;
                }
                output.push(']');
            }
            Value::Object(fields) => {
                output.push('{');
                for (index, (key, value)) in fields.iter().enumerate() {
                    if index != 0 {
                        output.push(',');
                    }
                    budget.charge(key.len() + 3)?;
                    output.push_str(&mcp_protocol_rust::json::stringify(&Value::String(
                        key.clone(),
                    )));
                    output.push(':');
                    expression(value, output, budget)?;
                }
                output.push('}');
            }
            _ => {
                if let Value::String(value) = value {
                    budget.charge(value.len())?;
                }
                output.push_str(&mcp_protocol_rust::json::stringify(value));
            }
        }
    }
    Ok(())
}

impl State {
    pub fn resolve(
        spec: &Value,
        prior: Option<&Self>,
        key: &str,
        context: &RenderContext,
        budget: &mut Budget,
    ) -> Result<Self, String> {
        let mut versions = BTreeMap::new();
        let mut parameter = |name: &str| -> Result<R, String> {
            let value = spec.get(name).unwrap_or(&Value::Null);
            if let Some(Value::String(source)) = value.get("signal") {
                let source = String::from_utf16_lossy(source);
                if let Some(value) = context.signals.get(&source) {
                    versions.extend(context.signal_versions(std::iter::once(&source)));
                    return Ok(value.clone());
                }
                return evaluate_cached(
                    &source,
                    format!("{key}:load:{name}"),
                    None,
                    context,
                    budget,
                );
            }
            if name == "format" && matches!(value, Value::Object(_) | Value::Array(_)) {
                let mut source = String::new();
                expression(value, &mut source, budget)?;
                evaluate_cached(&source, format!("{key}:load:{name}"), None, context, budget)
            } else {
                R::from_value(value, budget, 0)
            }
        };
        let url = parameter("url")?;
        let format = parameter("format")?;
        if let Some(prior) = prior.filter(|prior| {
            prior.url == url && prior.format == format && prior.versions == versions
        }) {
            budget.charge(prior.key.len() + prior.versions.len())?;
            return Ok(prior.clone());
        }
        let generation = prior.map_or(Ok(1), |prior| {
            prior
                .generation
                .checked_add(1)
                .filter(|generation| *generation <= 9_007_199_254_740_991)
                .ok_or("Vega resource generation limit exceeded")
        })?;
        url.coercion_work(budget)?;
        let url_text = url.text();
        budget.charge(key.len().saturating_add(url_text.len()).saturating_add(64))?;
        let resource = crate::value::object([
            ("dataset".into(), string(key)),
            ("generation".into(), Value::Number(generation as f64)),
            ("url".into(), string(&url_text)),
        ]);
        Ok(Self {
            key: format!("\0data:{}", mcp_protocol_rust::json::stringify(&resource)),
            url,
            format,
            versions,
            generation,
        })
    }
    pub fn read(
        &self,
        files: &BTreeMap<String, Resource>,
        format: &Value,
        budget: &mut Budget,
    ) -> Result<Vec<R>, String> {
        self.url.coercion_work(budget)?;
        let url = self.url.text();
        let source = files
            .get(&url)
            .or_else(|| files.get(&self.key))
            .ok_or_else(|| self.key.clone())?;
        match source {
            Resource::Text(source) => match data::read_loaded(source, format, budget) {
                Ok(rows) => Ok(rows),
                Err(data::ReadError::Fatal(error)) => Err(error),
                Err(data::ReadError::Ingestion(error)) => {
                    budget.charge(url.len().saturating_add(error.len()).saturating_add(24))?;
                    budget.items(url.len().saturating_add(error.len()))?;
                    crate::diagnostics::warning(
                        &format!("Data ingestion failed {url} {error}"),
                        budget,
                    )?;
                    Ok(vec![])
                }
            },
            Resource::Failed(error) => {
                budget.charge(url.len().saturating_add(error.len()).saturating_add(16))?;
                budget.items(url.len().saturating_add(error.len()))?;
                crate::diagnostics::warning(&format!("Loading failed {url} {error}"), budget)?;
                Ok(vec![])
            }
        }
    }
}

// Vega starts static root requests before running the dataflow. Dynamic loads
// and group subflows instead suspend an already-running pulse.
pub(super) fn preflight(
    spec: &Value,
    context: &RenderContext,
    files: &BTreeMap<String, Resource>,
    budget: &mut Budget,
) -> Result<(), String> {
    if context.scope != "$" {
        return Ok(());
    }
    let Some(Value::Array(datasets)) = spec.get("data") else {
        return Ok(());
    };
    for dataset in datasets {
        budget.charge(1)?;
        let Some(Value::String(url)) = dataset.get("url") else {
            continue;
        };
        let Some(name) = dataset.get("name") else {
            continue;
        };
        crate::value::work(name, budget, 0)?;
        let key = format!("{}:{}", context.scope, text(name));
        if context.dataflow.borrow().contains_key(&key)
            || has_signal(dataset.get("format").unwrap_or(&Value::Null), budget, 0)?
        {
            continue;
        }
        budget.charge(url.len())?;
        if files.contains_key(&String::from_utf16_lossy(url)) {
            continue;
        }
        let load = State::resolve(dataset, None, &key, context, budget)?;
        budget.charge(load.key.len())?;
        if !files.contains_key(&load.key) {
            return Err(load.key);
        }
    }
    Ok(())
}

fn has_signal(value: &Value, budget: &mut Budget, depth: usize) -> Result<bool, String> {
    budget.charge(1)?;
    if depth > 128 {
        return Err("Value nesting limit exceeded".into());
    }
    match value {
        Value::Object(fields) => {
            budget.charge(fields.len())?;
            if value.get("signal").is_some_and(crate::value::truthy) {
                return Ok(true);
            }
            for (_, value) in fields {
                if has_signal(value, budget, depth + 1)? {
                    return Ok(true);
                }
            }
        }
        Value::Array(values) => {
            for value in values {
                if has_signal(value, budget, depth + 1)? {
                    return Ok(true);
                }
            }
        }
        _ => (),
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unchanged_format_reference_does_not_parse_mutated_properties_until_forced() {
        let spec=mcp_protocol_rust::json::parse(br#"{"signals":[{"name":"fmt","value":{"property":"a"}}],"data":[{"name":"t","url":"rows.json","format":{"signal":"fmt"}}]}"#,Default::default()).unwrap();
        let files = BTreeMap::from([(
            "rows.json".into(),
            r#"{"a":[{"x":1}],"b":[{"x":2}]}"#.into(),
        )]);
        let mut budget = Budget::new(100000, 10000);
        let mut context = prepare(&spec, &Value::Null, &files, &mut budget).unwrap();
        let first = context.datasets["t"][0].clone();
        context
            .signals
            .get_mut("fmt")
            .unwrap()
            .set_field("property", R::string("b"), &mut budget)
            .unwrap();
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_eq!(context.datasets["t"][0], first);
        assert_eq!(first.field("x"), R::Number(1.));
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .force_signal("$", "fmt");
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_eq!(context.datasets["t"][0].field("x"), R::Number(2.));
        assert_ne!(context.datasets["t"][0], first);
    }
}

#[cfg(test)]
mod ingestion_tests {
    use super::*;
    fn parse(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }
    #[test]
    fn loaded_ingestion_outcomes_match_recorded_reference_while_inline_stays_hard() {
        let cases = parse(include_str!("../test/loaded-read-reference.json"));
        let Value::Array(cases) = cases else { panic!() };
        for case in cases {
            let source = text(case.get("source").unwrap());
            let format = case.get("format").unwrap().clone();
            let spec = crate::value::object([(
                "data".into(),
                Value::Array(vec![crate::value::object([
                    ("name".into(), string("t")),
                    ("url".into(), string("rows.json")),
                    ("format".into(), format.clone()),
                ])]),
            )]);
            let mut budget = Budget::new(100_000, 10_000);
            let mut context = prepare(
                &spec,
                &Value::Null,
                &BTreeMap::from([("rows.json".into(), source.clone())]),
                &mut budget,
            )
            .unwrap_or_else(|error| panic!("{}: {error}", text(case.get("name").unwrap())));
            assert!(
                context.datasets["t"].is_empty(),
                "{}",
                text(case.get("name").unwrap())
            );
            let revision = context.revisions["t"];
            refresh(&mut context, &spec, &mut budget).unwrap();
            assert_eq!(context.revisions["t"], revision);
            assert_eq!(
                data::read_data(&source, &format, &mut budget).is_err(),
                case.get("inlineError") == Some(&Value::Bool(true))
            );
        }
    }
    #[test]
    fn loaded_json_depth_and_reader_budgets_remain_hard_errors() {
        let context = RenderContext::default();
        let spec = parse(r#"{"url":"rows.json"}"#);
        let load =
            State::resolve(&spec, None, "$:t", &context, &mut Budget::new(10000, 1000)).unwrap();
        for (source, operations, items) in [
            ("[".repeat(129) + &"]".repeat(129), 100_000, 1000),
            ("[]".into(), 0, 1000),
            ("[{},{}]".into(), 100_000, 1),
        ] {
            let files = BTreeMap::from([("rows.json".into(), Resource::Text(source))]);
            assert!(
                load.read(&files, &Value::Null, &mut Budget::new(operations, items))
                    .is_err()
            );
        }
        let files = BTreeMap::from([("rows.json".into(), Resource::Text("{bad".into()))]);
        assert!(
            load.read(&files, &Value::Null, &mut Budget::new(10000, 1000))
                .unwrap()
                .is_empty()
        );
    }
}
