use crate::{
    Budget,
    context::RenderContext,
    expression::RuntimeValue as R,
    value::{Value, text},
};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) fn warning(message: &str, budget: &mut Budget) -> Result<(), String> {
    budget.charge(message.len())?;
    #[cfg(target_arch = "wasm32")]
    if unsafe { crate::wasm::diagnostic(2, message.as_ptr(), message.len()) } != 0 {
        return Err("Vega diagnostic interrupted".into());
    }
    #[cfg(test)]
    MESSAGES.with(|messages| messages.borrow_mut().push(message.to_owned()));
    Ok(())
}

#[derive(Clone, Debug, Default)]
pub(crate) struct Extents {
    producers: BTreeMap<(String, String, Producer), (u64, Option<String>)>,
    bytes: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Producer {
    Field(String),
    Dynamic(String),
}

impl Extents {
    pub(crate) fn retain_scopes(
        &mut self,
        scopes: &BTreeSet<String>,
        budget: &mut Budget,
    ) -> Result<(), String> {
        budget.charge(self.bytes + self.producers.len())?;
        self.producers
            .retain(|(scope, _, _), _| scopes.contains(scope));
        self.bytes = self
            .producers
            .iter()
            .map(|((scope, data, producer), (_, field))| {
                scope.len()
                    + data.len()
                    + match producer {
                        Producer::Field(name) | Producer::Dynamic(name) => name.len(),
                    }
                    + field.as_ref().map_or(0, String::len)
            })
            .sum();
        Ok(())
    }
}

pub(crate) struct Extent {
    min: f64,
    max: f64,
}

impl Default for Extent {
    fn default() -> Self {
        Self {
            min: f64::INFINITY,
            max: f64::NEG_INFINITY,
        }
    }
}

impl Extent {
    pub(crate) fn add(&mut self, value: &R) {
        if matches!(value, R::Null | R::Undefined)
            || matches!(value, R::String(value) if value.is_empty())
        {
            return;
        }
        let value = value.number();
        // Comparisons deliberately retain infinities and ignore NaN.
        if value < self.min {
            self.min = value;
        }
        if value > self.max {
            self.max = value;
        }
    }

    pub(crate) fn finish(
        self,
        field: &str,
        data: Option<&str>,
        dynamic: Option<&str>,
        context: &RenderContext,
        budget: &mut Budget,
    ) -> Result<[R; 2], String> {
        let valid = self.min.is_finite() && self.max.is_finite();
        let result = if valid {
            [R::Number(self.min), R::Number(self.max)]
        } else {
            [R::Undefined, R::Undefined]
        };
        if valid && dynamic.is_none() {
            return Ok([R::Number(self.min), R::Number(self.max)]);
        }
        let producer = if let Some(data) = data {
            let mut candidate = context.scope.as_str();
            let mut scope = candidate;
            while dynamic.is_none() {
                budget.charge(candidate.len() + data.len() + 1)?;
                if context
                    .dataflow
                    .borrow()
                    .contains_key(&format!("{candidate}:{data}"))
                {
                    scope = candidate;
                    break;
                }
                let Some((parent, _)) = candidate.rsplit_once('/') else {
                    break;
                };
                candidate = parent;
            }
            let bytes = scope.len()
                + data.len()
                + dynamic.map_or(field.len(), |name| name.len() + field.len());
            budget.charge(bytes + 1)?;
            budget.items(bytes)?;
            let key = (
                scope.to_owned(),
                data.to_owned(),
                dynamic.map_or_else(
                    || Producer::Field(field.to_owned()),
                    |name| Producer::Dynamic(name.to_owned()),
                ),
            );
            let revision = context.revisions.get(data).copied().unwrap_or(0);
            let signature = (revision, dynamic.map(|_| field.to_owned()));
            let cache = context.extents.borrow();
            if cache.producers.get(&key) == Some(&signature) {
                return Ok(result);
            }
            if !cache.producers.contains_key(&key) {
                budget.items(cache.producers.len() + 1)?;
                budget.items(cache.bytes + bytes)?;
            } else {
                let old_field_bytes = cache.producers[&key].1.as_ref().map_or(0, String::len);
                budget.items(
                    cache.bytes - old_field_bytes + signature.1.as_ref().map_or(0, String::len),
                )?;
            }
            Some((key, signature, bytes))
        } else {
            None
        };
        if !valid {
            budget.charge(field.len() + 1)?;
            budget.items(field.len())?;
            let min = text(&Value::Number(self.min));
            let max = text(&Value::Number(self.max));
            let message = if field.is_empty() {
                format!("Infinite extent: [{min}, {max}]")
            } else {
                format!("Infinite extent for field \"{field}\": [{min}, {max}]")
            };
            warning(&message, budget)?;
        }
        if let Some((key, signature, bytes)) = producer {
            let mut cache = context.extents.borrow_mut();
            let field_bytes = signature.1.as_ref().map_or(0, String::len);
            if let Some((_, old_field)) = cache.producers.insert(key, signature) {
                cache.bytes = cache.bytes - old_field.as_ref().map_or(0, String::len) + field_bytes;
            } else {
                cache.bytes += bytes;
            }
        }
        Ok(result)
    }
}

#[cfg(test)]
thread_local! {
    static MESSAGES: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

#[cfg(test)]
mod tests {
    use crate::{
        Budget, context::RenderContext, data, expression::RuntimeValue as R, prepare, value::Value,
    };
    use std::collections::BTreeMap;

    fn parse(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }

    fn messages() -> Vec<String> {
        super::MESSAGES.with(|messages| std::mem::take(&mut *messages.borrow_mut()))
    }

    fn prepare(source: &str) -> RenderContext {
        prepare::prepare(
            &parse(source),
            &Value::Null,
            &BTreeMap::new(),
            &mut Budget::new(100_000, 10_000),
        )
        .unwrap()
    }

    #[test]
    fn numeric_domain_warnings_use_raw_extents_and_upstream_coercions() {
        for (values, bounds) in [
            ("[]", Some("Infinity, -Infinity")),
            (r#"[{"x":null},{}]"#, Some("Infinity, -Infinity")),
            (r#"[{"x":""},{"x":"invalid"}]"#, Some("Infinity, -Infinity")),
            (r#"[{"x":"Infinity"}]"#, Some("Infinity, Infinity")),
            (r#"[{"x":1},{"x":"Infinity"}]"#, Some("1, Infinity")),
            (r#"[{"x":"-Infinity"}]"#, Some("-Infinity, -Infinity")),
            (r#"[{"x":" "},{"x":false}]"#, None),
            (r#"[{"x":1}]"#, None),
        ] {
            messages();
            prepare(&format!(
                r#"{{"data":[{{"name":"t","values":{values}}}],"scales":[{{"name":"x","domain":{{"data":"t","field":"x"}},"range":[0,1]}}]}}"#
            ));
            assert_eq!(
                messages(),
                bounds
                    .map(|bounds| format!("Infinite extent for field \"x\": [{bounds}]"))
                    .into_iter()
                    .collect::<Vec<_>>(),
                "{values}"
            );
        }
    }

    #[test]
    fn numeric_domains_warn_per_source_and_share_static_extent_producers() {
        messages();
        prepare(
            r#"{"data":[{"name":"t","values":[{"y":3}]}],"scales":[{"name":"a","domain":{"data":"t","fields":["x","y"]},"range":[0,1]},{"name":"b","domain":{"data":"t","field":"x"},"domainRaw":{"signal":"[0,1]"},"range":[0,1]}]}"#,
        );
        assert_eq!(
            messages(),
            ["Infinite extent for field \"x\": [Infinity, -Infinity]"]
        );
        prepare(
            r#"{"data":[{"name":"t","values":[]}],"scales":[{"name":"x","domain":{"data":"t","fields":["x","y"]},"range":[0,1]}]}"#,
        );
        assert_eq!(
            messages(),
            [
                "Infinite extent for field \"x\": [Infinity, -Infinity]",
                "Infinite extent for field \"y\": [Infinity, -Infinity]"
            ]
        );
    }

    #[test]
    fn discrete_quantile_and_literal_domains_do_not_warn() {
        messages();
        for kind in ["ordinal", "band", "point", "quantile", "bin-ordinal"] {
            prepare(&format!(
                r#"{{"data":[{{"name":"t","values":[]}}],"scales":[{{"name":"x","type":"{kind}","domain":{{"data":"t","field":"x"}},"range":[0,1]}}]}}"#
            ));
        }
        prepare(r#"{"scales":[{"name":"x","domain":[],"range":[0,1]}]}"#);
        assert!(messages().is_empty());
    }

    #[test]
    fn extent_warnings_follow_source_revisions_without_repeating_on_refresh() {
        messages();
        let source = r#"{"data":[{"name":"t","values":[]}],"scales":[{"name":"x","domain":{"data":"t","field":"x"},"range":[0,1]}]}"#;
        let mut context = prepare(source);
        assert_eq!(messages().len(), 1);
        prepare::refresh(
            &mut context,
            &parse(source),
            &mut Budget::new(100_000, 10_000),
        )
        .unwrap();
        assert!(messages().is_empty());
        let changed = source.replace("\"values\":[]", "\"values\":[{\"x\":null}]");
        prepare::refresh(
            &mut context,
            &parse(&changed),
            &mut Budget::new(100_000, 10_000),
        )
        .unwrap();
        assert_eq!(messages().len(), 1);
    }

    #[test]
    fn dynamic_fields_keep_distinct_producers_and_warn_when_switched_back() {
        messages();
        let mut view = crate::engine::View::default();
        view.render_request(br#"{"spec":{"signals":[{"name":"field","value":"x"}],"data":[{"name":"t","values":[]}],"scales":[{"name":"a","domain":{"data":"t","field":{"signal":"field"}},"range":[0,1]},{"name":"b","domain":{"data":"t","field":{"signal":"field"}},"range":[0,1]}]},"options":{"format":"svg"}}"#).unwrap();
        assert_eq!(messages().len(), 2);
        for field in ["y", "x"] {
            view.render_request(
                format!(r#"{{"options":{{"format":"svg","signals":{{"field":"{field}"}}}}}}"#)
                    .as_bytes(),
            )
            .unwrap();
            assert_eq!(
                messages(),
                vec![format!("Infinite extent for field \"{field}\": [Infinity, -Infinity]"); 2]
            );
        }
    }

    #[test]
    fn explicit_extent_warns_and_publishes_undefined_endpoints() {
        messages();
        let mut context = RenderContext::default();
        let op = parse(r#"{"type":"extent","field":"x","signal":"extent"}"#);
        data::transform(
            Vec::new(),
            &[op],
            &mut context,
            &mut Budget::new(100_000, 10_000),
        )
        .unwrap();
        assert_eq!(
            messages(),
            ["Infinite extent for field \"x\": [Infinity, -Infinity]"]
        );
        let R::Array(values) = &context.signals["extent"] else {
            panic!("extent must be an array");
        };
        assert_eq!(values.borrow().values, [R::Undefined, R::Undefined]);
    }

    #[test]
    fn refused_warning_does_not_mark_the_producer_as_reported() {
        messages();
        let context = RenderContext::default();
        assert!(
            super::Extent::default()
                .finish("x", Some("t"), None, &context, &mut Budget::new(8, 100))
                .is_err()
        );
        assert!(messages().is_empty());
        super::Extent::default()
            .finish("x", Some("t"), None, &context, &mut Budget::new(1000, 100))
            .unwrap();
        assert_eq!(messages().len(), 1);
    }

    #[test]
    fn producer_cache_is_shared_bounded_and_pruned_with_scopes() {
        messages();
        let mut context = RenderContext::default();
        super::Extent::default()
            .finish("x", Some("t"), None, &context, &mut Budget::new(1000, 3))
            .unwrap();
        assert_eq!(messages().len(), 1);
        let child = context.clone();
        super::Extent::default()
            .finish("x", Some("t"), None, &child, &mut Budget::new(1000, 3))
            .unwrap();
        assert!(messages().is_empty());
        assert!(
            super::Extent::default()
                .finish("y", Some("t"), None, &child, &mut Budget::new(1000, 3))
                .is_err()
        );
        let mut child = context.clone();
        child.scope = "$/gone".into();
        child.dataflow.borrow_mut().clear();
        super::Extent::default()
            .finish("z", Some("t"), None, &child, &mut Budget::new(1000, 100))
            .unwrap();
        assert_eq!(context.extents.borrow().producers.len(), 2);
        context.prune_scopes(&mut Budget::new(1000, 100)).unwrap();
        assert_eq!(context.extents.borrow().producers.len(), 1);
    }
}
