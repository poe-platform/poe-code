use super::*;
use std::collections::BTreeSet;

pub(crate) const COUNTER_NAME: &str = ":vega_identifier:";
#[derive(Clone, Debug)]
pub(crate) struct State {
    pub counter: R,
    pub inputs: BTreeMap<String, BTreeSet<u64>>,
}
impl Default for State {
    fn default() -> Self {
        Self {
            counter: R::Number(0.),
            inputs: BTreeMap::new(),
        }
    }
}
pub(super) fn transform(
    rows: &mut [R],
    op: &Value,
    index: usize,
    context: &mut RenderContext,
    budget: &mut Budget,
) -> Result<()> {
    let Value::String(name) = get(op, "as") else {
        return Err("Identifier requires an output field".into());
    };
    let name = String::from_utf16_lossy(name);
    let key = format!(
        "{}:identifier:{}:{index}",
        context.scope, context.active_dataset
    );
    let (mut counter, previous) = {
        let state = context.identifiers.borrow();
        let previous = state.inputs.get(&key);
        budget.charge(previous.map_or(0, BTreeSet::len))?;
        budget.items(state.inputs.len() + usize::from(previous.is_none()))?;
        (state.counter.clone(), previous.cloned().unwrap_or_default())
    };
    budget.items(rows.len())?;
    let mut inputs = BTreeSet::new();
    for row in rows {
        let id = context.graph.borrow_mut().stable_id(row, budget)?;
        inputs.insert(id);
        if !previous.contains(&id) && !row.get(&name).unwrap_or(R::Undefined).truthy() {
            counter.coercion_work(budget)?;
            counter = R::Number(counter.number() + 1.);
            row.set_field(&name, counter.clone(), budget)?;
        }
    }
    {
        let mut state = context.identifiers.borrow_mut();
        state.counter = counter.clone();
        state.inputs.insert(key, inputs);
    }
    context.signals.insert(COUNTER_NAME.into(), counter.clone());
    if let Some(state) = &context.state {
        state
            .borrow_mut()
            .signals
            .entry("$".into())
            .or_default()
            .insert(COUNTER_NAME.into(), counter);
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn json(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }
    #[test]
    fn counter_coercion_scope_cleanup_and_membership_keep_no_tuple_roots() {
        let mut context = RenderContext {
            scope: "$/removed".into(),
            ..Default::default()
        };
        context.identifiers.borrow_mut().counter = R::string("40");
        let mut budget = Budget::new(100000, 10000);
        let row = R::object([]);
        let R::Object(fields) = &row else { panic!() };
        let weak = Rc::downgrade(fields);
        let Value::Array(ops) = json(
            r#"[{"type":"identifier","as":"id"},{"type":"formula","expr":"datum","as":"self"},{"type":"filter","expr":"false"}]"#,
        ) else {
            panic!()
        };
        let result = crate::data::transform(vec![row], &ops, &mut context, &mut budget).unwrap();
        assert!(result.is_empty());
        context.graph.borrow_mut().collect(&mut budget).unwrap();
        assert!(weak.upgrade().is_none());
        assert_eq!(context.identifiers.borrow().counter, R::Number(41.));
        context.scope = "$".into();
        context.prune_scopes(&mut budget).unwrap();
        assert!(context.identifiers.borrow().inputs.is_empty());
        assert_eq!(context.identifiers.borrow().counter, R::Number(41.));
    }
    #[test]
    fn operators_share_the_counter_but_track_membership_separately() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100000, 10000);
        let Value::Array(ops) =
            json(r#"[{"type":"identifier","as":"a"},{"type":"identifier","as":"b"}]"#)
        else {
            panic!()
        };
        let row = R::object([]);
        let out =
            crate::data::transform(vec![row.clone()], &ops, &mut context, &mut budget).unwrap();
        assert_eq!(out[0].field("a"), R::Number(1.));
        assert_eq!(out[0].field("b"), R::Number(2.));
        crate::data::transform(vec![row], &ops, &mut context, &mut budget).unwrap();
        assert_eq!(context.identifiers.borrow().counter, R::Number(2.));
        assert!(
            crate::data::transform(
                vec![R::object([])],
                &[json(r#"{"type":"identifier"}"#)],
                &mut context,
                &mut budget
            )
            .is_err()
        );
    }
}
