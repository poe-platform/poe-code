use crate::{
    Budget, expression,
    expression::RuntimeValue as R,
    scale::Scale,
    value::{Value, number, text, truthy},
};
use std::collections::{BTreeMap, BTreeSet};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};
#[path = "context_selection.rs"]
mod selection;

#[derive(Clone, Debug)]
pub enum Resource {
    Text(String),
    Failed(String),
}

#[derive(Clone, Debug)]
pub struct RenderContext {
    pub projections: BTreeMap<String, crate::data::geo::Projection>,
    pub hierarchies: BTreeMap<String, crate::data::hierarchy::Hierarchy>,
    pub active_dataset: String,
    pub(crate) extents: Rc<RefCell<crate::diagnostics::Extents>>,
    pub(crate) identifiers: Rc<RefCell<crate::data::identifier::State>>,
    pub(crate) field_accessors: Rc<RefCell<BTreeMap<String, crate::data::fields::Scope>>>,
    pub(crate) bin_states: Rc<RefCell<BTreeMap<String, crate::data::bin::State>>>,
    pub(crate) formula_states: Rc<RefCell<BTreeMap<String, crate::data::formula::State>>>,
    pub(crate) aggregate_states: Rc<RefCell<BTreeMap<String, crate::data::aggregate::State>>>,
    pub(crate) force_states: Rc<RefCell<BTreeMap<String, crate::data::force::ForceState>>>,
    pub(crate) viewport: Option<crate::render::Viewport>,
    pub(crate) svg_prefix: String,
    pub width: f64,
    pub height: f64,
    pub style: String,
    pub signals: BTreeMap<String, R>,
    pub datasets: BTreeMap<String, Vec<R>>,
    pub(crate) declared_marks: BTreeSet<String>,
    pub(crate) mutations: Rc<RefCell<Vec<crate::mutations::Pending>>>,
    pub(crate) triggers: Rc<RefCell<BTreeMap<String, crate::mutations::Trigger>>>,
    pub(crate) signal_nodes: Rc<RefCell<BTreeMap<String, crate::prepare::SignalNode>>>,
    pub(crate) scale_nodes: Rc<RefCell<BTreeMap<String, crate::prepare::ScaleNode>>>,
    pub(crate) dataflow: Rc<RefCell<BTreeMap<String, crate::prepare::DataNode>>>,
    pub(crate) revisions: BTreeMap<String, u64>,
    pub(crate) sources: Rc<RefCell<BTreeMap<String, Vec<R>>>>,
    pub scene: Rc<RefCell<BTreeMap<String, R>>>,
    pub(crate) mark_membership: Rc<RefCell<BTreeMap<String, crate::render::MarkMembership>>>,
    pub scales: BTreeMap<String, Scale>,
    pub locale: Value,
    pub random: Rc<Cell<f64>>,
    pub(crate) expressions: Rc<RefCell<BTreeMap<String, Rc<expression::Expression>>>>,
    pub(crate) selection_units: RefCell<BTreeSet<String>>,
    pub(crate) guide_config: Rc<Value>,
    pub(crate) environment: Rc<Value>,
    pub emit_interaction_metadata: bool,
    pub resources: Rc<RefCell<BTreeMap<String, Resource>>>,
    pub scope: String,
    pub state: Option<Rc<RefCell<crate::events::State>>>,
    pub event: R,
    pub(crate) graph: Rc<RefCell<expression::transport::GraphTracker>>,
}

pub(crate) fn retain_scoped<T>(
    values: &mut BTreeMap<String, T>,
    scopes: &BTreeSet<String>,
    budget: &mut Budget,
) -> Result<(), String> {
    for key in values.keys() {
        budget.charge(key.len() + 1)?;
    }
    values.retain(|key, _| {
        key.match_indices(':')
            .any(|(offset, _)| scopes.contains(&key[..offset]))
    });
    Ok(())
}

impl Default for RenderContext {
    fn default() -> Self {
        Self {
            projections: BTreeMap::new(),
            hierarchies: BTreeMap::new(),
            active_dataset: String::new(),
            extents: Rc::new(RefCell::new(crate::diagnostics::Extents::default())),
            force_states: Rc::new(RefCell::new(BTreeMap::new())),
            aggregate_states: Rc::new(RefCell::new(BTreeMap::new())),
            identifiers: Rc::new(RefCell::new(crate::data::identifier::State::default())),
            field_accessors: Rc::new(RefCell::new(BTreeMap::new())),
            bin_states: Rc::new(RefCell::new(BTreeMap::new())),
            formula_states: Rc::new(RefCell::new(BTreeMap::new())),
            viewport: None,
            svg_prefix: String::new(),
            width: 500.,
            height: 300.,
            style: "native".into(),
            signals: BTreeMap::new(),
            datasets: BTreeMap::new(),
            declared_marks: BTreeSet::new(),
            mutations: Rc::new(RefCell::new(Vec::new())),
            triggers: Rc::new(RefCell::new(BTreeMap::new())),
            signal_nodes: Rc::new(RefCell::new(BTreeMap::new())),
            scale_nodes: Rc::new(RefCell::new(BTreeMap::new())),
            dataflow: Rc::new(RefCell::new(BTreeMap::new())),
            revisions: BTreeMap::new(),
            sources: Rc::new(RefCell::new(BTreeMap::new())),
            scene: Rc::new(RefCell::new(BTreeMap::new())),
            mark_membership: Rc::new(RefCell::new(BTreeMap::new())),
            scales: BTreeMap::new(),
            locale: Value::Null,
            random: Rc::new(Cell::new(1.)),
            expressions: Rc::new(RefCell::new(BTreeMap::new())),
            selection_units: RefCell::new(BTreeSet::new()),
            guide_config: Rc::new(Value::Null),
            environment: Rc::new(Value::Null),
            emit_interaction_metadata: false,
            resources: Rc::new(RefCell::new(BTreeMap::new())),
            scope: "$".into(),
            state: None,
            event: R::Null,
            graph: Rc::new(RefCell::new(expression::transport::GraphTracker::default())),
        }
    }
}
impl RenderContext {
    pub(crate) fn set_environment(
        &mut self,
        value: &Value,
        budget: &mut Budget,
    ) -> Result<(), String> {
        crate::value::work(value, budget, 0)?;
        if self.environment.as_ref() != value {
            self.environment = Rc::new(value.clone());
        }
        Ok(())
    }
    pub(crate) fn signal_versions<'a>(
        &self,
        names: impl Iterator<Item = &'a String>,
    ) -> BTreeMap<String, u64> {
        let Some(state) = &self.state else {
            return BTreeMap::new();
        };
        let state = state.borrow();
        names
            .map(|name| {
                let mut scope = self.scope.as_str();
                let version = loop {
                    if state
                        .signals
                        .get(scope)
                        .is_some_and(|signals| signals.contains_key(name))
                    {
                        break state
                            .signal_versions
                            .get(scope)
                            .and_then(|versions| versions.get(name))
                            .copied()
                            .unwrap_or(0);
                    }
                    let Some((parent, _)) = scope.rsplit_once('/') else {
                        break 0;
                    };
                    scope = parent;
                };
                (name.clone(), version)
            })
            .collect()
    }

    pub(crate) fn prune_scopes(&mut self, budget: &mut Budget) -> Result<(), String> {
        let mut scopes = BTreeSet::from([self.scope.clone()]);
        for (id, item) in self.scene.borrow().iter() {
            budget.charge(1)?;
            if item.field("mark.marktype").text() == "group" {
                scopes.insert(id.clone());
            }
        }
        retain_scoped(&mut self.sources.borrow_mut(), &scopes, budget)?;
        self.extents.borrow_mut().retain_scopes(&scopes, budget)?;
        retain_scoped(&mut self.dataflow.borrow_mut(), &scopes, budget)?;
        retain_scoped(&mut self.signal_nodes.borrow_mut(), &scopes, budget)?;
        retain_scoped(&mut self.scale_nodes.borrow_mut(), &scopes, budget)?;
        retain_scoped(&mut self.triggers.borrow_mut(), &scopes, budget)?;
        retain_scoped(&mut self.force_states.borrow_mut(), &scopes, budget)?;
        retain_scoped(&mut self.aggregate_states.borrow_mut(), &scopes, budget)?;
        budget.charge(self.field_accessors.borrow().len())?;
        self.field_accessors
            .borrow_mut()
            .retain(|scope, _| scopes.contains(scope));
        retain_scoped(&mut self.bin_states.borrow_mut(), &scopes, budget)?;
        retain_scoped(&mut self.formula_states.borrow_mut(), &scopes, budget)?;
        retain_scoped(&mut self.identifiers.borrow_mut().inputs, &scopes, budget)?;
        budget.charge(self.mutations.borrow().len())?;
        self.mutations
            .borrow_mut()
            .retain(|pending| scopes.contains(&pending.scope));
        if let Some(state) = &self.state {
            state.borrow_mut().retain_scopes(&scopes, budget)?;
        }
        Ok(())
    }
    pub fn data(&self, name: &str) -> Option<&[R]> {
        self.datasets.get(name).map(Vec::as_slice)
    }
    pub fn scale(&self, name: &str, value: &R, budget: &mut Budget) -> Result<R, String> {
        self.scales
            .get(name)
            .ok_or_else(|| format!("Unknown Vega scale: {name}"))?
            .map(value, budget)
    }
    pub(crate) fn cached_expression(
        &self,
        source: &str,
        budget: &mut Budget,
    ) -> Result<Rc<expression::Expression>, String> {
        let cached = self.expressions.borrow().get(source).cloned();
        let expression = if let Some(expression) = cached {
            expression
        } else {
            budget.items(self.expressions.borrow().len() + 1)?;
            let expression = Rc::new(expression::Expression::parse(source, budget)?);
            self.expressions
                .borrow_mut()
                .insert(source.into(), expression.clone());
            expression
        };
        Ok(expression)
    }
    pub(crate) fn compiled(
        &self,
        source: &str,
        budget: &mut Budget,
    ) -> Result<Rc<expression::Expression>, String> {
        let expression = self.cached_expression(source, budget)?;
        for name in &expression.selection_unit_dependencies {
            budget.charge(name.len() + 1)?;
            budget.items(self.selection_units.borrow().len() + 1)?;
            self.selection_units.borrow_mut().insert(name.clone());
        }
        Ok(expression)
    }
    pub fn evaluate(&self, source: &str, datum: &R, budget: &mut Budget) -> Result<R, String> {
        let expression = self.compiled(source, budget)?;
        let mut variables = BTreeMap::new();
        for name in expression.dependencies() {
            let value = match name.as_str() {
                "datum" => datum.clone(),
                "width" => R::Number(self.width),
                "height" => R::Number(self.height),
                "event" => self.event.clone(),
                _ => {
                    let Some(value) = self.signals.get(name) else {
                        continue;
                    };
                    value.clone()
                }
            };
            variables.insert(name.clone(), value);
        }
        expression.evaluate_runtime(&variables, budget, &|name, args, budget| {
            self.call_runtime(name, args, budget)
        })
    }
    pub fn call_runtime(
        &self,
        name: &str,
        args: &[R],
        budget: &mut Budget,
    ) -> Result<Option<R>, String> {
        budget.charge(1)?;
        if let Some(value) = crate::data::hierarchy::expression_call(name, args, self, budget)? {
            return Ok(Some(value));
        }
        if let Some(value) = crate::data::geo::expression_call(name, args, self, budget)? {
            return Ok(Some(value));
        }
        let item = self.event.get("item").unwrap_or(R::Undefined);
        let first = args.first().unwrap_or(&R::Undefined);
        let second = args.get(1).unwrap_or(&R::Undefined);
        match name {
            "domain" => {
                first.coercion_work(budget)?;
                if let Some(scale) = self.scales.get(&first.text())
                    && matches!(scale.kind.as_str(), "time" | "utc")
                {
                    budget.items(scale.domain.len())?;
                    budget.charge(scale.domain.len())?;
                    let mut domain = Vec::with_capacity(scale.domain.len());
                    for value in &scale.domain {
                        crate::value::work(value, budget, 0)?;
                        domain.push(expression::date::call(
                            "datetime",
                            &[R::Number(number(value))],
                            &self.locale,
                            budget,
                        )?);
                    }
                    return Ok(Some(R::array(domain)));
                }
            }
            "invert" => {
                first.coercion_work(budget)?;
                let name = first.text();
                if !self.projections.contains_key(&name)
                    && let Some(scale) = self.scales.get(&name)
                {
                    let invert = |value: &R, budget: &mut Budget| {
                        value.coercion_work(budget)?;
                        let value = R::Number(scale.invert(value.number(), budget)?);
                        if matches!(scale.kind.as_str(), "time" | "utc") {
                            let value = expression::functions::call("round", &[value], budget)?;
                            expression::date::call("datetime", &[value], &self.locale, budget)
                        } else {
                            Ok(value)
                        }
                    };
                    if matches!(second, R::Array(_)) {
                        if matches!(
                            scale.kind.as_str(),
                            "linear" | "log" | "pow" | "sqrt" | "symlog" | "time" | "utc"
                        ) {
                            let mut lo = second.get("0").unwrap_or(R::Undefined);
                            let mut hi = second.get("1").unwrap_or(R::Undefined);
                            if expression::binary("<", hi.clone(), lo.clone(), budget)?.truthy() {
                                std::mem::swap(&mut lo, &mut hi);
                            }
                            budget.items(2)?;
                            let lo = invert(&lo, budget)?;
                            let hi = invert(&hi, budget)?;
                            return Ok(Some(R::array(vec![lo, hi])));
                        }
                    } else {
                        return invert(second, budget).map(Some);
                    }
                }
            }
            "scale" => {
                let name = first.text();
                if let Some(projection) = self.projections.get(&name) {
                    let Value::Array(point) = second.clone().into_value(budget, 0)? else {
                        return Err("Projection coordinates must be a pair".into());
                    };
                    if point.len() != 2 {
                        return Err("Projection coordinates must be a pair".into());
                    }
                    return Ok(Some(
                        projection
                            .project(number(&point[0]), number(&point[1]))
                            .map(|p| R::array(p.map(R::Number).to_vec()))
                            .unwrap_or(R::Null),
                    ));
                }
                return self.scale(&name, second, budget).map(Some);
            }
            "vlSelectionTest" | "vlSelectionIdTest" => {
                let dataset = first.text();
                let rows = self.data(&dataset).unwrap_or(&[]);
                return selection::test(
                    rows,
                    second,
                    args.get(2) == Some(&R::string("intersect")),
                    self.selection_units.borrow().contains(&dataset),
                    name == "vlSelectionIdTest",
                    budget,
                )
                .map(Some);
            }
            "vlSelectionTuples" => return selection::tuples(first, second, budget).map(Some),
            "vlSelectionResolve" => {
                let rows = self.data(&first.text()).unwrap_or(&[]);
                let op = if second.truthy() {
                    second.text()
                } else {
                    "union".into()
                };
                return selection::resolve(
                    rows,
                    &op,
                    args.get(2).is_some_and(R::truthy),
                    args.get(3).is_some_and(R::truthy),
                    budget,
                )
                .map(Some);
            }
            "now" => return Ok(Some(self.event.get("now").unwrap_or(R::Number(0.)))),
            "windowSize" | "containerSize" => {
                budget.items(2)?;
                budget.charge(2)?;
                let size = self.environment.get(if name == "windowSize" {
                    "window"
                } else {
                    "container"
                });
                let mut values = Vec::with_capacity(2);
                for key in ["width", "height"] {
                    values.push(match size.and_then(|s| s.get(key)) {
                        Some(value) => R::from_value(value, budget, 0)?,
                        None => R::Undefined,
                    });
                }
                return Ok(Some(R::array(values)));
            }
            "screen" => {
                let Some(screen) = self.environment.get("screen").filter(|s| truthy(s)) else {
                    return Ok(Some(R::object([])));
                };
                budget.items(9)?;
                budget.charge(9)?;
                let mut fields = Vec::with_capacity(9);
                for key in [
                    "width",
                    "height",
                    "availWidth",
                    "availHeight",
                    "availLeft",
                    "availTop",
                    "colorDepth",
                    "pixelDepth",
                    "orientation",
                ] {
                    budget.charge(key.len())?;
                    fields.push((
                        key.into(),
                        match screen.get(key) {
                            Some(value) => R::from_value(value, budget, 0)?,
                            None => R::Undefined,
                        },
                    ));
                }
                return Ok(Some(R::object(fields)));
            }
            "item" => return Ok(Some(item)),
            "event" => return Ok(Some(self.event.clone())),
            "group" => {
                return Ok(Some(
                    item.get("group")
                        .or_else(|| self.signals.get("group").cloned())
                        .unwrap_or_else(|| {
                            R::object([
                                ("width".into(), R::Number(self.width)),
                                ("height".into(), R::Number(self.height)),
                            ])
                        }),
                ));
            }
            "x" | "y" | "xy" => {
                let scope = first
                    .get("scope")
                    .map(|v| v.text())
                    .unwrap_or_else(|| self.scope.clone());
                let positions = self.event.get("positions").and_then(|p| p.get(&scope));
                let (x, y) = if let Some(R::Array(p)) = positions {
                    (
                        p.borrow().values.first().cloned().unwrap_or(R::Number(0.)),
                        p.borrow().values.get(1).cloned().unwrap_or(R::Number(0.)),
                    )
                } else {
                    (
                        self.event.get("x").unwrap_or(R::Number(0.)),
                        self.event.get("y").unwrap_or(R::Number(0.)),
                    )
                };
                return Ok(Some(match name {
                    "x" => x,
                    "y" => y,
                    _ => R::array(vec![x, y]),
                }));
            }
            "data" => {
                let name = first.text();
                let Some(rows) = self.data(&name) else {
                    return Ok(Some(if self.declared_marks.contains(&name) {
                        R::Null
                    } else {
                        R::array(vec![])
                    }));
                };
                budget.charge(rows.len())?;
                return Ok(Some(R::array(rows.to_vec())));
            }
            "indata" => {
                let rows = self
                    .data(&first.text())
                    .ok_or_else(|| format!("Unknown Vega dataset: {}", first.text()))?;
                let value = args.get(2).unwrap_or(&R::Undefined);
                let mut count = 0;
                for row in rows {
                    budget.charge(1)?;
                    if row.field(&second.text()) == *value {
                        count += 1;
                    }
                }
                return Ok(Some(R::Number(count as f64)));
            }
            "setdata" | "modify" => {
                let rows = self
                    .data(&first.text())
                    .ok_or_else(|| format!("Unknown Vega dataset: {}", first.text()))?;
                let mark = rows.first().is_some_and(|row| {
                    self.scene.borrow().get(&row.field("id").text()) == Some(row)
                });
                let args = if name == "setdata" {
                    vec![second.clone(), R::Bool(true), R::Null, R::Null, R::Null]
                } else {
                    (0..5)
                        .map(|i| args.get(i + 1).cloned().unwrap_or(R::Null))
                        .collect()
                };
                budget.items(self.mutations.borrow().len() + 1)?;
                self.mutations.borrow_mut().push(crate::mutations::Pending {
                    scope: self.scope.clone(),
                    name: first.text(),
                    args,
                    mark,
                });
                return Ok(Some(R::Number(1.)));
            }
            "random" => {
                let next = (1103515245. * self.random.get() + 12345.) % 2147483647.;
                self.random.set(next);
                return Ok(Some(R::Number(next / 2147483647.)));
            }
            _ => (),
        }
        // These numerical/formatting interfaces consume scalar JSON values; tuple and
        // typed expression values stay in the runtime above and in builtin evaluation.
        if !matches!(
            name,
            "invert"
                | "bandwidth"
                | "domain"
                | "range"
                | "gradient"
                | "bandspace"
                | "format"
                | "timeFormat"
                | "utcFormat"
                | "timeParse"
                | "utcParse"
        ) {
            return Ok(None);
        }
        let args = args
            .iter()
            .cloned()
            .map(|v| v.into_value(budget, 0))
            .collect::<Result<Vec<_>, _>>()?;
        self.call(name, &args, budget)?
            .map(|v| match (name, v) {
                ("timeParse" | "utcParse", Value::Number(n)) => {
                    Ok(R::Date(Rc::new(std::cell::Cell::new(n))))
                }
                (_, v) => R::from_value(&v, budget, 0),
            })
            .transpose()
    }
    pub fn call(
        &self,
        name: &str,
        args: &[Value],
        budget: &mut Budget,
    ) -> Result<Option<Value>, String> {
        budget.charge(1)?;
        if self.locale != Value::Null
            && let Some(value) = expression::locale_call(name, args, &self.locale, budget)?
        {
            return Ok(Some(value));
        }
        let first = args.first().unwrap_or(&Value::Null);
        let second = args.get(1).unwrap_or(&Value::Null);
        if [
            "invert",
            "bandwidth",
            "domain",
            "range",
            "gradient",
            "bandspace",
        ]
        .contains(&name)
        {
            if name == "bandspace" {
                return Ok(Some(Value::Number(
                    number(first) - number(second) + 2. * args.get(2).map(number).unwrap_or(0.),
                )));
            }
            if let Some(projection) = self.projections.get(&text(first))
                && name == "invert"
            {
                let Value::Array(point) = second else {
                    return Err("Projection coordinates must be a pair".into());
                };
                if point.len() != 2 {
                    return Err("Projection coordinates must be a pair".into());
                }
                let value = projection.invert(number(&point[0]), number(&point[1]), budget)?;
                return Ok(Some(
                    value
                        .map(|p| Value::Array(p.map(Value::Number).to_vec()))
                        .unwrap_or(Value::Null),
                ));
            }
            let scale = self
                .scales
                .get(&text(first))
                .ok_or_else(|| format!("Unknown Vega scale: {}", text(first)))?;
            return Ok(Some(match name {
                "invert" => match second {
                    Value::Array(values) => Value::Array(
                        values
                            .iter()
                            .map(|v| scale.invert(number(v), budget).map(Value::Number))
                            .collect::<Result<_, _>>()?,
                    ),
                    _ => Value::Number(scale.invert(number(second), budget)?),
                },
                "bandwidth" => Value::Number(scale.bandwidth()),
                "domain" => Value::Array(scale.domain.clone()),
                "gradient" => scale.gradient(
                    second,
                    args.get(2).unwrap_or(&Value::Null),
                    args.get(3).map(number).unwrap_or(0.),
                    budget,
                )?,
                _ => scale.range(budget)?,
            }));
        }
        Ok(None)
    }
    pub fn encode(&self, encoding: &Value, datum: &R, budget: &mut Budget) -> Result<R, String> {
        budget.charge(1)?;
        if let Value::Array(rules) = encoding {
            for rule in rules {
                if let Some(test) = rule.get("test")
                    && !self.evaluate(&text(test), datum, budget)?.truthy()
                {
                    continue;
                }
                return self.encode(rule, datum, budget);
            }
            return Ok(R::Undefined);
        }
        if !matches!(encoding, Value::Object(_)) {
            return R::from_value(encoding, budget, 0);
        }
        if let Some(name) = encoding.get("gradient") {
            let name = if matches!(name, Value::Object(_)) {
                if name.get("signal").is_some() {
                    self.encode(name, datum, budget)?
                } else {
                    self.field_reference(name, datum, budget)?
                }
            } else {
                R::from_value(name, budget, 0)?
            };
            let value = self
                .call(
                    "gradient",
                    &[
                        Value::String(name.text().encode_utf16().collect()),
                        encoding.get("start").cloned().unwrap_or(Value::Null),
                        encoding.get("stop").cloned().unwrap_or(Value::Null),
                        encoding.get("count").cloned().unwrap_or(Value::Null),
                    ],
                    budget,
                )?
                .unwrap();
            return R::from_value(&value, budget, 0);
        }
        let mut value = if let Some(signal) = encoding.get("signal") {
            self.evaluate(&text(signal), datum, budget)?
        } else if let Some(value) = encoding.get("value") {
            R::from_value(value, budget, 0)?
        } else if let Some(name) = encoding.get("field") {
            self.field_reference(name, datum, budget)?
        } else if let Some(group) = encoding.get("group") {
            self.encode(group, datum, budget)?
        } else {
            R::Undefined
        };
        if let Some(name) = encoding.get("scale") {
            let name = if name.get("signal").is_some() {
                self.encode(name, datum, budget)?
            } else if matches!(name, Value::Object(_)) {
                self.field_reference(name, datum, budget)?
            } else {
                R::from_value(name, budget, 0)?
            };
            let scale = self
                .scales
                .get(&name.text())
                .ok_or_else(|| format!("Unknown Vega scale: {}", name.text()))?;
            value = if let Some(band) = encoding.get("band") {
                let band = if band == &Value::Bool(true) {
                    1.
                } else {
                    number(band)
                };
                if encoding.get("field").is_some() || encoding.get("value").is_some() {
                    R::Number(scale.map(&value, budget)?.number() + scale.bandwidth() * band)
                } else {
                    R::Number(scale.bandwidth() * band)
                }
            } else {
                scale.map(&value, budget)?
            };
        }
        if let Some(exponent) = encoding.get("exponent") {
            value = R::Number(
                value
                    .number()
                    .powf(self.encode(exponent, datum, budget)?.number()),
            );
        }
        if let Some(mult) = encoding.get("mult") {
            value = R::Number(value.number() * self.encode(mult, datum, budget)?.number());
        }
        if let Some(offset) = encoding.get("offset") {
            value = R::Number(value.number() + self.encode(offset, datum, budget)?.number());
        }
        if encoding.get("round").is_some_and(truthy) {
            value = R::Number(value.number().round());
        }
        Ok(value)
    }
    pub fn field_reference(
        &self,
        reference: &Value,
        datum: &R,
        budget: &mut Budget,
    ) -> Result<R, String> {
        budget.charge(1)?;
        if matches!(reference, Value::String(_)) {
            return Ok(datum.field(&text(reference)));
        }
        if let Some(signal) = reference.get("signal") {
            return Ok(datum.field(&self.evaluate(&text(signal), datum, budget)?.text()));
        }
        let parent = self.signals.get("parent").unwrap_or(&R::Undefined);
        let (source, key) = if let Some(key) = reference.get("parent") {
            (parent, key)
        } else if let Some(key) = reference.get("datum") {
            (datum, key)
        } else if let Some(key) = reference.get("group") {
            return Ok(match text(key).as_str() {
                "width" => R::Number(self.width),
                "height" => R::Number(self.height),
                "datum" => parent.clone(),
                other => self
                    .signals
                    .get("group")
                    .map(|g| g.field(other))
                    .unwrap_or(R::Undefined),
            });
        } else {
            return Err("Invalid Vega field reference".into());
        };
        let key = if matches!(key, Value::Object(_)) {
            self.field_reference(key, datum, budget)?.text()
        } else {
            text(key)
        };
        Ok(source.field(&key))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }
    #[test]
    fn interpolating_range_getters_match_recorded_normalized_samples() {
        let fixture = parse(include_str!("../test/interpolating-range-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let Value::Array(inputs) = fixture.get("inputs").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let spec = crate::value::object([(
                "scales".into(),
                Value::Array(vec![case.get("scale").unwrap().clone()]),
            )]);
            let mut budget = Budget::new(1_000_000, 10_000);
            let context =
                crate::prepare::prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let previous = context.scales["s"].clone();
            let actual = context
                .call("range", &[crate::value::string("s")], &mut budget)
                .unwrap()
                .unwrap();
            if actual != *case.get("range").unwrap() {
                failures.push(format!(
                    "{} range {actual:?} != {:?}",
                    text(case.get("id").unwrap()),
                    case.get("range").unwrap()
                ));
            }
            let runtime = context
                .call_runtime("range", &[R::string("s")], &mut budget)
                .unwrap()
                .unwrap();
            assert_eq!(runtime.clone().into_value(&mut budget, 0).unwrap(), actual);
            let Value::Array(mapped) = case.get("mapped").unwrap() else {
                panic!()
            };
            for (index, (input, expected)) in inputs.iter().zip(mapped).enumerate() {
                let expected = if let Some(exclusion) = case.get("mapExclusion")
                    && number(exclusion.get("index").unwrap()) as usize == index
                {
                    exclusion.get("current").unwrap()
                } else {
                    expected
                };
                let mapped = context.scales["s"]
                    .map(&R::Number(number(input)), &mut budget)
                    .unwrap();
                if expected.get("$undefined").is_some() {
                    assert!(matches!(mapped, R::Undefined));
                } else {
                    assert_eq!(
                        mapped.into_value(&mut budget, 0).unwrap(),
                        *expected,
                        "{} map({input:?})",
                        text(case.get("id").unwrap())
                    );
                }
            }
            let items = runtime.as_array().unwrap().len();
            let mut measured = Budget::new(1_000_000, items);
            let first = context
                .call_runtime("range", &[R::string("s")], &mut measured)
                .unwrap()
                .unwrap();
            let used = 1_000_000 - measured.remaining;
            assert!(
                context
                    .call_runtime(
                        "range",
                        &[R::string("s")],
                        &mut Budget::new(used - 1, items)
                    )
                    .unwrap_err()
                    .contains("operation limit")
            );
            assert!(
                context
                    .call_runtime(
                        "range",
                        &[R::string("s")],
                        &mut Budget::new(used, items - 1)
                    )
                    .unwrap_err()
                    .contains("item limit")
            );
            let recovered = context
                .call_runtime("range", &[R::string("s")], &mut Budget::new(used, items))
                .unwrap()
                .unwrap();
            assert_ne!(
                first, recovered,
                "fresh getter arrays after budget failures"
            );
            assert_eq!(recovered.into_value(&mut budget, 0).unwrap(), actual);
            assert_eq!(context.scales["s"], previous);
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn interpolating_range_retains_only_unchanged_cached_arrays() {
        let fixture = parse(include_str!("../test/interpolating-range-reference.json"));
        let Value::Array(frames) = fixture.get("retained").unwrap() else {
            panic!()
        };
        let mut context = RenderContext::default();
        let mut previous = R::Undefined;
        let mut budget = Budget::new(10_000_000, 10_000);
        for frame in frames {
            let spec = frame.get("spec").unwrap();
            let index = number(frame.get("index").unwrap());
            if index == 0. {
                context =
                    crate::prepare::prepare(spec, &Value::Null, &BTreeMap::new(), &mut budget)
                        .unwrap();
            } else {
                let step = frame.get("step").unwrap();
                if let Some(value) = step.get("value") {
                    context
                        .state
                        .as_ref()
                        .unwrap()
                        .borrow_mut()
                        .signals
                        .get_mut(&context.scope)
                        .unwrap()
                        .insert(
                            "input".into(),
                            R::from_value(value, &mut budget, 0).unwrap(),
                        );
                }
                if step.get("force") == Some(&Value::Bool(true)) {
                    context
                        .state
                        .as_ref()
                        .unwrap()
                        .borrow_mut()
                        .force_signal(&context.scope, "input");
                }
                crate::prepare::refresh(&mut context, spec, &mut budget).unwrap();
            }
            let current = context.signals["r"].clone();
            assert_eq!(
                current.clone().into_value(&mut budget, 0).unwrap(),
                *frame.get("reference").unwrap(),
                "{}",
                text(frame.get("id").unwrap())
            );
            if index != 0. {
                assert_eq!(
                    Value::Bool(previous == current),
                    *frame.get("referenceSame").unwrap()
                );
            }
            previous = current;
        }
    }

    #[test]
    fn interpolating_range_boundaries_keep_map_and_raw_cardinality_exclusions() {
        let fixture = parse(include_str!("../test/interpolating-range-reference.json"));
        let Value::Array(cases) = fixture.get("boundaries").unwrap() else {
            panic!()
        };
        let Value::Array(inputs) = fixture.get("inputs").unwrap() else {
            panic!()
        };
        for case in cases {
            let mut budget = Budget::new(1_000_000, 10_000);
            let id = text(case.get("id").unwrap());
            let prepared = crate::prepare::prepare(
                case.get("spec").unwrap(),
                &Value::Null,
                &BTreeMap::new(),
                &mut budget,
            );
            if id == "boundary/emptyColors" {
                assert!(prepared.unwrap_err().contains("Scale range is empty"));
                continue;
            }
            let context = prepared.unwrap();
            let scale = &context.scales["s"];
            let stored = scale.range.clone();
            let actual = scale.range(&mut budget).unwrap();
            let reference = case.get("reference").unwrap().get("range").unwrap();
            if id == "boundary/singleColor" || id == "boundary/singleColorThree" {
                // Upstream throws for this construction; the getter fix does not change it.
                assert_eq!(actual, Value::Array(stored.clone()));
                assert!(case.get("referenceGetterError").is_some());
            } else if id == "boundary/rawTwoToThree" || id == "boundary/rawThreeToTwo" {
                // Current classification uses prepared raw cardinality, unlike upstream.
                let expected = if id == "boundary/rawTwoToThree" {
                    parse(r#"["rgb(207, 225, 242)","rgb(91, 163, 207)","rgb(10, 74, 144)"]"#)
                } else {
                    parse(r#"["rgb(207, 225, 242)","rgb(10, 74, 144)"]"#)
                };
                assert_eq!(actual, expected);
                assert_ne!(actual, *reference);
            } else {
                assert_eq!(actual, *reference, "{id} getter");
            }
            let Value::Array(mapped) = case.get("current").unwrap().get("mapped").unwrap() else {
                panic!()
            };
            for (input, expected) in inputs.iter().zip(mapped) {
                assert_eq!(
                    scale
                        .map(&R::Number(number(input)), &mut budget)
                        .unwrap()
                        .into_value(&mut budget, 0)
                        .unwrap(),
                    *expected,
                    "{id} unchanged map"
                );
            }
            assert_eq!(scale.range, stored);
        }
    }

    #[test]
    fn temporal_context_matches_recorded_dates_and_inverse_pairs() {
        fn matches(value: &R, expected: &Value) -> bool {
            if let Value::Array(expected) = expected {
                return value.as_array().is_some_and(|values| {
                    values.len() == expected.len()
                        && values.iter().zip(expected).all(|(v, e)| matches(v, e))
                });
            }
            let field = if matches!(value, R::Date(_)) {
                "date"
            } else {
                "number"
            };
            if !matches!(value, R::Date(_) | R::Number(_)) {
                return false;
            }
            let Some(expected) = expected.get(field) else {
                return false;
            };
            let expected = number(expected);
            let actual = value.number();
            actual.to_bits() == expected.to_bits() || actual.is_nan() && expected.is_nan()
        }
        let fixture = parse(include_str!("../test/temporal-context-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let Value::Array(inputs) = fixture.get("inputs").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let mut context = RenderContext::default();
            context
                .scales
                .insert("s".into(), Scale::new(case.get("scale").unwrap()).unwrap());
            let mut budget = Budget::new(1_000_000, 10_000);
            let domain = context
                .evaluate("domain('s')", &R::Undefined, &mut budget)
                .unwrap();
            if !matches(&domain, case.get("domain").unwrap()) {
                failures.push(format!(
                    "{} domain: {domain:?}",
                    text(case.get("id").unwrap())
                ));
            }
            let fresh = context
                .evaluate(
                    "domain('s')[0]===domain('s')[0]",
                    &R::Undefined,
                    &mut budget,
                )
                .unwrap();
            if fresh.truthy() != truthy(case.get("fresh").unwrap()) {
                failures.push(format!("{} domain identity", text(case.get("id").unwrap())));
            }
            let Value::Array(expected) = case.get("expected").unwrap() else {
                panic!()
            };
            for (input, expected) in inputs.iter().zip(expected) {
                let source = format!("invert('s',{})", text(input));
                let actual = context
                    .evaluate(&source, &R::Undefined, &mut budget)
                    .unwrap();
                if !matches(&actual, expected) {
                    failures.push(format!(
                        "{} {source}: {actual:?} != {expected:?}",
                        text(case.get("id").unwrap())
                    ));
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn temporal_context_preserves_graphs_fresh_dates_and_resource_boundaries() {
        for kind in ["time", "utc"] {
            let mut context = RenderContext::default();
            context.scales.insert(
                "s".into(),
                Scale::new(&parse(&format!(
                    r#"{{"type":"{kind}","domain":[-2,2],"range":[0,1]}}"#
                )))
                .unwrap(),
            );
            let mut setup = Budget::new(10_000, 1000);
            let mut cycle = R::object([]);
            cycle.set_field("self", cycle.clone(), &mut setup).unwrap();
            let mut hole = R::array(vec![]);
            hole.set_field("1", R::Number(0.5), &mut setup).unwrap();
            for input in [
                hole.clone(),
                R::array(vec![R::Number(0.75), R::Number(0.25), cycle.clone()]),
                R::array(vec![cycle.clone(), R::Number(0.5)]),
            ] {
                let before = [input.get("0"), input.get("1"), input.get("2")];
                let value = context
                    .call_runtime("invert", &[R::string("s"), input.clone()], &mut setup)
                    .unwrap()
                    .unwrap();
                let values = value.as_array().unwrap();
                assert_eq!(values.len(), 2);
                assert!(values.iter().all(|v| matches!(v, R::Date(_))));
                assert_eq!(before, [input.get("0"), input.get("1"), input.get("2")]);
            }
            assert_eq!(hole.get("0"), None);
            for (name, args, items) in [
                ("domain", vec![R::string("s")], 2),
                (
                    "invert",
                    vec![R::string("s"), R::string(format!("{}0.5", " ".repeat(128)))],
                    0,
                ),
                (
                    "invert",
                    vec![
                        R::string("s"),
                        R::array(vec![R::string("0.75"), R::string("0.25"), cycle.clone()]),
                    ],
                    2,
                ),
            ] {
                let mut measured = Budget::new(10_000, items);
                let first = context
                    .call_runtime(name, &args, &mut measured)
                    .unwrap()
                    .unwrap();
                let used = 10_000 - measured.remaining;
                let second = context
                    .call_runtime(name, &args, &mut Budget::new(used, items))
                    .unwrap()
                    .unwrap();
                assert_ne!(first, second, "every temporal result is fresh");
                assert!(
                    context
                        .call_runtime(name, &args, &mut Budget::new(used - 1, items))
                        .unwrap_err()
                        .contains("operation limit")
                );
                if items > 0 {
                    assert!(
                        context
                            .call_runtime(name, &args, &mut Budget::new(used, items - 1))
                            .unwrap_err()
                            .contains("item limit")
                    );
                    let a = first.as_array().unwrap();
                    let b = second.as_array().unwrap();
                    assert!(a.iter().zip(b.iter()).all(|(a, b)| matches!(a, R::Date(_))
                        && matches!(b, R::Date(_))
                        && a != b));
                    if let R::Date(date) = &a[0] {
                        date.set(100.);
                    }
                    assert_ne!(a[0].number(), b[0].number());
                }
            }
            assert_eq!(cycle.get("self"), Some(cycle.clone()));
            cycle.set_field("self", R::Null, &mut setup).unwrap();
            assert_eq!(
                context.scales["s"].domain,
                vec![Value::Number(-2.), Value::Number(2.)]
            );
        }
    }

    #[test]
    fn inverse_range_matches_recorded_continuous_values() {
        let fixture = parse(include_str!("../test/inverse-range-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let mut context = RenderContext::default();
            context
                .scales
                .insert("s".into(), Scale::new(case.get("scale").unwrap()).unwrap());
            let source = format!("invert('s',{})", text(case.get("input").unwrap()));
            let actual = context
                .evaluate(&source, &R::Undefined, &mut Budget::new(100_000, 1000))
                .unwrap();
            let Value::Array(expected) = case.get("expected").unwrap() else {
                panic!()
            };
            let values = actual.as_array().unwrap();
            let matches = values.len() == expected.len()
                && values.iter().zip(expected).all(|(value, expected)| {
                    let expected = number(expected);
                    let actual = value.number();
                    matches!(value, R::Number(_))
                        && (actual.is_nan() && expected.is_nan()
                            || actual == expected
                                && (actual != 0.
                                    || actual.is_sign_negative() == expected.is_sign_negative())
                            || actual.is_finite()
                                && expected.is_finite()
                                && actual != 0.
                                && expected != 0.
                                && (actual - expected).abs() <= 1e-10 * expected.abs().max(1.))
                });
            if !matches {
                failures.push(format!(
                    "{}: {values:?} != {expected:?}",
                    text(case.get("id").unwrap())
                ));
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn inverse_range_preserves_holes_cycles_aliases_and_resource_boundaries() {
        let mut context = RenderContext::default();
        context.scales.insert(
            "s".into(),
            Scale::new(&parse(r#"{"domain":[2,8],"range":[0,100],"zero":false}"#)).unwrap(),
        );
        let mut budget = Budget::new(100_000, 1000);
        let mut cycle = R::object([]);
        cycle.set_field("self", cycle.clone(), &mut budget).unwrap();
        let mut array_cycle = R::array(vec![]);
        array_cycle
            .set_field("0", array_cycle.clone(), &mut budget)
            .unwrap();
        let mut hole = R::array(vec![]);
        hole.set_field("1", R::Number(25.), &mut budget).unwrap();
        let nested = R::array(vec![R::Number(25.)]);
        let inputs = [
            (hole.clone(), [f64::NAN, 3.5]),
            (
                R::array(vec![R::Number(75.), R::Number(25.), cycle.clone()]),
                [3.5, 6.5],
            ),
            (
                R::array(vec![cycle.clone(), R::Number(25.)]),
                [f64::NAN, 3.5],
            ),
            (
                R::array(vec![array_cycle.clone(), R::Number(25.)]),
                [2., 3.5],
            ),
            (R::array(vec![nested.clone(), nested.clone()]), [3.5, 3.5]),
            (R::array(vec![R::Number(25.), R::Number(75.)]), [3.5, 6.5]),
        ];
        for (input, expected) in inputs {
            let before = [input.get("0"), input.get("1"), input.get("2")];
            let args = [R::string("s"), input.clone()];
            let output = context
                .call_runtime("invert", &args, &mut budget)
                .unwrap()
                .unwrap();
            let result = output.as_array().unwrap();
            assert_eq!(result.len(), 2);
            for (value, expected) in result.iter().zip(expected) {
                assert!(matches!(value, R::Number(_)));
                assert!(value.number() == expected || value.number().is_nan() && expected.is_nan());
            }
            assert_eq!(before, [input.get("0"), input.get("1"), input.get("2")]);
            assert_ne!(output, input);
        }
        assert_eq!(hole.get("0"), None);
        assert_eq!(cycle.get("self"), Some(cycle.clone()));
        assert_eq!(array_cycle.get("0"), Some(array_cycle.clone()));
        let args = [
            R::string("s"),
            R::array(vec![
                R::string(format!("75{}", " ".repeat(128))),
                R::string("25"),
            ]),
        ];
        let mut measured = Budget::new(10_000, 2);
        let output = context
            .call_runtime("invert", &args, &mut measured)
            .unwrap()
            .unwrap();
        let used = 10_000 - measured.remaining;
        assert!(used > 128);
        assert_eq!(
            output.as_array().unwrap().as_ref(),
            &[R::Number(3.5), R::Number(6.5)]
        );
        for (operations, items, error) in
            [(used - 1, 2, "operation limit"), (used, 1, "item limit")]
        {
            assert!(
                context
                    .call_runtime("invert", &args, &mut Budget::new(operations, items))
                    .unwrap_err()
                    .contains(error)
            );
        }
        let recovered = context
            .call_runtime("invert", &args, &mut Budget::new(used, 2))
            .unwrap()
            .unwrap();
        assert_eq!(
            recovered.as_array().unwrap().as_ref(),
            output.as_array().unwrap().as_ref()
        );
        assert_ne!(recovered, output);
        assert_eq!(
            args[1].get("0").unwrap().text(),
            format!("75{}", " ".repeat(128))
        );

        // The direct hook ignores extras; expression calls still precharge the whole argument.
        let extra = R::array(vec![
            R::Number(75.),
            R::Number(25.),
            R::string("x".repeat(2048)),
        ]);
        assert!(
            context
                .call_runtime(
                    "invert",
                    &[R::string("s"), extra.clone()],
                    &mut Budget::new(100, 2)
                )
                .is_ok()
        );
        context.signals.insert("input".into(), extra);
        assert!(
            context
                .evaluate(
                    "invert('s',input)",
                    &R::Undefined,
                    &mut Budget::new(100, 100)
                )
                .unwrap_err()
                .contains("operation limit")
        );
        cycle.set_field("self", R::Null, &mut budget).unwrap();
        array_cycle.set_field("0", R::Null, &mut budget).unwrap();
    }

    #[test]
    fn inverse_range_leaves_other_scale_and_projection_routes_unchanged() {
        let args = parse(r#"["s",[75,25,50]]"#);
        let Value::Array(values) = args else { panic!() };
        for kind in [
            "identity",
            "ordinal",
            "bin-ordinal",
            "band",
            "point",
            "quantile",
            "quantize",
            "threshold",
            "sequential",
            "diverging",
        ] {
            let mut context = RenderContext::default();
            let spec = parse(&format!(
                r#"{{"type":"{kind}","domain":[2,8],"range":[0,100],"zero":false}}"#
            ));
            context
                .scales
                .insert("s".into(), Scale::new(&spec).unwrap());
            let mut budget = Budget::new(100_000, 1000);
            let expected = context.call("invert", &values, &mut budget).unwrap();
            let typed = values
                .iter()
                .map(|v| R::from_value(v, &mut budget, 0).unwrap())
                .collect::<Vec<_>>();
            let actual = context
                .call_runtime("invert", &typed, &mut budget)
                .unwrap()
                .unwrap()
                .into_value(&mut budget, 0)
                .unwrap();
            assert_eq!(Some(actual), expected, "{kind} fallback changed");
        }
        let mut context = RenderContext::default();
        context.scales.insert(
            "s".into(),
            Scale::new(&parse(r#"{"domain":[2,8],"range":[0,100]}"#)).unwrap(),
        );
        context.projections.insert(
            "s".into(),
            crate::data::geo::Projection::new(&parse(r#"{"type":"identity"}"#)).unwrap(),
        );
        let result = context
            .call_runtime(
                "invert",
                &[
                    R::string("s"),
                    R::array(vec![R::Number(75.), R::Number(25.)]),
                ],
                &mut Budget::new(1000, 100),
            )
            .unwrap()
            .unwrap();
        assert_eq!(
            result.as_array().unwrap().as_ref(),
            &[R::Number(75.), R::Number(25.)]
        );
    }

    #[test]
    fn scalar_inverse_coercion_matches_recorded_runtime_values() {
        let fixture = parse(include_str!("../test/inverse-scalar-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let Value::Array(inputs) = fixture.get("inputs").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let mut context = RenderContext::default();
            context.scales.insert(
                "s".into(),
                crate::scale::Scale::new(case.get("scale").unwrap()).unwrap(),
            );
            let Value::Array(expected) = case.get("expected").unwrap() else {
                panic!()
            };
            for (input, expected) in inputs.iter().zip(expected) {
                let source = format!("invert('s',{})", text(input));
                let actual = context
                    .evaluate(&source, &R::Undefined, &mut Budget::new(100_000, 1000))
                    .unwrap();
                let expected = number(expected);
                let value = actual.number();
                if !matches!(actual, R::Number(_))
                    || !(value == expected
                        || value.is_nan() && expected.is_nan()
                        || value.is_finite()
                            && expected.is_finite()
                            && (value - expected).abs() <= 1e-10 * expected.abs().max(1.))
                {
                    failures.push(format!(
                        "{} / {source}: {actual:?} != {expected}",
                        text(case.get("name").unwrap())
                    ));
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn scalar_inverse_omission_cycles_and_coercion_budgets() {
        let mut context = RenderContext::default();
        context.scales.insert(
            "s".into(),
            crate::scale::Scale::new(&parse(r#"{"domain":[2,8],"range":[0,100],"zero":false}"#))
                .unwrap(),
        );
        let mut cycle = R::object([]);
        cycle
            .set_field("self", cycle.clone(), &mut Budget::new(1000, 100))
            .unwrap();
        for args in [
            vec![R::string("s")],
            vec![R::string("s"), R::Undefined],
            vec![R::string("s"), cycle.clone()],
        ] {
            assert!(
                context
                    .call_runtime("invert", &args, &mut Budget::new(100, 0))
                    .unwrap()
                    .unwrap()
                    .number()
                    .is_nan()
            );
        }
        cycle
            .set_field("self", R::Null, &mut Budget::new(1000, 100))
            .unwrap();
        let args = [R::string("s"), R::string(format!("{}25", " ".repeat(128)))];
        assert!(
            context
                .call_runtime("invert", &args, &mut Budget::new(100, 0))
                .unwrap_err()
                .contains("operation limit")
        );
        let mut budget = Budget::new(1000, 0);
        assert_eq!(
            context.call_runtime("invert", &args, &mut budget).unwrap(),
            Some(R::Number(3.5))
        );
        let used = 1000 - budget.remaining;
        assert_eq!(
            context
                .call_runtime("invert", &args, &mut Budget::new(used, 0))
                .unwrap(),
            Some(R::Number(3.5))
        );
        assert!(
            context
                .call_runtime("invert", &args, &mut Budget::new(used - 1, 0))
                .unwrap_err()
                .contains("operation limit")
        );
    }

    #[test]
    fn non_growing_scale_results_preserve_undefined_null_and_known_values() {
        let fixture = parse(include_str!("../test/scale-undefined-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let mut budget = Budget::new(1_000_000, 10_000);
            let spec = crate::value::object([(
                "scales".into(),
                Value::Array(vec![case.get("scale").unwrap().clone()]),
            )]);
            let context =
                crate::prepare::prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget)
                    .unwrap();
            let scoped = context
                .scoped(&parse("{}"), &R::Null, 100., 100., "$/0:0", &mut budget)
                .unwrap();
            let Value::Array(inputs) = case.get("inputs").unwrap() else {
                panic!()
            };
            let Value::Array(expected) = case.get("expected").unwrap() else {
                panic!()
            };
            for context in [&context, &scoped] {
                for _ in 0..2 {
                    for (input, expected) in inputs.iter().zip(expected.iter().skip(1)) {
                        let expected = match expected.get("type").map(text).as_deref() {
                            Some("undefined") => R::Undefined,
                            Some("number") => {
                                R::Number(match text(expected.get("value").unwrap()).as_str() {
                                    "NaN" => f64::NAN,
                                    "Infinity" => f64::INFINITY,
                                    "-Infinity" => f64::NEG_INFINITY,
                                    _ => panic!(),
                                })
                            }
                            _ => R::from_value(expected, &mut budget, 0).unwrap(),
                        };
                        let expression = text(input.get("expr").unwrap());
                        let actual = context
                            .evaluate(
                                &format!("scale('s',{expression})"),
                                &R::Undefined,
                                &mut budget,
                            )
                            .unwrap();
                        let datum = R::object([(
                            "key".into(),
                            context
                                .evaluate(&expression, &R::Undefined, &mut budget)
                                .unwrap(),
                        )]);
                        let encoded = context
                            .encode(
                                &parse(r#"{"scale":"s","field":"key"}"#),
                                &datum,
                                &mut budget,
                            )
                            .unwrap();
                        if !expression::set::same(&actual, &expected)
                            || !expression::set::same(&encoded, &expected)
                        {
                            failures.push(format!("{} / {} / {}: expression {actual:?}, encoding {encoded:?}, expected {expected:?}", text(case.get("name").unwrap()), context.scope, text(input.get("name").unwrap())));
                        }
                    }
                }
            }
        }
        assert_eq!(cases.len(), 18);
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn scale_unknown_results_keep_budget_errors_and_missing_scale_errors() {
        let mut context = RenderContext::default();
        let fallback = "x".repeat(256);
        context.scales.insert(
            "s".into(),
            Scale::new(&crate::value::object([
                ("domain".into(), parse("[0,1]")),
                ("range".into(), parse("[0,100]")),
                ("unknown".into(), crate::value::string(&fallback)),
            ]))
            .unwrap(),
        );
        for input in [R::Undefined, R::Null, R::Number(f64::NAN)] {
            assert!(
                context
                    .scale("s", &input, &mut Budget::new(16, 1000))
                    .is_err()
            );
            assert_eq!(
                context
                    .scale("s", &input, &mut Budget::new(10000, 1000))
                    .unwrap(),
                R::string(&fallback)
            );
        }
        assert!(
            context
                .scale("s", &R::Number(0.5), &mut Budget::new(0, 1000))
                .is_err()
        );
        assert!(
            context
                .call_runtime(
                    "scale",
                    &[R::string("missing"), R::Undefined],
                    &mut Budget::new(10000, 1000)
                )
                .unwrap_err()
                .contains("Unknown Vega scale")
        );
        assert_eq!(
            context
                .scale("s", &R::Number(0.5), &mut Budget::new(10000, 1000))
                .unwrap(),
            R::Number(50.)
        );
    }

    #[test]
    fn scale_gradients_match_recorded_encodings_and_expression_calls() {
        let Value::Array(cases) = parse(include_str!("../test/scale-gradient-reference.json"))
        else {
            panic!()
        };
        fn compare(actual: &Value, expected: &Value) {
            match (actual, expected) {
                (Value::Number(a), Value::Number(b)) => {
                    assert!((a - b).abs() < 1e-12, "{a} != {b}")
                }
                (Value::Array(a), Value::Array(b)) => {
                    assert_eq!(a.len(), b.len());
                    for (a, b) in a.iter().zip(b) {
                        compare(a, b);
                    }
                }
                (Value::Object(a), Value::Object(b)) => {
                    assert_eq!(a.len(), b.len());
                    for (key, b) in b {
                        compare(&a.iter().find(|(k, _)| k == key).unwrap().1, b);
                    }
                }
                _ => assert_eq!(actual, expected),
            }
        }
        for case in cases {
            if case.get("error").is_some() {
                continue;
            }
            let mut budget = Budget::new(100_000, 10_000);
            let mut scale = case.get("scale").unwrap().clone();
            crate::value::set_field(&mut scale, "name", crate::value::string("c")).unwrap();
            let ctx = crate::prepare::prepare(
                &crate::value::object([("scales".into(), Value::Array(vec![scale]))]),
                &Value::Null,
                &BTreeMap::new(),
                &mut budget,
            )
            .unwrap();
            let encoding = case.get("encoding").unwrap();
            let actual = ctx
                .encode(encoding, &R::Undefined, &mut budget)
                .unwrap()
                .into_value(&mut budget, 0)
                .unwrap();
            compare(&actual, case.get("expected").unwrap());
            let args = ["start", "stop", "count"].map(|key| {
                mcp_protocol_rust::json::stringify(encoding.get(key).unwrap_or(&Value::Null))
            });
            let expr = format!("gradient('c',{},{},{})", args[0], args[1], args[2]);
            let actual = ctx
                .evaluate(&expr, &R::Undefined, &mut budget)
                .unwrap()
                .into_value(&mut budget, 0)
                .unwrap();
            compare(&actual, case.get("expected").unwrap());
        }
    }
    #[test]
    fn gradients_resolve_dynamic_names_and_bound_sampling() {
        let mut ctx = RenderContext::default();
        ctx.scales.insert(
            "a".into(),
            Scale::new(&parse(r#"{"domain":[0,1],"range":["red","blue"]}"#)).unwrap(),
        );
        ctx.scales.insert(
            "b".into(),
            Scale::new(&parse(r#"{"domain":[0,1],"range":["white","black"]}"#)).unwrap(),
        );
        let encoding =
            parse(r#"{"gradient":{"signal":"chosen"},"start":[0,1],"stop":[1,0],"count":2}"#);
        for (name, color) in [("a", "rgb(255, 0, 0)"), ("b", "rgb(255, 255, 255)")] {
            ctx.signals.insert("chosen".into(), R::string(name));
            let gradient = ctx
                .encode(&encoding, &R::Undefined, &mut Budget::new(10000, 1000))
                .unwrap();
            assert_eq!(gradient.field("stops[0].color").text(), color);
            assert_eq!(gradient.field("y1"), R::Number(1.));
        }
        let encoding = parse(r#"{"gradient":"a","start":[0,0],"stop":[1,0],"count":100000}"#);
        assert!(
            ctx.encode(&encoding, &R::Undefined, &mut Budget::new(100, 100))
                .is_err()
        );
        assert!(
            ctx.evaluate(
                "gradient('missing')",
                &R::Undefined,
                &mut Budget::new(10000, 1000)
            )
            .unwrap_err()
            .contains("Unknown Vega scale")
        );
        ctx.scales.insert(
            "bad".into(),
            Scale::new(&parse(
                r#"{"type":"ordinal","domain":["a","b"],"range":["red","blue"]}"#,
            ))
            .unwrap(),
        );
        assert!(
            ctx.evaluate(
                "gradient('bad')",
                &R::Undefined,
                &mut Budget::new(10000, 1000)
            )
            .is_err()
        );
    }
    #[test]
    fn data_hook_retains_tuple_identity() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(10000, 1000);
        let datum = parse(r#"{"x":1}"#);
        let datum = R::from_value(&datum, &mut budget, 0).unwrap();
        context.datasets.insert("table".into(), vec![datum.clone()]);
        assert!(
            context
                .evaluate("datum === data('table')[0]", &datum, &mut budget)
                .unwrap()
                .truthy()
        );
    }
    #[test]
    fn encodings_resolve_rules_fields_signals_scales_and_offsets() {
        let mut ctx = RenderContext::default();
        ctx.scales.insert(
            "x".into(),
            Scale::new(&parse(
                r#"{"type":"band","domain":["A","B"],"range":[0,100]}"#,
            ))
            .unwrap(),
        );
        let datum = R::from_value(
            &parse(r#"{"label":"B","n":3}"#),
            &mut Budget::new(10000, 1000),
            0,
        )
        .unwrap();
        let mut budget = Budget::new(10000, 1000);
        assert_eq!(
            ctx.encode(
                &parse(r#"{"scale":"x","field":"label","band":0.5,"offset":2}"#),
                &datum,
                &mut budget
            )
            .unwrap(),
            R::Number(77.)
        );
        assert_eq!(
            ctx.encode(
                &parse(r#"[{"test":"datum.n>2","value":"yes"},{"value":"no"}]"#),
                &datum,
                &mut budget
            )
            .unwrap(),
            R::string("yes")
        );
        assert_eq!(
            ctx.encode(&parse(r#"{"signal":"datum.n*2"}"#), &datum, &mut budget)
                .unwrap(),
            R::Number(6.)
        );
    }
    #[test]
    fn field_references_retain_datum_parent_and_group_meanings() {
        let mut ctx = RenderContext {
            width: 120.,
            ..Default::default()
        };
        ctx.signals.insert(
            "parent".into(),
            R::from_value(
                &parse(r#"{"key":"metric","scale":"x"}"#),
                &mut Budget::new(10000, 1000),
                0,
            )
            .unwrap(),
        );
        ctx.scales.insert(
            "x".into(),
            Scale::new(&parse(r#"{"domain":[0,10],"range":[0,100]}"#)).unwrap(),
        );
        let datum = R::from_value(
            &parse(r#"{"metric":3,"key":"metric"}"#),
            &mut Budget::new(10000, 1000),
            0,
        )
        .unwrap();
        let mut budget = Budget::new(10000, 1000);
        assert_eq!(
            ctx.encode(
                &parse(r#"{"field":{"group":"width"}}"#),
                &datum,
                &mut budget
            )
            .unwrap(),
            R::Number(120.)
        );
        assert_eq!(
            ctx.encode(
                &parse(r#"{"field":{"datum":{"parent":"key"}}}"#),
                &datum,
                &mut budget
            )
            .unwrap(),
            R::Number(3.)
        );
        assert_eq!(
            ctx.encode(
                &parse(r#"{"field":"metric","scale":{"parent":"scale"},"exponent":2}"#),
                &datum,
                &mut budget
            )
            .unwrap(),
            R::Number(900.)
        );
    }
}

#[cfg(test)]
mod environment_tests {
    use super::*;

    #[test]
    fn environment_functions_match_headless_vega_defaults() {
        let mut budget = Budget::new(100000, 1000);
        let context = RenderContext::default();
        for source in ["containerSize()", "windowSize()"] {
            let value = context
                .evaluate(source, &R::Undefined, &mut budget)
                .unwrap();
            let values = value.as_array().unwrap();
            assert_eq!(&*values, &[R::Undefined, R::Undefined], "{source}");
        }
        let screen = context
            .evaluate("screen()", &R::Undefined, &mut budget)
            .unwrap();
        assert_eq!(
            screen.into_value(&mut budget, 0).unwrap(),
            Value::Object(vec![])
        );
    }

    #[test]
    fn browser_environment_copies_host_measurements_without_chart_size_or_aliases() {
        let options = mcp_protocol_rust::json::parse(br#"{"environment":{"window":{"width":640,"height":480},"container":{"width":305,"height":185},"screen":{"width":1024,"height":768,"availWidth":1024,"availHeight":768,"availLeft":0,"availTop":0,"colorDepth":24,"pixelDepth":24,"orientation":{"type":"landscape-primary","angle":0}}}}"#, Default::default()).unwrap();
        let spec =
            mcp_protocol_rust::json::parse(br#"{"width":37,"height":19}"#, Default::default())
                .unwrap();
        let mut budget = Budget::new(100000, 1000);
        let context =
            crate::prepare::prepare(&spec, &options, &BTreeMap::new(), &mut budget).unwrap();
        for (source, expected) in [
            ("windowSize()[0]", 640.),
            ("windowSize()[1]", 480.),
            ("containerSize()[0]", 305.),
            ("containerSize()[1]", 185.),
            ("screen().width", 1024.),
            ("screen().orientation.angle", 0.),
        ] {
            assert_eq!(
                context
                    .evaluate(source, &R::Undefined, &mut budget)
                    .unwrap(),
                R::Number(expected)
            );
        }
        for source in [
            "windowSize()===windowSize()",
            "containerSize()===containerSize()",
            "screen()===screen()",
            "screen().orientation===screen().orientation",
        ] {
            assert_eq!(
                context
                    .evaluate(source, &R::Undefined, &mut budget)
                    .unwrap(),
                R::Bool(false)
            );
        }
        let mut screen = context
            .evaluate("screen()", &R::Undefined, &mut budget)
            .unwrap();
        screen
            .set_field("width", R::Number(-1.), &mut budget)
            .unwrap();
        screen
            .field("orientation")
            .set_field("angle", R::Number(-1.), &mut budget)
            .unwrap();
        assert_eq!(
            context
                .evaluate("screen().width", &R::Undefined, &mut budget)
                .unwrap(),
            R::Number(1024.)
        );
        assert_eq!(
            context
                .evaluate("screen().orientation.angle", &R::Undefined, &mut budget)
                .unwrap(),
            R::Number(0.)
        );
        assert!(
            context
                .evaluate("screen()", &R::Undefined, &mut Budget::new(1, 100))
                .unwrap_err()
                .contains("limit")
        );
    }
}
