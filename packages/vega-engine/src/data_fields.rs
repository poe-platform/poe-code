use super::*;

#[derive(Clone, Debug)]
pub(crate) enum Field {
    Path(Rc<Metadata>),
    Expression {
        source: String,
        expression: Rc<crate::expression::Expression>,
        parameters: Vec<R>,
    },
}
impl Field {
    pub(crate) fn resolve(
        value: &Value,
        context: &RenderContext,
        budget: &mut Budget,
    ) -> Result<Self> {
        if value.get("signal").is_none()
            && let Some(source) = value.get("expr")
        {
            let source = text(source);
            let expression = context.compiled(&source, budget)?;
            budget.charge(
                expression.dependencies().len() + expression.dataset_dependencies().len(),
            )?;
            let mut parameters = expression
                .dependencies()
                .iter()
                .filter(|name| name.as_str() != "datum")
                .map(|name| match name.as_str() {
                    "width" => R::Number(context.width),
                    "height" => R::Number(context.height),
                    "event" => context.event.clone(),
                    _ => context.signals.get(name).cloned().unwrap_or(R::Undefined),
                })
                .collect::<Vec<_>>();
            for name in expression.dataset_dependencies() {
                parameters.push(R::Number(
                    context.revisions.get(name).copied().unwrap_or(0) as f64
                ));
            }
            return Ok(Self::Expression {
                source,
                expression,
                parameters,
            });
        }
        resolve(value, context, budget).map(Self::Path)
    }

    pub(crate) fn name(&self) -> &str {
        match self {
            Self::Path(field) => &field.name,
            Self::Expression { .. } => "",
        }
    }
    pub(crate) fn read(&self, row: &R, context: &RenderContext, budget: &mut Budget) -> Result<R> {
        match self {
            Self::Path(field) => {
                budget.charge(field.path.len() + 1)?;
                let mut value = row.clone();
                for key in crate::value::field_keys(&field.path) {
                    budget.charge(
                        key.len()
                            + match &value {
                                R::Object(fields) => fields.borrow().len(),
                                R::Array(array) => array.borrow().fields.len(),
                                _ => 1,
                            },
                    )?;
                    value = value.get(&key).unwrap_or(R::Undefined);
                }
                Ok(value)
            }
            Self::Expression { source, .. } => context.evaluate(source, row, budget),
        }
    }
    pub(crate) fn same(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Path(a), Self::Path(b)) => Rc::ptr_eq(a, b),
            (
                Self::Expression {
                    expression: a,
                    parameters: ap,
                    ..
                },
                Self::Expression {
                    expression: b,
                    parameters: bp,
                    ..
                },
            ) => Rc::ptr_eq(a, b) && ap == bp,
            _ => false,
        }
    }
}

#[derive(Debug)]
pub(crate) struct Metadata {
    pub path: String,
    pub name: String,
    pub fields: R,
}
#[derive(Clone, Debug)]
struct DynamicField {
    alias: Option<String>,
    name: Option<R>,
    value: Option<Vec<Rc<Metadata>>>,
}
#[derive(Default, Debug)]
pub(crate) struct Scope {
    literal: BTreeMap<String, Rc<Metadata>>,
    dynamic: BTreeMap<String, DynamicField>,
}
fn metadata(raw: Value, alias: Option<String>, budget: &mut Budget) -> Result<Rc<Metadata>> {
    let path = if let Value::String(value) = &raw {
        String::from_utf16_lossy(value)
    } else {
        String::new()
    };
    budget.charge(path.len() + alias.as_ref().map_or(0, String::len) + 1)?;
    let keys = crate::value::field_keys(&path);
    let field = if keys.len() == 1 {
        R::string(&keys[0])
    } else {
        R::from_value(&raw, budget, 0)?
    };
    Ok(Rc::new(Metadata {
        path,
        name: alias
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| field.text()),
        fields: R::array(vec![field]),
    }))
}
fn declaration(value: &Value) -> Result<Option<(Value, Option<String>, bool)>> {
    match value {
        Value::Null => Ok(None),
        Value::String(_) | Value::Number(_) | Value::Bool(_) => {
            Ok(truthy(value).then(|| (value.clone(), None, false)))
        }
        Value::Object(_) if value.get("expr").is_some() => Ok(None),
        Value::Object(_) => {
            let alias = value.get("as").map(text).filter(|s| !s.is_empty());
            if let Some(source) = value.get("signal") {
                Ok(Some((source.clone(), None, true)))
            } else if let Some(path) = value.get("field") {
                Ok(truthy(path).then(|| (path.clone(), alias, false)))
            } else {
                Err("Invalid field reference".into())
            }
        }
        _ => Err("Invalid field reference".into()),
    }
}
fn owner(
    scopes: &BTreeMap<String, Scope>,
    scope: &str,
    key: &str,
    dynamic: bool,
    budget: &mut Budget,
) -> Result<Option<String>> {
    let mut current = scope;
    loop {
        budget.charge(current.len() + key.len() + 1)?;
        if scopes.get(current).is_some_and(|v| {
            if dynamic {
                v.dynamic.contains_key(key)
            } else {
                v.literal.contains_key(key)
            }
        }) {
            return Ok(Some(current.into()));
        }
        let Some((parent, _)) = current.rsplit_once('/') else {
            return Ok(None);
        };
        current = parent;
    }
}
fn declare(value: &Value, context: &RenderContext, budget: &mut Budget) -> Result<()> {
    let Some((path, alias, dynamic)) = declaration(value)? else {
        return Ok(());
    };
    budget.charge(text(&path).len() + alias.as_ref().map_or(0, String::len) + 1)?;
    // The authored field spelling and optional accessor name identify the runtime
    // field cache. Preserve the recorded concatenation collision semantics.
    let key = if dynamic {
        text(&path)
    } else {
        format!(
            "{}_{}",
            text(&path),
            alias.as_deref().unwrap_or("undefined")
        )
    };
    let mut scopes = context.field_accessors.borrow_mut();
    if owner(&scopes, &context.scope, &key, dynamic, budget)?.is_some() {
        return Ok(());
    }
    budget.charge(scopes.len())?;
    budget.items(scopes.len() + usize::from(!scopes.contains_key(&context.scope)))?;
    let count = scopes
        .values()
        .map(|s| s.literal.len() + s.dynamic.len())
        .sum::<usize>();
    budget.items(count + 1)?;
    let scope = scopes.entry(context.scope.clone()).or_default();
    if dynamic {
        scope.dynamic.insert(
            key,
            DynamicField {
                alias,
                name: None,
                value: None,
            },
        );
    } else {
        scope.literal.insert(key, metadata(path, alias, budget)?);
    }
    Ok(())
}
fn update_dynamic(source: &str, context: &RenderContext, budget: &mut Budget) -> Result<()> {
    let (alias, previous) = {
        let scopes = context.field_accessors.borrow();
        let entry = &scopes[&context.scope].dynamic[source];
        (entry.alias.clone(), entry.name.clone())
    };
    let name = if let Some(value) = context.signals.get(source) {
        value.clone()
    } else {
        crate::prepare::evaluate_cached(
            source,
            format!("{}:field-parameter:{source}", context.scope),
            None,
            context,
            budget,
        )?
    };
    if previous.as_ref() == Some(&name) {
        return Ok(());
    }
    let paths = match &name {
        R::String(_) | R::Number(_) | R::Bool(_) => vec![name.clone()],
        R::Array(values) => {
            let values = values.borrow();
            budget.items(values.values.len())?;
            budget.charge(values.values.len())?;
            values.values.clone()
        }
        _ => return Err("Dynamic field name must be a string or array".into()),
    };
    let mut value = Vec::with_capacity(paths.len());
    for path in paths {
        if !matches!(path, R::String(_) | R::Number(_) | R::Bool(_)) {
            return Err("Invalid dynamic field name".into());
        }
        value.push(metadata(
            path.into_value(budget, 0)?,
            if matches!(name, R::Array(_)) {
                None
            } else {
                alias.clone()
            },
            budget,
        )?);
    }
    let mut scopes = context.field_accessors.borrow_mut();
    let entry = scopes
        .get_mut(&context.scope)
        .unwrap()
        .dynamic
        .get_mut(source)
        .unwrap();
    entry.name = Some(name);
    entry.value = Some(value);
    Ok(())
}
pub(crate) fn resolve(
    value: &Value,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<Rc<Metadata>> {
    resolve_parameter(value, context, budget, false)?
        .pop()
        .ok_or_else(|| "Field accessor has not been initialized".into())
}
pub(crate) fn resolve_parameter(
    value: &Value,
    context: &RenderContext,
    budget: &mut Budget,
    array: bool,
) -> Result<Vec<Rc<Metadata>>> {
    declare(value, context, budget)?;
    let (path, alias, dynamic) = declaration(value)?.ok_or("Bin requires a field accessor")?;
    let key = if dynamic {
        text(&path)
    } else {
        format!(
            "{}_{}",
            text(&path),
            alias.as_deref().unwrap_or("undefined")
        )
    };
    let scope = owner(
        &context.field_accessors.borrow(),
        &context.scope,
        &key,
        dynamic,
        budget,
    )?
    .unwrap();
    if !dynamic {
        budget.items(1)?;
        return Ok(vec![
            context.field_accessors.borrow()[&scope].literal[&key].clone(),
        ]);
    }
    if scope == context.scope {
        update_dynamic(&key, context, budget)?;
    }
    let scopes = context.field_accessors.borrow();
    let entry = &scopes[&scope].dynamic[&key];
    if !array && !matches!(entry.name, Some(R::String(_) | R::Number(_) | R::Bool(_))) {
        return Err("Bin field must resolve to a string in its lexical scope".into());
    }
    let values = entry.value.as_ref().ok_or_else(|| {
        "Inherited field accessor has not been initialized in its lexical scope".to_owned()
    })?;
    budget.items(values.len())?;
    budget.charge(values.len())?;
    Ok(values.clone())
}
/// Register current-scope field declarations, without evaluating their signals.
pub fn register_fields(spec: &Value, context: &RenderContext, budget: &mut Budget) -> Result<()> {
    for collection in ["data", "marks"] {
        if let Some(Value::Array(items)) = spec.get(collection) {
            budget.items(items.len())?;
            for item in items {
                budget.charge(1)?;
                if let Some(Value::Array(ops)) = item.get("transform") {
                    budget.items(ops.len())?;
                    for op in ops {
                        register_transform(op, context, budget)?;
                    }
                }
                if collection == "marks"
                    && let Some(field) = item
                        .get("from")
                        .and_then(|v| v.get("facet"))
                        .and_then(|v| v.get("field"))
                {
                    declare(field, context, budget)?;
                }
            }
        }
    }
    Ok(())
}
/// Resolve only declarations owned by the fully initialized current scope.
pub fn resolve_fields(context: &RenderContext, budget: &mut Budget) -> Result<()> {
    let sources = {
        let scopes = context.field_accessors.borrow();
        let Some(scope) = scopes.get(&context.scope) else {
            return Ok(());
        };
        budget.items(scope.dynamic.len())?;
        budget.charge(scope.dynamic.keys().map(|s| s.len() + 1).sum())?;
        scope.dynamic.keys().cloned().collect::<Vec<_>>()
    };
    for source in sources {
        update_dynamic(&source, context, budget)?;
    }
    Ok(())
}
fn register_transform(op: &Value, context: &RenderContext, budget: &mut Budget) -> Result<()> {
    budget.charge(1)?;
    let kind = text(get(op, "type"));
    // These are the authored type=field parameters in the supported upstream
    // transform definitions. Output names and comparator parameters are separate.
    let (scalar, arrays): (&[&str], &[&str]) = match kind.as_str() {
        "aggregate" | "joinaggregate" => (&["key"], &["groupby", "fields"]),
        "bin" | "countpattern" | "extent" | "timeunit" | "pie" | "geopath" | "geoshape"
        | "heatmap" | "isocontour" | "partition" | "tree" | "treemap" => (&["field"], &[]),
        "dotbin" | "kde" | "quantile" | "stack" => (&["field"], &["groupby"]),
        "flatten" | "fold" | "project" | "geopoint" | "crossfilter" => (&[], &["fields"]),
        "impute" => (&["field", "key"], &["groupby"]),
        "lookup" => (&[], &["values", "fields"]),
        "pivot" => (&["field", "value", "key"], &["groupby"]),
        "window" => (&[], &["groupby", "fields"]),
        "linkpath" => (&["sourceX", "sourceY", "targetX", "targetY"], &[]),
        "geojson" => (&["geojson"], &["fields"]),
        "kde2d" => (&["x", "y", "weight"], &["groupby"]),
        "contour" => (&["x", "y", "weight"], &[]),
        "nest" => (&[], &["keys"]),
        "pack" => (&["field", "radius"], &[]),
        "stratify" => (&["key", "parentKey"], &[]),
        "loess" | "regression" => (&["x", "y"], &["groupby"]),
        "voronoi" => (&["x", "y"], &[]),
        "wordcloud" => (&["text"], &[]),
        _ => (&[], &[]),
    };
    for key in scalar {
        if let Some(value) = op.get(key) {
            declare(value, context, budget)?;
        }
    }
    for key in arrays {
        if let Some(value) = op.get(key) {
            if let Value::Array(values) = value {
                budget.items(values.len())?;
                for value in values {
                    declare(value, context, budget)?;
                }
            } else {
                declare(value, context, budget)?;
            }
        }
    }
    if kind == "force"
        && let Some(Value::Array(forces)) = op.get("forces")
    {
        budget.items(forces.len())?;
        for force in forces {
            budget.charge(1)?;
            let key = match text(get(force, "force")).as_str() {
                "link" => "id",
                "x" => "x",
                "y" => "y",
                _ => continue,
            };
            if let Some(value) = force.get(key) {
                declare(value, context, budget)?;
            }
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        Budget,
        context::RenderContext,
        expression::RuntimeValue as R,
        value::{Value, text},
    };
    fn json(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }
    #[test]
    fn declaration_registration_respects_schema_and_scope_ownership() {
        let mut budget = Budget::new(100000, 10000);
        let context = RenderContext::default();
        let spec = json(
            r#"{"data":[{"name":"a","transform":[{"type":"extent","field":"x"},{"type":"identifier","as":"output"},{"type":"formula","expr":"datum.z","as":"z"}]}],"marks":[{"type":"group","data":[{"name":"local","transform":[{"type":"bin","field":"local","extent":[0,3]}]}]}]}"#,
        );
        register_fields(&spec, &context, &mut budget).unwrap();
        let fields = context.field_accessors.borrow();
        assert_eq!(fields["$"].literal.len(), 1);
        drop(fields);
        let root = resolve(&json("\"x\""), &context, &mut budget).unwrap();
        let mut a = context.clone();
        a.scope = "$/a".into();
        let mut b = context.clone();
        b.scope = "$/b".into();
        assert!(std::rc::Rc::ptr_eq(
            &root,
            &resolve(&json("\"x\""), &a, &mut budget).unwrap()
        ));
        let af = resolve(&json("\"local\""), &a, &mut budget).unwrap();
        let bf = resolve(&json("\"local\""), &b, &mut budget).unwrap();
        assert_ne!(af.fields, bf.fields);
        let mut nested = a.clone();
        nested.scope = "$/a/nested".into();
        assert_eq!(
            resolve(&json("\"local\""), &nested, &mut budget)
                .unwrap()
                .fields,
            af.fields
        );
    }
    #[test]
    fn literal_spelling_aliases_and_name_collisions_match_reference() {
        let fixture = json(include_str!("../test/bin-fields-sharing-reference.json"));
        let Value::Array(cases) = fixture.get("paths").unwrap() else {
            panic!()
        };
        for case in cases {
            let context = RenderContext::default();
            let mut budget = Budget::new(10000, 1000);
            let a = resolve(case.get("a").unwrap(), &context, &mut budget).unwrap();
            let b = resolve(case.get("b").unwrap(), &context, &mut budget).unwrap();
            assert_eq!(
                a.fields == b.fields,
                case.get("same") == Some(&Value::Bool(true)),
                "{}",
                text(case.get("name").unwrap())
            );
            assert_eq!(
                a.fields.clone().into_value(&mut budget, 0).unwrap(),
                *case.get("fieldsA").unwrap()
            );
            assert_eq!(
                b.fields.clone().into_value(&mut budget, 0).unwrap(),
                *case.get("fieldsB").unwrap()
            );
            assert_eq!(format!("bin_{}", a.name), text(case.get("fnameA").unwrap()));
            assert_eq!(format!("bin_{}", b.name), text(case.get("fnameB").unwrap()));
        }
    }
    #[test]
    fn dynamic_declarations_are_lazy_and_keep_lexical_owner() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let spec = json(
            r#"{"data":[{"name":"t","transform":[{"type":"extent","field":{"signal":"field"}}]}]}"#,
        );
        register_fields(&spec, &context, &mut budget).unwrap();
        assert!(
            context.field_accessors.borrow()["$"].dynamic["field"]
                .value
                .is_none()
        );
        context.signals.insert("field".into(), R::string("x"));
        resolve_fields(&context, &mut budget).unwrap();
        let original = resolve(&json(r#"{"signal":"field"}"#), &context, &mut budget).unwrap();
        let mut child = context.clone();
        child.scope = "$/child".into();
        child.signals.insert("field".into(), R::string("y"));
        register_fields(&spec, &child, &mut budget).unwrap();
        assert_eq!(
            resolve(&json(r#"{"signal":"field"}"#), &child, &mut budget)
                .unwrap()
                .fields,
            original.fields
        );
        context.signals.insert("field".into(), R::string("y"));
        resolve_fields(&context, &mut budget).unwrap();
        context.signals.insert("field".into(), R::string("x"));
        resolve_fields(&context, &mut budget).unwrap();
        assert_ne!(
            resolve(&json(r#"{"signal":"field"}"#), &context, &mut budget)
                .unwrap()
                .fields,
            original.fields
        );
    }
    #[test]
    fn named_input_fields_register_but_outputs_and_unwritten_defaults_do_not() {
        let context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let spec = json(
            r#"{"data":[{"transform":[{"type":"aggregate","groupby":["g"],"fields":["x",null],"key":"k","as":["output"]},{"type":"lookup","fields":["foreign"],"values":["label"],"as":["answer"]},{"type":"wordcloud","text":"word","font":{"field":"font"}},{"type":"linkpath"},{"type":"geoshape"},{"type":"force","forces":[{"force":"link","id":"node"},{"force":"x","x":"position"},{"force":"collide","radius":{"expr":"datum.radius"}}]}]}],"marks":[{"type":"group","from":{"facet":{"field":"points"}},"transform":[{"type":"extent","field":"markValue"}]}]}"#,
        );
        register_fields(&spec, &context, &mut budget).unwrap();
        let scopes = context.field_accessors.borrow();
        let keys = scopes["$"]
            .literal
            .values()
            .map(|v| v.path.clone())
            .collect::<std::collections::BTreeSet<_>>();
        assert_eq!(
            keys,
            [
                "g",
                "x",
                "k",
                "foreign",
                "label",
                "word",
                "node",
                "position",
                "points",
                "markValue"
            ]
            .into_iter()
            .map(String::from)
            .collect()
        );
    }
    #[test]
    fn scope_cleanup_releases_metadata_cycles_and_registration_is_bounded() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        budget.graph = Some(context.graph.clone());
        let mut child = context.clone();
        child.scope = "$/removed".into();
        let value = resolve(&json("\"x\""), &child, &mut budget).unwrap();
        let mut fields = value.fields.clone();
        fields.set_field("1", fields.clone(), &mut budget).unwrap();
        let R::Array(array) = &fields else { panic!() };
        let weak = std::rc::Rc::downgrade(array);
        drop(value);
        drop(fields);
        drop(child);
        context.prune_scopes(&mut budget).unwrap();
        context.graph.borrow_mut().collect(&mut budget).unwrap();
        assert!(weak.upgrade().is_none());
        let spec = json(
            r#"{"data":[{"transform":[{"type":"extent","field":"a"},{"type":"extent","field":"b"}]}]}"#,
        );
        assert!(register_fields(&spec, &context, &mut Budget::new(10000, 1)).is_err());
        assert!(register_fields(&spec, &context, &mut Budget::new(0, 1000)).is_err());
        let first = resolve(&json("\"x\""), &context, &mut budget).unwrap();
        let second = resolve(&json("\"x\""), &RenderContext::default(), &mut budget).unwrap();
        assert_ne!(first.fields, second.fields);
    }
    #[test]
    fn authored_numeric_force_fields_are_registered_without_rejecting_the_transform() {
        let context = RenderContext::default();
        let mut budget = Budget::new(10000, 1000);
        let spec = json(
            r#"{"marks":[{"type":"symbol","transform":[{"type":"force","forces":[{"force":"x","x":100},{"force":"y","y":0}]}]}]}"#,
        );
        register_fields(&spec, &context, &mut budget).unwrap();
        let field = resolve(&json("100"), &context, &mut budget).unwrap();
        assert_eq!(
            field.fields.clone().into_value(&mut budget, 0).unwrap(),
            Value::Array(vec![Value::Number(100.)])
        );
        assert_eq!(field.path, "");
        assert_eq!(field.name, "100");
        assert!(std::rc::Rc::ptr_eq(
            &field,
            &resolve(&json("\"100\""), &context, &mut budget).unwrap()
        ));
        assert_eq!(context.field_accessors.borrow()["$"].literal.len(), 1);
    }
}
