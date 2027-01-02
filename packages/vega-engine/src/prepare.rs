use crate::{
    Budget,
    context::{RenderContext, Resource},
    data,
    expression::RuntimeValue as R,
    scale::Scale,
    value::{Value, number, set_field, string, text},
};
use std::collections::{BTreeMap, BTreeSet};
#[path = "prepare_guides.rs"]
mod guides;
#[path = "prepare_load.rs"]
mod load;
#[path = "prepare_selection.rs"]
mod selection;

#[derive(Clone, Debug)]
pub(crate) struct SignalNode {
    source: String,
    inputs: BTreeMap<String, R>,
    signal_versions: BTreeMap<String, u64>,
    revisions: BTreeMap<String, u64>,
    scales: BTreeMap<String, Scale>,
    projections: BTreeMap<String, crate::data::geo::Projection>,
    value: R,
}
#[derive(Clone, Debug)]
pub(crate) struct ScaleNode {
    definition: Value,
    inputs: BTreeMap<String, R>,
    signal_versions: BTreeMap<String, u64>,
    revisions: BTreeMap<String, u64>,
    scales: BTreeMap<String, Scale>,
    projections: BTreeMap<String, crate::data::geo::Projection>,
    output: Scale,
}
#[derive(Clone, Debug)]
pub(crate) struct DataNode {
    definition: Value,
    pub load: Option<load::State>,
    source_value: Option<R>,
    source_rows: Vec<R>,
    format: Value,
    inputs: Vec<R>,
    derived: Vec<R>,
    signal_names: BTreeSet<String>,
    parameter_names: BTreeSet<String>,
    dataset_names: BTreeSet<String>,
    cacheable: bool,
    dirty: bool,
    pending_force: Option<(usize, String)>,
    pending_pulse: data::Pulse,
    pub(crate) pulse: data::Pulse,
    signals: BTreeMap<String, R>,
    signal_versions: BTreeMap<String, u64>,
    revisions: BTreeMap<String, u64>,
    pub(crate) output: Vec<R>,
    output_signals: BTreeMap<String, R>,
    hierarchy: Option<crate::data::hierarchy::Hierarchy>,
    pub(crate) revision: u64,
}

pub(crate) fn data_changed(context: &RenderContext, name: &str, pulse: data::Pulse) {
    let key = format!("{}:{name}", context.scope);
    if let Some(node) = context.dataflow.borrow_mut().get_mut(&key) {
        node.dirty = true;
        node.pending_force = None;
        node.pending_pulse.fields.extend(pulse.fields);
        node.pending_pulse.modified.extend(pulse.modified);
        node.pending_pulse.added.extend(pulse.added);
        node.pending_pulse.removed.extend(pulse.removed);
        node.pending_pulse.clean |= pulse.clean;
    }
}

pub(crate) fn force_changed(
    context: &mut RenderContext,
    scope: &str,
    name: &str,
    resume: Option<(usize, String)>,
) {
    let key = format!("{scope}:{name}");
    if let Some(node) = context.dataflow.borrow_mut().get_mut(&key) {
        node.revision = node.revision.saturating_add(1);
        node.dirty = true;
        node.pending_force = match (node.pending_force.take(), resume) {
            (Some(old), Some(new)) => Some(if old.0 < new.0 { old } else { new }),
            (_, new) => new,
        };
        if context.scope == scope {
            context.revisions.insert(name.into(), node.revision);
        }
    } else if context.scope == scope {
        let revision = context.revisions.entry(name.into()).or_default();
        *revision = revision.saturating_add(1);
    }
}

fn derives_tuples(transforms: &[Value]) -> bool {
    for transform in transforms {
        match transform.get("type").map(text).as_deref() {
            Some(
                "aggregate" | "countpattern" | "cross" | "density" | "flatten" | "fold" | "kde"
                | "pivot" | "project" | "quantile" | "contour" | "isocontour" | "kde2d"
                | "treelinks" | "loess" | "regression",
            ) => return false,
            Some(
                "bin" | "dotbin" | "formula" | "joinaggregate" | "lookup" | "timeunit" | "window"
                | "identifier" | "linkpath" | "pie" | "stack" | "geopath" | "geopoint" | "geoshape"
                | "heatmap" | "force" | "label" | "pack" | "partition" | "tree" | "treemap"
                | "voronoi" | "wordcloud",
            ) => return true,
            _ => (),
        }
    }
    false
}

pub(crate) fn data_dependencies(
    value: &Value,
    context: &RenderContext,
    signals: &mut BTreeSet<String>,
    datasets: &mut BTreeSet<String>,
    scales: &mut Option<BTreeSet<String>>,
    cacheable: &mut bool,
    budget: &mut Budget,
) -> Result<(), String> {
    budget.charge(1)?;
    match value {
        Value::Array(values) => {
            for value in values {
                data_dependencies(value, context, signals, datasets, scales, cacheable, budget)?;
            }
        }
        Value::Object(fields) => {
            for (key, child) in fields {
                let key = String::from_utf16_lossy(key);
                if key == "values" && child.get("signal").is_none() {
                    continue;
                }
                if (matches!(key.as_str(), "expr" | "update" | "init" | "test")
                    || (key == "signal" && value.get("type").is_none()))
                    && matches!(child, Value::String(_))
                {
                    let expression = context.compiled(&text(child), budget)?;
                    signals.extend(
                        expression
                            .dependencies()
                            .iter()
                            .filter(|s| s.as_str() != "datum")
                            .cloned(),
                    );
                    datasets.extend(expression.dataset_dependencies().iter().cloned());
                    if let Some(names) = expression.scale_dependencies() {
                        if let Some(scales) = scales {
                            scales.extend(names.iter().cloned());
                        }
                    } else {
                        *scales = None;
                    }
                    // These calls depend on runtime state outside explicit signal/data inputs.
                    if expression.functions().iter().any(|f| {
                        matches!(
                            f.as_str(),
                            "scale"
                                | "gradient"
                                | "invert"
                                | "bandwidth"
                                | "domain"
                                | "range"
                                | "geoArea"
                                | "geoBounds"
                                | "geoCentroid"
                                | "geoScale"
                                | "geoTranslate"
                                | "item"
                                | "group"
                                | "event"
                                | "now"
                                | "x"
                                | "y"
                                | "xy"
                        )
                    }) {
                        *cacheable = false;
                    }
                    continue;
                }
                if key == "source"
                    || key == "data"
                    || (key == "links" && value.get("force").is_some_and(|f| text(f) == "link"))
                    || (key == "from" && value.get("type").is_some_and(|t| text(t) == "lookup"))
                {
                    match child {
                        Value::String(_) => {
                            datasets.insert(text(child));
                        }
                        Value::Array(names) => datasets.extend(names.iter().map(text)),
                        _ => (),
                    }
                }
                // A projection's numeric scale parameter is not a named scale reference.
                if key == "projection"
                    || (matches!(key.as_str(), "scale" | "gradient")
                        && value.get("name").is_none()
                        && value.get("type").is_none())
                {
                    if key == "projection" {
                        *cacheable = false;
                    }
                    if matches!(child, Value::String(_)) {
                        if let Some(scales) = scales {
                            scales.insert(text(child));
                        }
                    } else {
                        *scales = None;
                    }
                }
                data_dependencies(child, context, signals, datasets, scales, cacheable, budget)?;
            }
        }
        _ => (),
    }
    Ok(())
}

fn parameter_dependencies(
    value: &Value,
    context: &RenderContext,
    names: &mut BTreeSet<String>,
    budget: &mut Budget,
) -> Result<(), String> {
    budget.charge(1)?;
    match value {
        Value::Array(values) => {
            for value in values {
                parameter_dependencies(value, context, names, budget)?;
            }
        }
        Value::Object(fields) => {
            if value.get("type").is_none()
                && let Some(Value::String(source)) = value.get("signal")
            {
                names.extend(
                    context
                        .compiled(&String::from_utf16_lossy(source), budget)?
                        .dependencies()
                        .iter()
                        .cloned(),
                );
            }
            for (key, child) in fields {
                if String::from_utf16_lossy(key) != "values" || child.get("signal").is_some() {
                    parameter_dependencies(child, context, names, budget)?;
                }
            }
        }
        _ => (),
    }
    Ok(())
}

pub fn prepare(
    spec: &Value,
    options: &Value,
    files: &BTreeMap<String, String>,
    budget: &mut Budget,
) -> Result<RenderContext, String> {
    budget.items(files.len())?;
    budget.charge(
        files
            .iter()
            .map(|(key, value)| key.len().saturating_add(value.len()))
            .sum(),
    )?;
    let resources = files
        .iter()
        .map(|(key, value)| (key.clone(), Resource::Text(value.clone())))
        .collect();
    let mut context = create_context(spec, options, resources, budget)?;
    let resources = context.resources.clone();
    initialize(&mut context, spec, &resources.borrow(), budget)?;
    Ok(context)
}

pub(crate) fn create_context(
    spec: &Value,
    options: &Value,
    files: BTreeMap<String, Resource>,
    budget: &mut Budget,
) -> Result<RenderContext, String> {
    if !matches!(spec, Value::Object(_)) {
        return Err("Vega specification must be an object".into());
    }
    let mut locale = spec
        .get("config")
        .and_then(|config| config.get("locale"))
        .cloned()
        .unwrap_or(Value::Null);
    if let Some(Value::Object(sections)) = options.get("locale") {
        if !matches!(locale, Value::Object(_)) {
            locale = Value::Object(vec![]);
        }
        budget.charge(sections.len())?;
        for (key, value) in sections {
            set_field(&mut locale, &String::from_utf16_lossy(key), value.clone())?;
        }
    }
    let guide_config = spec.get("config").unwrap_or(&Value::Null);
    crate::value::work(guide_config, budget, 0)?;
    let mut context = RenderContext {
        guide_config: std::rc::Rc::new(guide_config.clone()),
        style: options
            .get("style")
            .map(text)
            .unwrap_or_else(|| "native".into()),
        locale,
        resources: std::rc::Rc::new(std::cell::RefCell::new(files)),
        event: R::from_value(options.get("event").unwrap_or(&Value::Null), budget, 0)?,
        ..Default::default()
    };
    context.set_environment(options.get("environment").unwrap_or(&Value::Null), budget)?;
    budget.graph = Some(context.graph.clone());
    context.state = Some(std::rc::Rc::new(std::cell::RefCell::new(
        crate::events::State::load(
            options.get("state").unwrap_or(&Value::Null),
            context.event.clone(),
            budget,
        )?,
    )));
    if let Some(counter) = context
        .state
        .as_ref()
        .unwrap()
        .borrow()
        .signals
        .get("$")
        .and_then(|signals| signals.get(crate::data::identifier::COUNTER_NAME))
        .cloned()
    {
        context.identifiers.borrow_mut().counter = counter;
    }
    context.emit_interaction_metadata = options.get("interactive") == Some(&Value::Bool(true));
    if let Some(seed) = options.get("seed") {
        context.random.set(number(seed));
    }
    let config = spec.get("config").unwrap_or(&Value::Null);
    for (name, dimension) in [
        ("width", &mut context.width),
        ("height", &mut context.height),
    ] {
        *dimension = context
            .state
            .as_ref()
            .and_then(|state| {
                state
                    .borrow()
                    .signals
                    .get("$")
                    .and_then(|signals| signals.get(name))
                    .cloned()
            })
            .map(|value| value.number())
            .unwrap_or_else(|| {
                spec.get(name)
                    .or_else(|| config.get(name))
                    .filter(|value| !value.get("signal").is_some_and(crate::value::truthy))
                    .map(number)
                    .unwrap_or(0.)
            });
    }
    if !context.width.is_finite() || !context.height.is_finite() {
        return Err("Invalid Vega dimensions".into());
    }
    context
        .signals
        .insert("width".into(), R::Number(context.width));
    context
        .signals
        .insert("height".into(), R::Number(context.height));
    Ok(context)
}

pub(crate) fn refresh(
    context: &mut RenderContext,
    spec: &Value,
    budget: &mut Budget,
) -> Result<(), String> {
    let files = context.resources.clone();
    initialize(context, spec, &files.borrow(), budget)
}

fn initialize(
    context: &mut RenderContext,
    spec: &Value,
    files: &BTreeMap<String, Resource>,
    budget: &mut Budget,
) -> Result<(), String> {
    data::register_fields(spec, context, budget)?;
    selection::plan(spec, context, budget)?;
    let authored = match spec.get("signals") {
        Some(Value::Array(signals)) => signals.as_slice(),
        _ => &[],
    };
    let configured = match (
        context.scope.as_str(),
        spec.get("config").and_then(|config| config.get("signals")),
    ) {
        ("$", Some(Value::Array(signals))) => signals.as_slice(),
        _ => &[],
    };
    budget.items(authored.len().saturating_add(configured.len()))?;
    budget.charge(authored.len().saturating_add(configured.len()))?;
    let mut builtins = Vec::new();
    if context.scope == "$" {
        let style = crate::styles::Style::new(&context.style)?;
        for (name, fallback) in [
            (
                "background",
                style.background.map(string).unwrap_or(Value::Null),
            ),
            ("autosize", string("pad")),
            (
                "padding",
                Value::Number(if style.native { 0. } else { 16. }),
            ),
            ("width", Value::Number(context.width)),
            ("height", Value::Number(context.height)),
        ] {
            budget.charge(authored.len())?;
            let value = spec
                .get(name)
                .or_else(|| spec.get("config").and_then(|config| config.get(name)));
            let overrides = authored
                .iter()
                .filter(|signal| signal.get("name").map(text).as_deref() == Some(name))
                .collect::<Vec<_>>();
            let value = value.cloned().unwrap_or(fallback);
            // Parser normalization precedes the authored signal merge. Signal
            // expression results and API setters retain their original values.
            let value = match name {
                "padding" if !value.get("signal").is_some_and(crate::value::truthy) => {
                    let object = matches!(value, Value::Object(_) | Value::Array(_));
                    crate::value::object(["top", "bottom", "left", "right"].map(|side| {
                        let raw = if object {
                            value.get(side).unwrap_or(&Value::Null)
                        } else {
                            &value
                        };
                        let n = number(raw);
                        (side.into(), Value::Number(if n.is_nan() { 0. } else { n }))
                    }))
                }
                "autosize" if !matches!(value, Value::Object(_) | Value::Array(_)) => {
                    crate::value::object([(
                        "type".into(),
                        if crate::value::truthy(&value) {
                            value
                        } else {
                            string("pad")
                        },
                    )])
                }
                _ => value,
            };
            let expression = value
                .get("signal")
                .filter(|value| crate::value::truthy(value));
            if matches!(name, "width" | "height") && overrides.is_empty() && expression.is_none() {
                continue;
            }
            let mut signal = crate::value::object([("name".into(), string(name))]);
            if let Some(expression) = expression {
                crate::value::work(expression, budget, 0)?;
                set_field(&mut signal, "update", expression.clone())?;
            } else {
                crate::value::work(&value, budget, 0)?;
                set_field(&mut signal, "value", value)?;
            }
            for definition in overrides {
                crate::value::work(definition, budget, 0)?;
                if let Value::Object(fields) = definition {
                    for (key, value) in fields {
                        set_field(&mut signal, &String::from_utf16_lossy(key), value.clone())?;
                    }
                }
            }
            builtins.push(signal);
        }
    }
    budget.items(
        authored
            .len()
            .saturating_add(configured.len())
            .saturating_add(builtins.len()),
    )?;
    budget.charge(authored.len().saturating_add(configured.len()))?;
    let names = authored
        .iter()
        .filter_map(|signal| signal.get("name").map(text))
        .collect::<BTreeSet<_>>();
    let declared_signals = builtins
        .iter()
        .chain(authored.iter().filter(|signal| {
            !builtins
                .iter()
                .any(|dimension| dimension.get("name") == signal.get("name"))
        }))
        .chain(configured.iter().filter(|signal| {
            let name = signal.get("name").map(text).unwrap_or_default();
            !names.contains(&name)
                && !matches!(
                    name.as_str(),
                    "width" | "height" | "padding" | "background" | "autosize"
                )
        }))
        .collect::<Vec<_>>();
    let mut dataset_names = BTreeSet::new();
    for kind in ["data", "marks"] {
        if let Some(Value::Array(definitions)) = spec.get(kind) {
            for definition in definitions {
                budget.charge(1)?;
                if kind == "marks"
                    && let Some(name) = definition.get("name")
                {
                    context.declared_marks.insert(text(name));
                }
                if let Some(name) = definition.get("name")
                    && !dataset_names.insert(text(name))
                {
                    return Err(format!(
                        "Duplicate data set name: {}",
                        mcp_protocol_rust::json::stringify(name)
                    ));
                }
            }
        }
    }
    let scale_kind = |name: &str, budget: &mut Budget| {
        guides::scale_kind(&[spec], &context.scales, name, budget)
    };
    guides::visit(
        spec,
        &context.guide_config,
        &scale_kind,
        budget,
        &mut |name, _, budget| {
            if let Some(name) = name.filter(|name| crate::value::truthy(name)) {
                let key = text(name);
                budget.charge(key.len() + 1)?;
                if !dataset_names.insert(key.clone()) {
                    return Err(format!(
                        "Duplicate data set name: {}",
                        mcp_protocol_rust::json::stringify(name)
                    ));
                }
                context.declared_marks.insert(key);
            }
            Ok(())
        },
    )?;
    loop {
        budget.charge(1)?;
        for signal in &declared_signals {
            if let Some(name) = signal.get("name") {
                if let Some(value) = signal.get("value") {
                    let saved = context.state.as_ref().and_then(|state| {
                        state
                            .borrow()
                            .signals
                            .get(&context.scope)
                            .and_then(|signals| signals.get(&text(name)))
                            .cloned()
                    });
                    context.signals.entry(text(name)).or_insert(match saved {
                        Some(saved) => saved,
                        None => R::from_value(value, budget, 0)?,
                    });
                } else if signal.get("update").is_none() && signal.get("init").is_none() {
                    context.signals.entry(text(name)).or_insert(R::Null);
                }
            }
        }
        load::preflight(spec, context, files, budget)?;
        let mut pending = Vec::new();
        let mut unresolved = BTreeSet::new();
        let mut unresolved_data = BTreeSet::new();
        let mut unresolved_scales = BTreeSet::new();
        let mut seeded = BTreeSet::new();
        for kind in ["signals", "data", "projections", "scales"] {
            let signals = if kind == "signals" {
                declared_signals.as_slice()
            } else {
                &[]
            };
            let nodes = match (kind, spec.get(kind)) {
                ("signals", _) => &[][..],
                (_, Some(Value::Array(nodes))) => nodes.as_slice(),
                _ => &[],
            };
            budget.items(signals.len().saturating_add(nodes.len()))?;
            for node in signals.iter().copied().chain(nodes.iter()) {
                let mut dependencies = BTreeSet::new();
                signal_dependencies(node, &mut dependencies, budget)?;
                if kind == "scales"
                    && let Some(range) = node.get("range")
                    && ["width", "height"].contains(&text(range).as_str())
                {
                    dependencies.insert(text(range));
                }
                let mut dataset_dependencies = BTreeSet::new();
                let mut scale_dependencies = Some(BTreeSet::new());
                data_dependencies(
                    node,
                    context,
                    &mut BTreeSet::new(),
                    &mut dataset_dependencies,
                    &mut scale_dependencies,
                    &mut true,
                    budget,
                )?;
                let dataset_name = if kind == "data" {
                    node.get("name").map(text)
                } else {
                    None
                };
                if let Some(name) = &dataset_name {
                    unresolved_data.insert(name.clone());
                }
                let scale_name = if ["scales", "projections"].contains(&kind) {
                    node.get("name").map(text)
                } else {
                    None
                };
                if let Some(name) = &scale_name {
                    unresolved_scales.insert(name.clone());
                }
                let name = if kind == "signals" {
                    node.get("name").map(text)
                } else {
                    None
                };
                if let Some(name) = &name {
                    unresolved.insert(name.clone());
                    if node.get("value").is_some()
                        || (node.get("update").is_none() && node.get("init").is_none())
                    {
                        seeded.insert(name.clone());
                    }
                }
                pending.push((
                    crate::value::object([(kind.into(), Value::Array(vec![node.clone()]))]),
                    name,
                    dependencies,
                    dataset_dependencies,
                    dataset_name,
                    scale_dependencies,
                    scale_name,
                ));
            }
        }
        let mut failure = String::new();
        while !pending.is_empty() {
            let count = pending.len();
            let signals = context.signals.clone();
            let mut deferred = Vec::new();
            for (
                node,
                name,
                dependencies,
                dataset_dependencies,
                dataset_name,
                scale_dependencies,
                scale_name,
            ) in pending
            {
                budget.charge(1)?;
                if let Some(dependency) = dependencies.iter().find(|dependency| {
                    unresolved.contains(*dependency)
                        && !seeded.contains(*dependency)
                        && name.as_ref() != Some(*dependency)
                }) {
                    failure = format!("Unrecognized signal name: {dependency}");
                    deferred.push((
                        node,
                        name,
                        dependencies,
                        dataset_dependencies,
                        dataset_name,
                        scale_dependencies,
                        scale_name,
                    ));
                    continue;
                }
                if let Some(dependency) = dataset_dependencies
                    .iter()
                    .find(|d| unresolved_data.contains(*d))
                {
                    failure = format!("Unknown dataset: {dependency}");
                    deferred.push((
                        node,
                        name,
                        dependencies,
                        dataset_dependencies,
                        dataset_name,
                        scale_dependencies,
                        scale_name,
                    ));
                    continue;
                }
                if let Some(dependency) = unresolved_scales.iter().find(|name| {
                    scale_dependencies
                        .as_ref()
                        .is_none_or(|names| names.contains(*name))
                }) {
                    failure = format!("Unknown Vega scale: {dependency}");
                    deferred.push((
                        node,
                        name,
                        dependencies,
                        dataset_dependencies,
                        dataset_name,
                        scale_dependencies,
                        scale_name,
                    ));
                    continue;
                }
                let seed = context.random.get();
                match initialize_pass(context, &node, files, budget) {
                    Ok(()) => {
                        if let Some(name) = dataset_name {
                            unresolved_data.remove(&name);
                        }
                        if let Some(name) = scale_name {
                            unresolved_scales.remove(&name);
                        }
                        if let Some(name) = name {
                            unresolved.remove(&name);
                        }
                    }
                    Err(error)
                        if [
                            "Unrecognized signal name:",
                            "Unknown Vega dataset:",
                            "Unknown dataset:",
                            "Unknown Vega scale:",
                            "Unknown projection:",
                        ]
                        .iter()
                        .any(|prefix| error.starts_with(prefix)) =>
                    {
                        context.random.set(seed);
                        failure = error;
                        deferred.push((
                            node,
                            name,
                            dependencies,
                            dataset_dependencies,
                            dataset_name,
                            scale_dependencies,
                            scale_name,
                        ));
                    }
                    Err(error) => return Err(error),
                }
            }
            if deferred.len() == count && context.signals == signals {
                return Err(format!("Unresolved or cyclic Vega dependency: {failure}"));
            }
            pending = deferred;
        }
        // Dimensions may be produced by data-dependent signals after a scale was first resolved.
        if let Some(scales) = spec.get("scales") {
            initialize_pass(
                context,
                &crate::value::object([("scales".into(), scales.clone())]),
                files,
                budget,
            )?;
        }
        let events = crate::events::apply(&declared_signals, context, budget)?;
        let mutations = crate::mutations::flush(context, budget)?;
        let mut triggered = false;
        if let Some(Value::Array(datasets)) = spec.get("data") {
            for dataset in datasets
                .iter()
                .filter(|dataset| dataset.get("on").is_some())
            {
                let name = text(dataset.get("name").ok_or("Dataset requires a name")?);
                let key = format!("{}:{name}", context.scope);
                let mut rows = context
                    .dataflow
                    .borrow()
                    .get(&key)
                    .map(|node| node.inputs.clone())
                    .or_else(|| context.datasets.get(&name).cloned())
                    .unwrap_or_default();
                let mut pulse = data::Pulse::default();
                if crate::mutations::triggers(
                    dataset,
                    &format!("data:{name}"),
                    &mut rows,
                    context,
                    false,
                    &mut pulse,
                    budget,
                )? {
                    context.sources.borrow_mut().insert(key.clone(), rows);
                    data_changed(context, &name, pulse);
                    triggered = true;
                }
            }
        }
        if events || mutations || triggered {
            continue;
        }
        if let Some(state) = &context.state {
            let generated = if let Some(Value::Array(data)) = spec.get("data") {
                data.as_slice()
            } else {
                &[]
            };
            let values = declared_signals
                .iter()
                .filter_map(|signal| signal.get("name").map(text))
                .chain(
                    generated
                        .iter()
                        .flat_map(|data| match data.get("transform") {
                            Some(Value::Array(ops)) => ops.as_slice(),
                            _ => &[],
                        })
                        .filter_map(|op| op.get("signal").map(text)),
                )
                .filter_map(|name| {
                    context
                        .signals
                        .get(&name)
                        .cloned()
                        .map(|value| (name, value))
                })
                .collect::<BTreeMap<_, _>>();
            state
                .borrow_mut()
                .signals
                .entry(context.scope.clone())
                .or_default()
                .extend(values);
        }
        data::resolve_fields(context, budget)?;
        return Ok(());
    }
}

pub(crate) fn evaluate_cached(
    source: &str,
    key: String,
    exclude: Option<&str>,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<R, String> {
    let expression = context.compiled(source, budget)?;
    let mut inputs = expression
        .dependencies()
        .iter()
        .filter(|dependency| exclude != Some(dependency.as_str()))
        .filter_map(|name| {
            context
                .signals
                .get(name)
                .cloned()
                .map(|v| (name.clone(), v))
        })
        .collect::<BTreeMap<_, _>>();
    if expression.functions().iter().any(|f| {
        matches!(
            f.as_str(),
            "event" | "item" | "group" | "x" | "y" | "xy" | "now"
        )
    }) || expression.dependencies().iter().any(|n| n == "event")
    {
        inputs.insert("event".into(), context.event.clone());
    }
    let previous = context.signal_nodes.borrow().get(&key).cloned();
    let revisions = expression
        .dataset_dependencies()
        .iter()
        .filter(|name| {
            previous
                .as_ref()
                .filter(|node| node.source == source)
                .map_or_else(
                    || context.data(name).is_some(),
                    |node| node.revisions.contains_key(*name),
                )
        })
        .map(|name| {
            (
                name.clone(),
                context.revisions.get(name).copied().unwrap_or(0),
            )
        })
        .collect::<BTreeMap<_, _>>();
    let signal_versions = context.signal_versions(inputs.keys());
    let selected = |name: &String| {
        expression
            .scale_dependencies()
            .is_none_or(|names| names.contains(name))
    };
    let mut scales = BTreeMap::new();
    for (name, scale) in context.scales.iter().filter(|(name, _)| selected(name)) {
        budget.charge(name.len() + scale.domain.len() + scale.range.len() + 1)?;
        scales.insert(name.clone(), scale.clone());
    }
    let mut projections = BTreeMap::new();
    for (name, projection) in context
        .projections
        .iter()
        .filter(|(name, _)| selected(name))
    {
        budget.charge(name.len() + 1)?;
        projections.insert(name.clone(), projection.clone());
    }
    if let Some(previous) = previous.filter(|n| {
        n.source == source
            && n.inputs == inputs
            && n.revisions == revisions
            && n.signal_versions == signal_versions
            && n.scales == scales
            && n.projections == projections
    }) {
        Ok(previous.value)
    } else {
        let value = context.evaluate(source, &R::Undefined, budget)?;
        let nodes = context.signal_nodes.borrow();
        budget.items(nodes.len() + usize::from(!nodes.contains_key(&key)))?;
        drop(nodes);
        context.signal_nodes.borrow_mut().insert(
            key,
            SignalNode {
                source: source.to_owned(),
                inputs,
                signal_versions,
                revisions,
                scales,
                projections,
                value: value.clone(),
            },
        );
        Ok(value)
    }
}

fn signal_dependencies(
    value: &Value,
    names: &mut BTreeSet<String>,
    budget: &mut Budget,
) -> Result<(), String> {
    budget.charge(1)?;
    match value {
        Value::Object(fields) => {
            for (key, child) in fields {
                let key = String::from_utf16_lossy(key);
                if matches!(key.as_str(), "on" | "bind") {
                    continue;
                }
                if key == "values" && child.get("signal").is_none() {
                    continue;
                }
                if (matches!(key.as_str(), "expr" | "update" | "init")
                    || (key == "signal" && value.get("type").is_none()))
                    && matches!(child, Value::String(_))
                {
                    let expression = crate::expression::Expression::parse(&text(child), budget)?;
                    names.extend(expression.dependencies().iter().cloned());
                    continue;
                }
                signal_dependencies(child, names, budget)?;
            }
        }
        Value::Array(values) => {
            for value in values {
                signal_dependencies(value, names, budget)?;
            }
        }
        _ => (),
    }
    Ok(())
}

fn scale_bins(
    definition: &Value,
    domain: &[Value],
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<Vec<Value>, String> {
    if let Value::Array(values) = definition {
        budget.items(values.len())?;
        return values
            .iter()
            .map(|value| {
                context
                    .encode(value, &R::Undefined, budget)?
                    .into_value(budget, 0)
            })
            .collect();
    }
    let step = definition
        .get("step")
        .ok_or("Scale bins parameter missing step property")?;
    let step = context.encode(step, &R::Undefined, budget)?.number();
    if !step.is_finite() || step == 0. {
        return Err("Scale bins step must be finite and nonzero".into());
    }
    let lo = domain.first().map(number).unwrap_or(f64::NAN);
    let hi = domain.last().map(number).unwrap_or(f64::NAN);
    let mut start = definition
        .get("start")
        .filter(|value| !matches!(value, Value::Null))
        .map(|v| context.encode(v, &R::Undefined, budget).map(|v| v.number()))
        .transpose()?
        .unwrap_or(lo);
    let mut stop = definition
        .get("stop")
        .filter(|value| !matches!(value, Value::Null))
        .map(|v| context.encode(v, &R::Undefined, budget).map(|v| v.number()))
        .transpose()?
        .unwrap_or(hi);
    if start < lo {
        start = step * (lo / step).ceil();
    }
    if stop > hi {
        stop = step * (hi / step).floor();
    }
    if !start.is_finite() || !stop.is_finite() {
        return Err("Scale bins require finite start and stop".into());
    }
    let count = ((stop - start) / step + 0.5).ceil().max(0.) as usize;
    budget.items(count)?;
    budget.charge(count)?;
    Ok((0..count)
        .map(|i| Value::Number(start + i as f64 * step))
        .collect())
}

fn initialize_pass(
    context: &mut RenderContext,
    spec: &Value,
    files: &BTreeMap<String, Resource>,
    budget: &mut Budget,
) -> Result<(), String> {
    context
        .signals
        .insert("width".into(), R::Number(context.width));
    context
        .signals
        .insert("height".into(), R::Number(context.height));
    if let Some(Value::Array(projections)) = spec.get("projections") {
        for definition in projections {
            let name = definition.get("name").ok_or("Projection requires a name")?;
            let projection = crate::data::geo::initialize_projection(definition, context, budget)?;
            context.projections.insert(text(name), projection);
        }
    }
    if let Some(Value::Array(signals)) = spec.get("signals") {
        budget.items(signals.len())?;
        for signal in signals {
            let name = signal.get("name").ok_or("Signal requires a name")?;
            let saved = context.state.as_ref().and_then(|state| {
                state
                    .borrow()
                    .signals
                    .get(&context.scope)
                    .and_then(|signals| signals.get(&text(name)))
                    .cloned()
            });
            let value = if let Some(value) =
                saved.filter(|_| signal.get("update").is_none() || signal.get("on").is_some())
            {
                value
            } else if let Some(expr) = signal.get("init").or_else(|| signal.get("update")) {
                // Stateful updates may read the same signal's previous value.
                context.signals.entry(text(name)).or_insert(R::Null);
                evaluate_cached(
                    &text(expr),
                    format!("{}:{}", context.scope, text(name)),
                    Some(&text(name)),
                    context,
                    budget,
                )?
            } else {
                R::from_value(signal.get("value").unwrap_or(&Value::Null), budget, 0)?
            };
            context.signals.insert(text(name), value);
        }
        context.width = context
            .signals
            .get("width")
            .map(R::number)
            .unwrap_or(context.width);
        context.height = context
            .signals
            .get("height")
            .map(R::number)
            .unwrap_or(context.height);
    }
    if let Some(Value::Array(datasets)) = spec.get("data") {
        budget.items(datasets.len())?;
        for dataset in datasets {
            let name = dataset.get("name").ok_or("Dataset requires a name")?;
            context.active_dataset = text(name);
            let empty_values = matches!(dataset.get("values"), Some(Value::String(value)) if value.is_empty())
                && dataset.get("url").is_none()
                && dataset.get("source").is_none();
            let source_key = format!("{}:{}", context.scope, text(name));
            let previous = {
                let dataflow = context.dataflow.borrow();
                match dataflow.get(&source_key) {
                    Some(node) => {
                        budget.charge(node.source_rows.len())?;
                        Some(node.clone())
                    }
                    None => None,
                }
            };
            let load = dataset
                .get("url")
                .map(|_| {
                    load::State::resolve(
                        dataset,
                        previous.as_ref().and_then(|node| node.load.as_ref()),
                        &source_key,
                        context,
                        budget,
                    )
                })
                .transpose()?;
            let same_load = load.as_ref().is_none_or(|load| {
                previous
                    .as_ref()
                    .and_then(|node| node.load.as_ref())
                    .is_some_and(|old| old.key == load.key)
            });
            let format = if empty_values {
                Value::Null
            } else if let Some(load) = &load {
                load.format.clone().into_value(budget, 0)?
            } else {
                data::resolve(
                    dataset.get("format").unwrap_or(&Value::Null),
                    context,
                    budget,
                    0,
                )?
            };
            let same_format = (load.is_some() && same_load)
                || previous.as_ref().is_none_or(|node| node.format == format);
            let mut source_value = previous
                .as_ref()
                .filter(|node| node.definition == *dataset)
                .and_then(|node| node.source_value.clone());
            let static_source = dataset.get("source").is_none()
                && dataset
                    .get("url")
                    .or_else(|| dataset.get("values"))
                    .is_some_and(|v| v.get("signal").is_none());
            let cached =
                if same_format && same_load && (static_source || dataset.get("values").is_none()) {
                    context
                        .sources
                        .borrow()
                        .get(&source_key)
                        .cloned()
                        .or_else(|| {
                            load.as_ref()
                                .and_then(|_| previous.as_ref().map(|node| node.inputs.clone()))
                        })
                } else {
                    None
                };
            let reading_source = cached.is_none()
                && (dataset.get("values").is_some() || dataset.get("url").is_some());
            let rows = if let Some(rows) = cached {
                rows
            } else if let Some(load) = &load {
                load.read(files, &format, budget)?
            } else if let Some(source) = dataset.get("source") {
                let names = match source {
                    Value::Array(names) => names.clone(),
                    _ => vec![source.clone()],
                };
                if names.len() == 1
                    && let Some(hierarchy) = context.hierarchies.get(&text(&names[0])).cloned()
                {
                    context.hierarchies.insert(text(name), hierarchy);
                }
                let mut rows = Vec::new();
                for name in names {
                    let data = context
                        .data(&text(&name))
                        .ok_or_else(|| format!("Unknown dataset: {}", text(&name)))?;
                    budget.items(rows.len().saturating_add(data.len()))?;
                    budget.charge(data.len())?;
                    rows.extend_from_slice(data);
                }
                rows
            } else if let Some(values) = dataset.get("values") {
                if values.get("signal").is_some() {
                    let values = context.encode(values, &R::Undefined, budget)?;
                    match values {
                        R::String(source) => {
                            data::read_data(&String::from_utf16_lossy(&source), &format, budget)?
                        }
                        R::Array(_) | R::Object(_) | R::Null | R::Undefined => {
                            data::read_runtime(values, &format, budget)?
                        }
                        _ => {
                            return Err(
                                "Dataset values must be an array, object or formatted string"
                                    .into(),
                            );
                        }
                    }
                } else if empty_values {
                    vec![]
                } else if let Value::String(source) = values {
                    data::read_data(&String::from_utf16_lossy(source), &format, budget)?
                } else if format.get("type").is_some_and(|v| text(v) == "topojson") {
                    data::read_values(values.clone(), &format, budget)?
                } else {
                    let value = match &source_value {
                        Some(value) => value.clone(),
                        None => {
                            let value = R::from_value(values, budget, 0)?;
                            source_value = Some(value.clone());
                            value
                        }
                    };
                    data::read_runtime(value, &format, budget)?
                }
            } else {
                vec![]
            };
            budget.items(rows.len())?;
            let mut rows = rows
                .into_iter()
                .map(|row| context.graph.borrow_mut().ingest(row, budget))
                .collect::<Result<Vec<_>, _>>()?;
            budget.charge(rows.len())?;
            let source_rows = if reading_source {
                rows.clone()
            } else if let Some(previous) = &previous {
                budget.charge(previous.source_rows.len())?;
                previous.source_rows.clone()
            } else {
                Vec::new()
            };
            let reloaded = reading_source
                && previous
                    .as_ref()
                    .is_some_and(|node| !same_format || node.source_rows != source_rows);
            if reading_source && let Some(previous) = &previous {
                let prior = {
                    let sources = context.sources.borrow();
                    let rows = sources.get(&source_key).unwrap_or(&previous.inputs);
                    budget.items(rows.len())?;
                    budget.charge(rows.len().saturating_add(previous.source_rows.len()))?;
                    rows.clone()
                };
                if reloaded {
                    budget.items(previous.source_rows.len())?;
                    let removed = previous
                        .source_rows
                        .iter()
                        .filter_map(|row| context.graph.borrow().tuple_id(row))
                        .collect::<BTreeSet<_>>();
                    let mut retained = prior
                        .into_iter()
                        .filter(|row| {
                            context
                                .graph
                                .borrow()
                                .tuple_id(row)
                                .is_none_or(|id| !removed.contains(&id))
                        })
                        .collect::<Vec<_>>();
                    budget.items(retained.len().saturating_add(rows.len()))?;
                    retained.append(&mut rows);
                    rows = retained;
                } else {
                    rows = prior;
                }
            }
            if static_source {
                context
                    .sources
                    .borrow_mut()
                    .insert(source_key.clone(), rows.clone());
            }
            context.datasets.insert(text(name), rows.clone());
            let (signal_names, parameter_names, dataset_names, cacheable) =
                if let Some(previous) = previous.as_ref().filter(|n| n.definition == *dataset) {
                    (
                        previous.signal_names.clone(),
                        previous.parameter_names.clone(),
                        previous.dataset_names.clone(),
                        previous.cacheable,
                    )
                } else {
                    let (mut signals, mut datasets, mut cacheable) =
                        (BTreeSet::new(), BTreeSet::new(), true);
                    let mut parameters = BTreeSet::new();
                    let mut dependencies = |value: &Value| -> Result<(), String> {
                        data_dependencies(
                            value,
                            context,
                            &mut signals,
                            &mut datasets,
                            &mut Some(BTreeSet::new()),
                            &mut cacheable,
                            budget,
                        )?;
                        parameter_dependencies(value, context, &mut parameters, budget)
                    };
                    if empty_values {
                        if let Value::Object(fields) = dataset {
                            for (name, value) in fields {
                                if !name.iter().copied().eq("format".encode_utf16()) {
                                    dependencies(value)?;
                                }
                            }
                        }
                    } else {
                        dependencies(dataset)?;
                    }
                    (signals, parameters, datasets, cacheable)
                };
            let signals = signal_names
                .iter()
                .filter_map(|name| {
                    context
                        .signals
                        .get(name)
                        .cloned()
                        .map(|v| (name.clone(), v))
                })
                .collect::<BTreeMap<_, _>>();
            let revisions = dataset_names
                .iter()
                .map(|name| {
                    (
                        name.clone(),
                        context.revisions.get(name).copied().unwrap_or(0),
                    )
                })
                .collect::<BTreeMap<_, _>>();
            let signal_versions = context.signal_versions(parameter_names.iter());
            let unchanged = previous.as_ref().is_some_and(|n| {
                cacheable
                    && same_format
                    && same_load
                    && !n.dirty
                    && n.definition == *dataset
                    && n.inputs == rows
                    && n.signals == signals
                    && n.signal_versions == signal_versions
                    && n.revisions == revisions
            });
            if unchanged {
                let previous = previous.unwrap();
                context.signals.extend(previous.output_signals);
                if let Some(hierarchy) = previous.hierarchy {
                    context.hierarchies.insert(text(name), hierarchy);
                }
                context.revisions.insert(text(name), previous.revision);
                context.datasets.insert(text(name), previous.output);
            } else {
                let inputs = rows.clone();
                let mut pulse = previous
                    .as_ref()
                    .map(|node| node.pending_pulse.clone())
                    .unwrap_or_default();
                if reloaded {
                    let previous = previous.as_ref().unwrap();
                    budget.charge(source_rows.len().saturating_add(previous.source_rows.len()))?;
                    for row in &source_rows {
                        if let Some(id) = context.graph.borrow().tuple_id(row) {
                            pulse.added.insert(id);
                        }
                    }
                    for row in &previous.source_rows {
                        if let Some(id) = context.graph.borrow().tuple_id(row) {
                            pulse.removed.insert(id);
                        }
                    }
                    pulse.clean |= !previous.source_rows.is_empty();
                }
                if let Some(source) = dataset.get("source") {
                    let sources = match source {
                        Value::Array(sources) => sources.as_slice(),
                        _ => std::slice::from_ref(source),
                    };
                    let dataflow = context.dataflow.borrow();
                    for source in sources {
                        let name = text(source);
                        if previous
                            .as_ref()
                            .is_some_and(|node| node.revisions.get(&name) == revisions.get(&name))
                        {
                            continue;
                        }
                        let mut scope = context.scope.as_str();
                        loop {
                            if let Some(node) = dataflow.get(&format!("{scope}:{name}")) {
                                budget.charge(
                                    node.pulse
                                        .fields
                                        .len()
                                        .saturating_add(node.pulse.modified.len())
                                        .saturating_add(node.pulse.added.len()),
                                )?;
                                pulse.fields.extend(node.pulse.fields.iter().cloned());
                                pulse.modified.extend(node.pulse.modified.iter().copied());
                                pulse.added.extend(node.pulse.added.iter().copied());
                                budget.charge(node.pulse.removed.len())?;
                                pulse.removed.extend(node.pulse.removed.iter().copied());
                                pulse.clean |= node.pulse.clean;
                                break;
                            }
                            let Some((parent, _)) = scope.rsplit_once('/') else {
                                break;
                            };
                            scope = parent;
                        }
                    }
                }
                let transforms = match dataset.get("transform") {
                    Some(Value::Array(ops)) => ops.as_slice(),
                    _ => &[],
                };
                let resume = previous
                    .as_ref()
                    .filter(|node| {
                        node.definition == *dataset
                            && node.inputs == rows
                            && node.signals == signals
                            && node.signal_versions == signal_versions
                    })
                    .and_then(|node| node.pending_force.as_ref())
                    .map(|(_, key)| key.clone());
                let derived = if resume.is_some() {
                    previous.as_ref().unwrap().derived.clone()
                } else if dataset.get("source").is_some() && derives_tuples(transforms) {
                    let prior = previous
                        .as_ref()
                        .map(|node| {
                            node.inputs
                                .iter()
                                .zip(&node.derived)
                                .map(|(source, derived)| {
                                    context
                                        .graph
                                        .borrow_mut()
                                        .stable_id(source, budget)
                                        .map(|id| (id, derived))
                                })
                                .collect::<Result<BTreeMap<_, _>, String>>()
                        })
                        .transpose()?
                        .unwrap_or_default();
                    let mut derived = Vec::with_capacity(rows.len());
                    let mut modified = BTreeSet::new();
                    let mut added = BTreeSet::new();
                    for row in &rows {
                        let source_id = context.graph.borrow_mut().stable_id(row, budget)?;
                        let source_added = context
                            .graph
                            .borrow()
                            .tuple_id(row)
                            .is_some_and(|id| pulse.added.contains(&id));
                        let source_modified = context
                            .graph
                            .borrow()
                            .tuple_id(row)
                            .is_some_and(|id| pulse.modified.contains(&id));
                        let copy = if let Some(R::Object(copy)) =
                            prior.get(&source_id).filter(|_| !source_added)
                        {
                            if source_modified {
                                for (key, value) in row.enumerable_fields(budget)? {
                                    context.graph.borrow_mut().track(&value, budget)?;
                                    let mut fields = copy.borrow_mut();
                                    budget.charge(fields.len() + 1)?;
                                    if let Some((_, field)) =
                                        fields.iter_mut().find(|(name, _)| *name == key)
                                    {
                                        *field = value;
                                    } else {
                                        budget.items(fields.len() + 1)?;
                                        fields.push((key, value));
                                    }
                                }
                            }
                            R::Object(copy.clone())
                        } else {
                            let replacement = row.shallow_copy(budget)?;
                            context.graph.borrow_mut().ingest(replacement, budget)?
                        };
                        if source_modified && let Some(id) = context.graph.borrow().tuple_id(&copy)
                        {
                            modified.insert(id);
                        }
                        if source_added && let Some(id) = context.graph.borrow().tuple_id(&copy) {
                            added.insert(id);
                        }
                        derived.push(copy);
                    }
                    pulse.modified = modified;
                    pulse.added = added;
                    pulse.removed.clear();
                    rows = derived.clone();
                    derived
                } else {
                    Vec::new()
                };
                let previous_revision = previous.as_ref().map(|node| node.revision);
                drop(previous);
                let rows = if let Some(key) = resume {
                    data::force::resume(&key, context, budget, &mut pulse)
                } else {
                    data::transform_with_pulse(rows, transforms, context, budget, &mut pulse)
                }
                .map_err(|error| format!("{error} [data {}]", text(name)))?;
                let output_signals = transforms
                    .iter()
                    .filter_map(|op| op.get("signal"))
                    .map(text)
                    .filter_map(|name| {
                        context
                            .signals
                            .get(&name)
                            .cloned()
                            .map(|value| (name, value))
                    })
                    .collect();
                let revision = previous_revision
                    .unwrap_or_else(|| context.revisions.get(&text(name)).copied().unwrap_or(0))
                    .saturating_add(1);
                context.dataflow.borrow_mut().insert(
                    source_key,
                    DataNode {
                        definition: dataset.clone(),
                        load,
                        source_value,
                        source_rows,
                        format,
                        inputs,
                        derived,
                        signal_names,
                        parameter_names,
                        dataset_names,
                        cacheable,
                        dirty: false,
                        pending_force: None,
                        pending_pulse: data::Pulse::default(),
                        pulse,
                        signals,
                        signal_versions,
                        revisions,
                        output: rows.clone(),
                        output_signals,
                        hierarchy: context.hierarchies.get(&text(name)).cloned(),
                        revision,
                    },
                );
                context.revisions.insert(text(name), revision);
                context.datasets.insert(text(name), rows);
            }
        }
    }
    if let Some(Value::Array(scales)) = spec.get("scales") {
        for spec in scales {
            budget.charge(1)?;
            let name = spec.get("name").ok_or("Scale requires a name")?;
            let key = format!("{}:{}", context.scope, text(name));
            crate::value::work(spec, budget, 0)?;
            let mut signal_names = BTreeSet::new();
            let mut dataset_names = BTreeSet::new();
            let mut scale_names = Some(BTreeSet::new());
            data_dependencies(
                spec,
                context,
                &mut signal_names,
                &mut dataset_names,
                &mut scale_names,
                &mut true,
                budget,
            )?;
            if let Some(range) = spec.get("range")
                && ["width", "height"].contains(&text(range).as_str())
            {
                signal_names.insert(text(range));
            }
            let inputs = signal_names
                .iter()
                .filter_map(|name| {
                    context
                        .signals
                        .get(name)
                        .cloned()
                        .map(|value| (name.clone(), value))
                })
                .collect::<BTreeMap<_, _>>();
            let mut signal_versions = context.signal_versions(inputs.keys());
            // Transform output signals are proxies: touching the proxy without
            // changing its producer does not propagate a new scale parameter.
            if let Some(state) = &context.state {
                let state = state.borrow();
                let dataflow = context.dataflow.borrow();
                for name in inputs.keys() {
                    let mut scope = context.scope.as_str();
                    while !state
                        .signals
                        .get(scope)
                        .is_some_and(|signals| signals.contains_key(name))
                    {
                        let Some((parent, _)) = scope.rsplit_once('/') else {
                            break;
                        };
                        scope = parent;
                    }
                    for (key, node) in dataflow.iter() {
                        budget.charge(key.len() + node.output_signals.len() + 1)?;
                        if key
                            .rsplit_once(':')
                            .is_some_and(|(owner, _)| owner == scope)
                            && node.output_signals.contains_key(name)
                        {
                            signal_versions.remove(name);
                            break;
                        }
                    }
                }
            }
            let revisions = dataset_names
                .into_iter()
                .map(|name| {
                    let revision = context.revisions.get(&name).copied().unwrap_or(0);
                    (name, revision)
                })
                .collect::<BTreeMap<_, _>>();
            let selected = |name: &String| {
                scale_names
                    .as_ref()
                    .is_none_or(|names| names.contains(name))
            };
            let mut input_scales = BTreeMap::new();
            for (name, scale) in context.scales.iter().filter(|(name, _)| selected(name)) {
                budget.charge(name.len() + scale.domain.len() + scale.range.len() + 1)?;
                input_scales.insert(name.clone(), scale.clone());
            }
            let mut projections = BTreeMap::new();
            for (name, projection) in context
                .projections
                .iter()
                .filter(|(name, _)| selected(name))
            {
                budget.charge(name.len() + 1)?;
                projections.insert(name.clone(), projection.clone());
            }
            budget.charge(inputs.len() + revisions.len() + key.len())?;
            let previous = context
                .scale_nodes
                .borrow()
                .get(&key)
                .filter(|node| {
                    node.definition == *spec
                        && node.inputs == inputs
                        && node.signal_versions == signal_versions
                        && node.revisions == revisions
                        && node.scales == input_scales
                        && node.projections == projections
                })
                .map(|node| node.output.clone());
            if let Some(scale) = previous {
                budget.charge(scale.domain.len() + scale.range.len())?;
                context.scales.insert(text(name), scale);
                continue;
            }
            let kind = spec
                .get("type")
                .map(text)
                .unwrap_or_else(|| "linear".into());
            let continuous_domain = matches!(
                kind.as_str(),
                "linear" | "log" | "pow" | "sqrt" | "symlog" | "time" | "utc"
            );
            let mut resolved = spec.clone();
            if let Value::Object(properties) = &mut resolved {
                for (key, value) in properties {
                    if continuous_domain
                        && ["domainMin", "domainMax", "domainMid"]
                            .iter()
                            .any(|name| key.iter().copied().eq(name.encode_utf16()))
                    {
                        continue;
                    }
                    if !["domain", "range"]
                        .iter()
                        .any(|name| key.iter().copied().eq(name.encode_utf16()))
                        && value.get("signal").is_some()
                    {
                        let runtime = context.encode(value, &R::Undefined, budget)?;
                        *value = if key.iter().copied().eq("bins".encode_utf16())
                            && let R::Accessor(accessor) = &runtime
                        {
                            budget.items(3)?;
                            budget.charge(accessor.fields.borrow().len().saturating_mul(3))?;
                            let mut properties = Vec::with_capacity(3);
                            for name in ["start", "stop", "step"] {
                                if let Some(value) = runtime.get(name) {
                                    value.coercion_work(budget)?;
                                    let value = if matches!(value, R::Null | R::Undefined) {
                                        Value::Null
                                    } else {
                                        Value::Number(value.number())
                                    };
                                    properties.push((name.encode_utf16().collect(), value));
                                }
                            }
                            Value::Object(properties)
                        } else if key.iter().copied().eq("domainRaw".encode_utf16())
                            && matches!(
                                kind.as_str(),
                                "linear" | "log" | "pow" | "sqrt" | "symlog" | "time" | "utc"
                            )
                            && let Some(values) = runtime.as_array()
                        {
                            budget.items(values.len())?;
                            budget.charge(values.len().saturating_add(1))?;
                            Value::Array(
                                values
                                    .iter()
                                    .map(|value| {
                                        value.coercion_work(budget)?;
                                        let number = value.number();
                                        let number = if matches!(kind.as_str(), "time" | "utc")
                                            && !matches!(value, R::Date(_))
                                        {
                                            crate::expression::functions::call(
                                                "round",
                                                &[R::Number(number)],
                                                budget,
                                            )?
                                            .number()
                                        } else {
                                            number
                                        };
                                        Ok(Value::Number(number))
                                    })
                                    .collect::<Result<Vec<_>, String>>()?,
                            )
                        } else {
                            runtime.into_value(budget, 0)?
                        };
                    }
                }
            }
            if let Some(Value::Object(properties)) = resolved.get("interpolate").cloned() {
                let values = properties
                    .into_iter()
                    .map(|(key, value)| {
                        context
                            .encode(&value, &R::Undefined, budget)?
                            .into_value(budget, 0)
                            .map(|value| (key, value))
                    })
                    .collect::<Result<Vec<_>, String>>()?;
                set_field(&mut resolved, "interpolate", Value::Object(values))?;
            }
            let numeric =
                !["ordinal", "band", "point", "quantile", "bin-ordinal"].contains(&kind.as_str());
            let extent_name = text(name);
            budget.charge(extent_name.len() + 1)?;
            let extent_name = format!("{}:{extent_name}", extent_name.len());
            let domain = spec
                .get("domain")
                .map(|domain| {
                    domain_values(
                        domain,
                        context,
                        budget,
                        numeric.then_some(extent_name.as_str()),
                    )
                })
                .transpose()?
                .unwrap_or_else(|| {
                    if spec.get("type").map(text).as_deref() == Some("bin-ordinal") {
                        vec![]
                    } else {
                        vec![R::Number(0.), R::Number(1.)]
                    }
                });
            let domain = if spec
                .get("domain")
                .is_some_and(|d| d.get("data").is_some() || d.get("fields").is_some())
                && numeric
            {
                let domain = domain
                    .into_iter()
                    .map(|value| value.into_value(budget, 0))
                    .collect::<Result<Vec<_>, _>>()?;
                let values = domain
                    .iter()
                    .filter(|v| !matches!(v, Value::Null))
                    .map(number)
                    .filter(|n| n.is_finite())
                    .collect::<Vec<_>>();
                if values.is_empty() {
                    vec![R::Number(0.), R::Number(0.)]
                } else {
                    vec![
                        R::Number(values.iter().copied().fold(f64::INFINITY, f64::min)),
                        R::Number(values.iter().copied().fold(f64::NEG_INFINITY, f64::max)),
                    ]
                }
            } else {
                domain
            };
            let domain = match resolved.get("domainRaw") {
                Some(Value::Array(values)) => {
                    budget.items(values.len())?;
                    values
                        .iter()
                        .map(|value| R::from_value(value, budget, 0))
                        .collect::<Result<Vec<_>, _>>()?
                }
                Some(Value::Null) | None => domain,
                _ => return Err("Scale domainRaw must resolve to an array or null".into()),
            };
            let domain = if continuous_domain && domain.len() >= 2 {
                Some(domain)
            } else {
                for name in ["domainMin", "domainMax", "domainMid"] {
                    if continuous_domain && let Some(value) = spec.get(name) {
                        let value = context
                            .encode(value, &R::Undefined, budget)?
                            .into_value(budget, 0)?;
                        set_field(&mut resolved, name, value)?;
                    }
                }
                let values = domain
                    .into_iter()
                    .map(|value| {
                        if continuous_domain {
                            value.coercion_work(budget)?;
                            Ok(Value::Number(value.number()))
                        } else {
                            value.into_value(budget, 0)
                        }
                    })
                    .collect::<Result<Vec<_>, String>>()?;
                set_field(&mut resolved, "domain", Value::Array(values))?;
                None
            };
            let bins_definition = resolved.get("bins").filter(|v| **v != Value::Null).cloned();
            if let Value::Object(properties) = &mut resolved {
                properties.retain(|(key, _)| !key.iter().copied().eq("bins".encode_utf16()));
            }
            if kind == "bin-ordinal"
                && let Some(definition) = &bins_definition
            {
                let Value::Array(mut domain) = resolved.get("domain").unwrap().clone() else {
                    unreachable!()
                };
                if let Some(min) = resolved.get("domainMin")
                    && let Some(first) = domain.first_mut()
                {
                    *first = min.clone();
                }
                if let Some(max) = resolved.get("domainMax")
                    && let Some(last) = domain.last_mut()
                {
                    *last = max.clone();
                }
                let bins = scale_bins(definition, &domain, context, budget)?;
                if spec.get("domain").is_none()
                    && !matches!(resolved.get("domainRaw"), Some(Value::Array(_)))
                {
                    set_field(&mut resolved, "domain", Value::Array(bins.clone()))?;
                }
                set_field(&mut resolved, "bins", Value::Array(bins))?;
            }
            let mut continuous_scheme = false;
            let mut scheme_count = None;
            let mut range_definition = spec.get("range").cloned().unwrap_or(Value::Null);
            if let Value::String(_) = range_definition {
                let name = text(&range_definition);
                let scheme = match name.as_str() {
                    "ramp" | "ordinal" => Some("blues"),
                    "heatmap" => Some("yellowgreenblue"),
                    "diverging" => Some("blueorange"),
                    _ => None,
                };
                if let Some(scheme) = scheme {
                    range_definition = crate::value::object([("scheme".into(), string(scheme))]);
                    if name == "diverging" {
                        set_field(
                            &mut range_definition,
                            "extent",
                            Value::Array(vec![Value::Number(1.), Value::Number(0.)]),
                        )?;
                    }
                }
            }
            let mut range = match (range_definition != Value::Null).then_some(&range_definition) {
                Some(value) if value.get("signal").is_some_and(crate::value::truthy) => {
                    match context
                        .evaluate(&text(value.get("signal").unwrap()), &R::Undefined, budget)?
                        .into_value(budget, 0)?
                    {
                        Value::Array(values) => values,
                        _ => return Err("Invalid scale range".into()),
                    }
                }
                Some(Value::String(v)) => match String::from_utf16_lossy(v).as_str() {
                    "width" => vec![Value::Number(0.), Value::Number(context.width)],
                    "height" if ["band", "point", "ordinal"].contains(&kind.as_str()) => {
                        vec![Value::Number(0.), Value::Number(context.height)]
                    }
                    "height" => vec![Value::Number(context.height), Value::Number(0.)],
                    "category" => category(),
                    "symbol" => [
                        "circle",
                        "square",
                        "cross",
                        "diamond",
                        "triangle-up",
                        "triangle-down",
                    ]
                    .iter()
                    .map(|s| string(s))
                    .collect(),
                    "ramp" => ["#f7fbff", "#08306b"].iter().map(|s| string(s)).collect(),
                    other => return Err(format!("Unknown named scale range: {other}")),
                },
                Some(value) if value.get("scheme").is_some() => {
                    let definition = value.get("scheme").unwrap();
                    let scheme = if matches!(definition, Value::Array(_)) {
                        definition.clone()
                    } else {
                        context
                            .encode(definition, &R::Undefined, budget)
                            .and_then(|value| value.into_value(budget, 0))?
                    };
                    let (colors, continuous) = match &scheme {
                        Value::Array(colors) => (colors.clone(), true),
                        _ => crate::palette::lookup(&text(&scheme))?,
                    };
                    set_field(&mut resolved, "scheme", scheme)?;
                    continuous_scheme = continuous;
                    let extent = if let Some(extent) = value.get("extent") {
                        if let Value::Array(values) = extent {
                            Value::Array(
                                values
                                    .iter()
                                    .map(|v| {
                                        context
                                            .encode(v, &R::Undefined, budget)
                                            .and_then(|value| value.into_value(budget, 0))
                                    })
                                    .collect::<Result<_, _>>()?,
                            )
                        } else {
                            context
                                .encode(extent, &R::Undefined, budget)
                                .and_then(|value| value.into_value(budget, 0))?
                        }
                    } else {
                        Value::Array(vec![Value::Number(0.), Value::Number(1.)])
                    };
                    set_field(&mut resolved, "schemeExtent", extent)?;
                    if continuous
                        && [
                            "ordinal",
                            "band",
                            "point",
                            "quantile",
                            "quantize",
                            "threshold",
                            "bin-ordinal",
                        ]
                        .contains(&kind.as_str())
                    {
                        let domain_count = match resolved.get("domain") {
                            Some(Value::Array(values)) => values
                                .iter()
                                .map(mcp_protocol_rust::json::stringify)
                                .collect::<BTreeSet<_>>()
                                .len(),
                            _ => 0,
                        };
                        let count = if kind == "threshold" {
                            domain_count + 1
                        } else if kind == "bin-ordinal" {
                            domain_count.saturating_sub(1)
                        } else {
                            value
                                .get("count")
                                .map(|v| {
                                    context
                                        .encode(v, &R::Undefined, budget)
                                        .and_then(|value| value.into_value(budget, 0))
                                        .map(|v| number(&v))
                                })
                                .transpose()?
                                .unwrap_or(if ["quantile", "quantize"].contains(&kind.as_str()) {
                                    5.
                                } else {
                                    domain_count as f64
                                }) as usize
                        };
                        scheme_count = Some(count);
                        colors
                    } else if kind == "bin-ordinal" {
                        let count = match resolved.get("domain") {
                            Some(Value::Array(values)) => values.len().saturating_sub(1),
                            _ => 0,
                        };
                        colors.into_iter().take(count).collect()
                    } else {
                        colors
                    }
                }
                Some(value) if value.get("step").is_some() => {
                    let step = number(
                        &context
                            .encode(value.get("step").unwrap(), &R::Undefined, budget)
                            .and_then(|value| value.into_value(budget, 0))?,
                    );
                    let count = if let Some(domain) = &domain {
                        budget.items(domain.len())?;
                        let mut values = BTreeSet::new();
                        for value in domain {
                            value.coercion_work(budget)?;
                            let value = Value::Number(value.number());
                            crate::value::work(&value, budget, 0)?;
                            let key = mcp_protocol_rust::json::stringify(&value);
                            budget
                                .charge(values.len().saturating_mul(key.len().saturating_add(1)))?;
                            values.insert(key);
                        }
                        values.len()
                    } else {
                        resolved
                            .get("domain")
                            .and_then(|v| {
                                if let Value::Array(v) = v {
                                    Some(
                                        v.iter()
                                            .map(mcp_protocol_rust::json::stringify)
                                            .collect::<BTreeSet<_>>()
                                            .len(),
                                    )
                                } else {
                                    None
                                }
                            })
                            .unwrap_or(0)
                    };
                    let padding = resolved.get("padding").map(number).unwrap_or(0.);
                    let inner = if kind == "point" {
                        1.
                    } else {
                        resolved
                            .get("paddingInner")
                            .map(number)
                            .unwrap_or(padding)
                    };
                    let outer = resolved.get("paddingOuter").map(number).unwrap_or(padding);
                    vec![
                        Value::Number(0.),
                        Value::Number(step * (count as f64 - inner + 2. * outer).max(1.)),
                    ]
                }
                Some(value) if value.get("data").is_some() => {
                    domain_values(value, context, budget, None)?
                        .into_iter()
                        .map(|value| value.into_value(budget, 0))
                        .collect::<Result<Vec<_>, _>>()?
                }
                Some(Value::Array(values)) => {
                    let literal = |value: &Value, budget: &mut Budget| {
                        budget.charge(1)?;
                        if matches!(value, Value::Object(_) | Value::Array(_)) {
                            if value.get("signal").is_some_and(crate::value::truthy) {
                                return Err("Signals nested in literal scale range arrays are not supported; use a signal for the whole range".into());
                            }
                            return Err(format!(
                                "Unsupported object: {}",
                                mcp_protocol_rust::json::stringify(value)
                            ));
                        }
                        R::from_value(value, budget, 0)?.into_value(budget, 0)
                    };
                    budget.items(values.len())?;
                    budget.charge(values.len())?;
                    values
                        .iter()
                        .map(|value| {
                            if let Some(signal) =
                                value.get("signal").filter(|v| crate::value::truthy(v))
                            {
                                context
                                    .evaluate(&text(signal), &R::Undefined, budget)?
                                    .into_value(budget, 0)
                            } else if let Value::Array(values) = value {
                                budget.items(values.len())?;
                                budget.charge(values.len())?;
                                values
                                    .iter()
                                    .map(|value| literal(value, budget))
                                    .collect::<Result<Vec<_>, _>>()
                                    .map(Value::Array)
                            } else {
                                literal(value, budget)
                            }
                        })
                        .collect::<Result<_, _>>()?
                }
                Some(value) => match context
                    .encode(value, &R::Undefined, budget)
                    .and_then(|value| value.into_value(budget, 0))?
                {
                    Value::Array(v) => v,
                    _ => return Err("Invalid scale range".into()),
                },
                None => vec![Value::Number(0.), Value::Number(1.)],
            };
            let mut bounds = [R::Undefined, R::Undefined, R::Undefined];
            if domain.is_some() && !matches!(resolved.get("domainRaw"), Some(Value::Array(_))) {
                for (name, value) in ["domainMin", "domainMax", "domainMid"]
                    .into_iter()
                    .zip(&mut bounds)
                {
                    if let Some(definition) = spec.get(name) {
                        *value = context.encode(definition, &R::Undefined, budget)?;
                    }
                }
            }
            if matches!(kind.as_str(), "time" | "utc") && resolved.get("scheme").is_some() {
                scheme_count = domain.as_ref().map(|domain| {
                    domain
                        .len()
                        .saturating_add(usize::from(!matches!(bounds[2], R::Null | R::Undefined)))
                });
            }
            if let Some(count) = scheme_count {
                if continuous_scheme {
                    budget.items(count)?;
                    budget.charge(count)?;
                    let mut sampler_spec = crate::value::object([
                        (
                            "domain".into(),
                            Value::Array(vec![Value::Number(0.), Value::Number(1.)]),
                        ),
                        ("range".into(), Value::Array(range)),
                        ("scheme".into(), resolved.get("scheme").unwrap().clone()),
                        (
                            "schemeExtent".into(),
                            resolved.get("schemeExtent").unwrap().clone(),
                        ),
                    ]);
                    if let Some(interpolate) = resolved.get("interpolate") {
                        set_field(&mut sampler_spec, "interpolate", interpolate.clone())?;
                    }
                    let sampler = Scale::new(&sampler_spec)?;
                    range = (0..count)
                        .map(|i| {
                            sampler
                                .map(&R::Number((i + 1) as f64 / (count + 1) as f64), budget)?
                                .into_value(budget, 0)
                        })
                        .collect::<Result<Vec<_>, _>>()?;
                } else {
                    range.truncate(count);
                }
            }
            if let Some(mut domain) = domain {
                if !matches!(resolved.get("domainRaw"), Some(Value::Array(_))) {
                    let [min, max, mid] = bounds;
                    let has_mid = !matches!(mid, R::Null | R::Undefined);
                    let domain_len = domain.len().saturating_add(usize::from(has_mid));
                    let interpolating = !matches!(kind.as_str(), "time" | "utc")
                        && (domain_len == 2 || domain_len == 3)
                        && (resolved.get("scheme").is_some()
                            || range.iter().all(|v| matches!(v, Value::String(_))));
                    let last = domain.len() - 1;
                    if resolved.get("zero") == Some(&Value::Bool(true))
                        || resolved.get("zero").is_none()
                            && matches!(kind.as_str(), "linear" | "pow" | "sqrt")
                            && !interpolating
                    {
                        for (index, op) in [(0, ">"), (last, "<")] {
                            budget.charge(
                                1 + if let R::String(v) = &domain[index] {
                                    v.len()
                                } else {
                                    0
                                },
                            )?;
                            if crate::expression::binary(
                                op,
                                domain[index].clone(),
                                R::Number(0.),
                                budget,
                            )?
                            .truthy()
                            {
                                domain[index] = R::Number(0.);
                            }
                        }
                    }
                    if !matches!(min, R::Null | R::Undefined) {
                        domain[0] = min;
                    }
                    if !matches!(max, R::Null | R::Undefined) {
                        domain[last] = max;
                    }
                    if has_mid {
                        let mut index = last;
                        for (endpoint, op, insertion) in [(last, ">", last + 1), (0, "<", 0)] {
                            for value in [&mid, &domain[endpoint]] {
                                budget.charge(
                                    1 + if let R::String(v) = value { v.len() } else { 0 },
                                )?;
                            }
                            if crate::expression::binary(
                                op,
                                mid.clone(),
                                domain[endpoint].clone(),
                                budget,
                            )?
                            .truthy()
                            {
                                index = insertion;
                                break;
                            }
                        }
                        budget.items(domain_len)?;
                        budget.charge(domain.len().saturating_sub(index).saturating_add(1))?;
                        domain.insert(index, mid);
                    }
                    if let Value::Object(properties) = &mut resolved {
                        properties.retain(|(key, _)| {
                            !["domainMin", "domainMax", "domainMid"]
                                .iter()
                                .any(|name| key.iter().copied().eq(name.encode_utf16()))
                        });
                    }
                    set_field(&mut resolved, "zero", Value::Bool(false))?;
                }
                budget.items(domain.len())?;
                budget.charge(domain.len())?;
                let values = domain
                    .into_iter()
                    .map(|value| {
                        value.coercion_work(budget)?;
                        let number = value.number();
                        let number = if matches!(kind.as_str(), "time" | "utc")
                            && !matches!(resolved.get("domainRaw"), Some(Value::Array(_)))
                            && !matches!(value, R::Date(_))
                        {
                            crate::expression::functions::call(
                                "round",
                                &[R::Number(number)],
                                budget,
                            )?
                            .number()
                        } else {
                            number
                        };
                        Ok(Value::Number(number))
                    })
                    .collect::<Result<Vec<_>, String>>()?;
                set_field(&mut resolved, "domain", Value::Array(values))?;
            }
            set_field(&mut resolved, "range", Value::Array(range))?;
            let mut scale = Scale::new(&resolved)?;
            if kind != "bin-ordinal"
                && let Some(definition) = &bins_definition
            {
                scale.bins = Some(scale_bins(definition, &scale.domain, context, budget)?);
            }
            let nodes = context.scale_nodes.borrow();
            budget.items(nodes.len() + usize::from(!nodes.contains_key(&key)))?;
            scale.generation = nodes
                .get(&key)
                .map_or(0, |node| node.output.generation)
                .checked_add(1)
                .ok_or("Vega scale generation limit exceeded")?;
            drop(nodes);
            context.scale_nodes.borrow_mut().insert(
                key,
                ScaleNode {
                    definition: spec.clone(),
                    inputs,
                    signal_versions,
                    revisions,
                    scales: input_scales,
                    projections,
                    output: scale.clone(),
                },
            );
            context.scales.insert(text(name), scale);
        }
    }
    Ok(())
}

impl RenderContext {
    pub fn resized(
        &self,
        spec: &Value,
        width: f64,
        height: f64,
        budget: &mut Budget,
    ) -> Result<Self, String> {
        let mut context = self.clone();
        context.width = width;
        context.height = height;
        context.signals.insert("width".into(), R::Number(width));
        context.signals.insert("height".into(), R::Number(height));
        let mut definition = crate::value::object([]);
        if let Some(Value::Array(signals)) = spec.get("signals") {
            let signals = signals
                .iter()
                .filter(|signal| {
                    signal
                        .get("name")
                        .is_none_or(|name| !["width", "height"].contains(&text(name).as_str()))
                })
                .cloned()
                .collect();
            set_field(&mut definition, "signals", Value::Array(signals))?;
        }
        if let Some(scales) = spec.get("scales") {
            set_field(&mut definition, "scales", scales.clone())?;
        }
        initialize(&mut context, &definition, &BTreeMap::new(), budget)?;
        Ok(context)
    }
    pub fn scoped(
        &self,
        group: &Value,
        parent: &R,
        width: f64,
        height: f64,
        scope: &str,
        budget: &mut Budget,
    ) -> Result<Self, String> {
        let mut context = self.clone();
        context.width = width;
        context.height = height;
        context.scope = scope.into();
        context.signals.insert("parent".into(), parent.clone());
        let files = context.resources.clone();
        initialize(&mut context, group, &files.borrow(), budget)?;
        Ok(context)
    }
}

pub fn domain_values(
    domain: &Value,
    context: &RenderContext,
    budget: &mut Budget,
    numeric: Option<&str>,
) -> Result<Vec<R>, String> {
    budget.charge(1)?;
    if let Value::Array(values) = domain {
        budget.items(values.len())?;
        budget.charge(values.len())?;
        return values
            .iter()
            .map(|v| context.encode(v, &R::Undefined, budget))
            .collect();
    }
    if domain.get("signal").is_some() {
        return match context.encode(domain, &R::Undefined, budget)? {
            R::Array(values) => {
                let values = values.borrow();
                budget.items(values.values.len())?;
                for value in &values.values {
                    budget.charge(
                        1 + if let R::String(value) = value {
                            value.len()
                        } else {
                            0
                        },
                    )?;
                }
                Ok(values.values.clone())
            }
            _ => Err("Scale domain signal must return an array".into()),
        };
    }
    if let Some(Value::Array(fields)) = domain.get("fields") {
        let mut all = Vec::new();
        for (index, f) in fields.iter().enumerate() {
            if f.get("signal").is_some() {
                match context.encode(f, &R::Undefined, budget)? {
                    R::Array(values) => {
                        let values = values.borrow();
                        budget.items(all.len().saturating_add(values.values.len()))?;
                        for value in &values.values {
                            budget.charge(
                                1 + if let R::String(value) = value {
                                    value.len()
                                } else {
                                    0
                                },
                            )?;
                        }
                        all.extend(values.values.iter().cloned());
                    }
                    value => {
                        budget.items(all.len().saturating_add(1))?;
                        budget.charge(1)?;
                        all.push(value);
                    }
                }
                continue;
            }
            let reference = if matches!(f, Value::String(_)) {
                let mut value = domain.clone();
                set_field(&mut value, "field", f.clone())?;
                if let Value::Object(ref mut p) = value {
                    p.retain(|(k, _)| !k.iter().copied().eq("fields".encode_utf16()));
                }
                value
            } else {
                f.clone()
            };
            if let Some(name) = numeric {
                budget.charge(name.len() + 1)?;
            }
            let producer = numeric.map(|name| format!("{name}/{index}"));
            let values = domain_values(&reference, context, budget, producer.as_deref())?;
            budget.items(all.len().saturating_add(values.len()))?;
            all.extend(values);
        }
        if domain.get("sort").is_some_and(|v| *v != Value::Bool(false)) {
            budget.charge(
                all.len()
                    .saturating_mul((all.len() + 1).ilog2() as usize + 1),
            )?;
            budget.items(all.len())?;
            let mut ranked = all
                .into_iter()
                .map(|value| {
                    value.coercion_work(budget)?;
                    let key = value.clone().into_value(budget, 0)?;
                    Ok((value, key))
                })
                .collect::<Result<Vec<_>, String>>()?;
            let mut failure = None;
            ranked.sort_by(|a, b| {
                if failure.is_some() {
                    return std::cmp::Ordering::Equal;
                }
                compare_domain(&a.1, &b.1, budget).unwrap_or_else(|error| {
                    failure = Some(error);
                    std::cmp::Ordering::Equal
                })
            });
            if let Some(error) = failure {
                return Err(error);
            }
            all = ranked.into_iter().map(|(value, _)| value).collect();
            if domain
                .get("sort")
                .and_then(|sort| sort.get("order"))
                .is_some_and(|v| text(v) == "descending")
            {
                all.reverse();
            }
        }
        return Ok(all);
    }
    let data = domain
        .get("data")
        .ok_or("Scale domain requires data or values")?;
    let data = text(data);
    let rows = context
        .data(&data)
        .ok_or_else(|| format!("Unknown dataset: {data}"))?;
    let key = domain
        .get("field")
        .map(|value| {
            if value.get("signal").is_some() {
                context
                    .encode(value, &R::Undefined, budget)
                    .map(|v| v.text())
            } else {
                Ok(text(value))
            }
        })
        .transpose()?
        .unwrap_or_default();
    let mut values = Vec::new();
    let mut extent = crate::diagnostics::Extent::default();
    for row in rows {
        budget.charge(1)?;
        budget.items(values.len().saturating_add(1))?;
        let value = if key.is_empty() {
            if let R::String(value) = row {
                budget.charge(value.len())?;
            }
            row.clone()
        } else {
            row.field(&key)
        };
        if numeric.is_some() {
            value.coercion_work(budget)?;
            extent.add(&value);
        }
        values.push(value);
    }
    if numeric.is_some() {
        let dynamic = domain
            .get("field")
            .is_some_and(|field| field.get("signal").is_some());
        extent.finish(
            &key,
            Some(&data),
            numeric.filter(|_| dynamic),
            context,
            budget,
        )?;
    }
    if let Some(sort) = domain.get("sort").filter(|v| **v != Value::Bool(false)) {
        let mut sort = sort.clone();
        for parameter in ["order", "field", "op"] {
            budget.charge(1)?;
            if let Some(value) = sort
                .get(parameter)
                .filter(|value| value.get("signal").is_some())
            {
                let resolved = context
                    .encode(value, &R::Undefined, budget)?
                    .into_value(budget, 0)?;
                set_field(&mut sort, parameter, resolved)?;
            }
        }
        let descending = sort.get("order").is_some_and(|v| text(v) == "descending");
        if matches!(sort, Value::Object(_)) && sort.get("op").is_some() {
            let mut groups: BTreeMap<String, (R, Vec<usize>)> = BTreeMap::new();
            let mut order = Vec::new();
            for (index, value) in values.iter().enumerate() {
                value.coercion_work(budget)?;
                let encoded = value.clone().into_value(budget, 0)?;
                crate::value::work(&encoded, budget, 0)?;
                let key = mcp_protocol_rust::json::stringify(&encoded);
                budget.charge(key.len().saturating_mul(2).saturating_add(1))?;
                if !groups.contains_key(&key) {
                    budget.items(groups.len().saturating_add(1))?;
                    order.push(key.clone());
                }
                let group = groups.entry(key).or_insert_with(|| (value.clone(), vec![]));
                budget.items(group.1.len().saturating_add(1))?;
                group.1.push(index);
            }
            let field = sort.get("field").map(text);
            let op = sort.get("op").map(text).unwrap_or_else(|| "count".into());
            let mut ranked = Vec::new();
            budget.items(order.len())?;
            budget.charge(order.len())?;
            for key in order {
                let (value, indices) = groups.remove(&key).unwrap();
                ranked.push((
                    value,
                    data::aggregate::value(rows, &indices, &op, field.as_deref(), budget)?
                        .into_value(budget, 0)?,
                ));
            }
            budget.charge(
                ranked
                    .len()
                    .saturating_mul((ranked.len() + 1).ilog2() as usize + 1),
            )?;
            let mut failure = None;
            ranked.sort_by(|a, b| {
                if failure.is_some() {
                    return std::cmp::Ordering::Equal;
                }
                let cmp = compare_domain(&a.1, &b.1, budget).unwrap_or_else(|error| {
                    failure = Some(error);
                    std::cmp::Ordering::Equal
                });
                if descending { cmp.reverse() } else { cmp }
            });
            if let Some(error) = failure {
                return Err(error);
            }
            values = ranked.into_iter().map(|(value, _)| value).collect();
        } else {
            budget.charge(
                values
                    .len()
                    .saturating_mul((values.len() + 1).ilog2() as usize + 1),
            )?;
            budget.items(values.len())?;
            let mut ranked = values
                .into_iter()
                .map(|value| {
                    value.coercion_work(budget)?;
                    let key = value.clone().into_value(budget, 0)?;
                    Ok((value, key))
                })
                .collect::<Result<Vec<_>, String>>()?;
            let mut failure = None;
            ranked.sort_by(|a, b| {
                if failure.is_some() {
                    return std::cmp::Ordering::Equal;
                }
                let cmp = compare_domain(&a.1, &b.1, budget).unwrap_or_else(|error| {
                    failure = Some(error);
                    std::cmp::Ordering::Equal
                });
                if descending { cmp.reverse() } else { cmp }
            });
            if let Some(error) = failure {
                return Err(error);
            }
            values = ranked.into_iter().map(|(value, _)| value).collect();
        }
    }
    Ok(values)
}

fn compare_domain(a: &Value, b: &Value, budget: &mut Budget) -> Result<std::cmp::Ordering, String> {
    budget.charge(1)?;
    Ok(match (a, b) {
        (Value::Null, Value::Null) => std::cmp::Ordering::Equal,
        (Value::Null, _) => std::cmp::Ordering::Less,
        (_, Value::Null) => std::cmp::Ordering::Greater,
        (Value::String(a), Value::String(b)) => {
            budget.charge(a.len().min(b.len()))?;
            a.cmp(b)
        }
        _ => {
            for value in [a, b] {
                if matches!(value, Value::String(_) | Value::Array(_)) {
                    crate::value::work(value, budget, 0)?;
                } else {
                    budget.charge(1)?;
                }
            }
            number(a)
                .partial_cmp(&number(b))
                .unwrap_or(std::cmp::Ordering::Equal)
        }
    })
}

fn category() -> Vec<Value> {
    [
        "#4c78a8", "#f58518", "#e45756", "#72b7b2", "#54a24b", "#eeca3b", "#b279a2", "#ff9da6",
        "#9d755d", "#bab0ac",
    ]
    .iter()
    .map(|s| string(s))
    .collect()
}

pub fn merge_config(target: &mut Value, defaults: &Value) {
    if let (Value::Object(target), Value::Object(defaults)) = (target, defaults) {
        for (key, value) in defaults {
            if let Some((_, existing)) = target.iter_mut().find(|(k, _)| k == key) {
                merge_config(existing, value);
            } else {
                target.push((key.clone(), value.clone()));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn parse(s: &str) -> Value {
        mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap()
    }
    #[test]
    fn config_signals_are_root_defaults_with_normal_dependencies_and_events() {
        let spec = parse(
            r#"{"width":40,"config":{"signals":[{"name":"baseFontSize","value":14,"on":[{"events":"click","update":"baseFontSize+1"}]},{"name":"double","update":"baseFontSize*2"},{"name":"width","value":900},{"name":"override","value":999,"on":[{"events":"click","update":"999"}]}]},"signals":[{"name":"override","value":2},{"name":"seen","update":"double+override"}]}"#,
        );
        let mut budget = Budget::new(100000, 10000);
        let mut context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        assert_eq!(context.signals["seen"], R::Number(30.));
        assert_eq!(context.signals["width"], R::Number(40.));
        assert_eq!(
            context.state.as_ref().unwrap().borrow().signals["$"]["baseFontSize"],
            R::Number(14.)
        );
        context.state.as_ref().unwrap().borrow_mut().event =
            R::object([("type".into(), R::string("click"))]);
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .processed
            .clear();
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_eq!(context.signals["baseFontSize"], R::Number(15.));
        assert_eq!(context.signals["override"], R::Number(2.));
        assert_eq!(context.signals["seen"], R::Number(32.));
        let group = parse(
            r#"{"signals":[{"name":"baseFontSize","value":3},{"name":"local","update":"baseFontSize"}]}"#,
        );
        let child = context
            .scoped(&group, &R::Null, 10., 10., "$/child", &mut budget)
            .unwrap();
        assert_eq!(child.signals["local"], R::Number(3.));
        assert_eq!(context.signals["baseFontSize"], R::Number(15.));
    }
    #[test]
    fn static_views_do_not_fire_signal_event_streams_during_initialization() {
        let spec = parse(
            r#"{"signals":[{"name":"clear","value":true},{"name":"brush","value":0,"on":[{"events":{"signal":"clear"},"update":"[0,0]"}]}]}"#,
        );
        let mut budget = Budget::new(10000, 1000);
        let context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        assert_eq!(
            context.signals["brush"]
                .clone()
                .into_value(&mut budget, 0)
                .unwrap(),
            parse("0")
        );
    }
    #[test]
    fn derived_modifying_data_isolates_tuples_and_retains_nested_aliases() {
        let spec = parse(
            r#"{"signals":[{"name":"amount","value":1}],"data":[{"name":"base","values":[{"x":1,"nested":{"n":2}}]},{"name":"derived","source":"base","transform":[{"type":"formula","expr":"datum.x + amount","as":"x"}]},{"name":"filtered","source":"base","transform":[{"type":"filter","expr":"true"}]}]}"#,
        );
        let mut budget = Budget::new(100000, 1000);
        let mut context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let base = context.datasets["base"][0].clone();
        let derived = context.datasets["derived"][0].clone();
        assert_eq!(base.field("x"), R::Number(1.));
        assert_eq!(derived.field("x"), R::Number(2.));
        assert_ne!(base, derived);
        assert_eq!(base.field("nested"), derived.field("nested"));
        assert_eq!(base, context.datasets["filtered"][0]);
        context.signals.insert("amount".into(), R::Number(2.));
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signals
            .get_mut("$")
            .unwrap()
            .insert("amount".into(), R::Number(2.));
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_eq!(derived, context.datasets["derived"][0]);
        assert_eq!(derived.field("x"), R::Number(4.));
        assert_eq!(base.field("x"), R::Number(1.));
    }
    #[test]
    fn derived_array_tuples_keep_identity_when_transform_inputs_change() {
        let spec = parse(
            r#"{"signals":[{"name":"amount","value":1}],"data":[{"name":"base","values":[[1,{"n":2}]]},{"name":"derived","source":"base","transform":[{"type":"formula","expr":"datum[0] + amount","as":"x"}]}]}"#,
        );
        let mut budget = Budget::new(100000, 1000);
        let mut context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let base = context.datasets["base"][0].clone();
        let derived = context.datasets["derived"][0].clone();
        let tuple_id = context.graph.borrow().tuple_id(&derived).unwrap();
        assert!(matches!(base, R::Array(_)));
        assert!(matches!(derived, R::Object(_)));
        assert_eq!(derived.field("x"), R::Number(2.));
        assert_eq!(derived.field("1"), base.field("1"));
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signals
            .get_mut("$")
            .unwrap()
            .insert("amount".into(), R::Number(2.));
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_eq!(derived, context.datasets["derived"][0]);
        assert_eq!(context.graph.borrow().tuple_id(&derived), Some(tuple_id));
        assert_eq!(derived.field("x"), R::Number(3.));
        assert_eq!(derived.field("1"), base.field("1"));
        assert_eq!(base.field("x"), R::Undefined);
    }
    #[test]
    fn equal_value_data_modifications_reach_downstream_aggregates() {
        let spec = parse(
            r#"{"signals":[{"name":"go","value":0}],"data":[
          {"name":"base","values":[{"x":2}],"on":[{"trigger":"go","modify":"data('base')[0]","values":"{x:go === 1 ? 2 : 3}"}]},
          {"name":"pass","source":"base","transform":[{"type":"filter","expr":"true"}]},
          {"name":"sum","source":"pass","transform":[{"type":"aggregate","fields":["x"],"ops":["sum"],"as":["sum"]}]},
          {"name":"count","source":"pass","transform":[{"type":"aggregate","ops":["count"],"as":["count"]}]}
        ]}"#,
        );
        let mut budget = Budget::new(100000, 1000);
        let mut context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let old = context.datasets["sum"][0].clone();
        let count = context.datasets["count"][0].clone();
        let id = context.graph.borrow().tuple_id(&old);
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signals
            .get_mut("$")
            .unwrap()
            .insert("go".into(), R::Number(1.));
        refresh(&mut context, &spec, &mut budget).unwrap();
        let current = context.datasets["sum"][0].clone();
        assert_ne!(old, current);
        assert_eq!(context.graph.borrow().tuple_id(&current), id);
        assert_eq!(current.field("sum"), R::Number(2.));
        assert_eq!(context.datasets["count"][0], count);
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signals
            .get_mut("$")
            .unwrap()
            .insert("go".into(), R::Number(2.));
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_ne!(current, context.datasets["sum"][0]);
        assert_eq!(
            context.graph.borrow().tuple_id(&context.datasets["sum"][0]),
            id
        );
        assert_eq!(context.datasets["sum"][0].field("sum"), R::Number(3.));
    }
    #[test]
    fn explicit_removal_cleans_retained_aggregate_groups() {
        let spec = parse(
            r#"{"signals":[{"name":"go","value":0}],"data":[
          {"name":"base","values":[{"g":"a","x":2}],"on":[{"trigger":"go === 1","remove":"true"},{"trigger":"go === 2","insert":"{g:'a',x:2}"}]},
          {"name":"agg","source":"base","transform":[{"type":"aggregate","groupby":["g"],"fields":["x"],"ops":["sum"],"as":["sum"]}]}
        ]}"#,
        );
        let mut budget = Budget::new(100000, 1000);
        let mut context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let old = context.datasets["agg"][0].clone();
        let id = context.graph.borrow().tuple_id(&old);
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signals
            .get_mut("$")
            .unwrap()
            .insert("go".into(), R::Number(1.));
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert!(context.datasets["agg"].is_empty());
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signals
            .get_mut("$")
            .unwrap()
            .insert("go".into(), R::Number(2.));
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_ne!(old, context.datasets["agg"][0]);
        assert_ne!(
            id,
            context.graph.borrow().tuple_id(&context.datasets["agg"][0])
        );
    }
    #[test]
    fn derived_tuples_only_merge_source_fields_for_source_modifications() {
        for values in [r#"[{"x":1}]"#, r#"[{"x":1,"n":99}]"#] {
            let spec = parse(&format!(
                r#"{{"signals":[{{"name":"amount","value":1}},{{"name":"change","value":false}}],"data":[
              {{"name":"base","values":{values},"on":[{{"trigger":"change","modify":"data('base')[0]","values":"{{x:3}}"}}]}},
              {{"name":"derived","source":"base","transform":[{{"type":"formula","expr":"amount","as":"n","initonly":true}}]}}
            ]}}"#
            ));
            let mut budget = Budget::new(100000, 1000);
            let mut context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
            let row = context.datasets["derived"][0].clone();
            assert_eq!(row.field("n"), R::Number(1.));
            context
                .state
                .as_ref()
                .unwrap()
                .borrow_mut()
                .signals
                .get_mut("$")
                .unwrap()
                .insert("amount".into(), R::Number(2.));
            refresh(&mut context, &spec, &mut budget).unwrap();
            assert_eq!(context.datasets["derived"][0], row);
            assert_eq!(row.field("n"), R::Number(1.));
            context
                .state
                .as_ref()
                .unwrap()
                .borrow_mut()
                .signals
                .get_mut("$")
                .unwrap()
                .insert("change".into(), R::Bool(true));
            refresh(&mut context, &spec, &mut budget).unwrap();
            assert_eq!(context.datasets["derived"][0], row);
            assert_eq!(row.field("x"), R::Number(3.));
            assert_eq!(
                row.field("n"),
                R::Number(if values.contains("99") { 99. } else { 1. })
            );
        }
    }
    #[test]
    fn aggregate_replacement_allocates_a_new_derived_tuple() {
        let spec = parse(
            r#"{"signals":[{"name":"go","value":false}],"data":[
          {"name":"base","values":[{"x":2}],"on":[{"trigger":"go","modify":"data('base')[0]","values":"{x:2}"}]},
          {"name":"agg","source":"base","transform":[{"type":"aggregate","fields":["x"],"ops":["sum"],"as":["sum"]}]},
          {"name":"derived","source":"agg","transform":[{"type":"formula","expr":"datum.sum","as":"copy"}]}
        ]}"#,
        );
        let mut budget = Budget::new(100000, 1000);
        let mut context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let old = context.datasets["derived"][0].clone();
        let id = context.graph.borrow().tuple_id(&old);
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signals
            .get_mut("$")
            .unwrap()
            .insert("go".into(), R::Bool(true));
        refresh(&mut context, &spec, &mut budget).unwrap();
        let current = &context.datasets["derived"][0];
        assert_ne!(old, *current);
        assert_ne!(id, context.graph.borrow().tuple_id(current));
        assert_eq!(current.field("copy"), R::Number(2.));
    }
    #[test]
    fn source_modifications_only_recompute_affected_derived_rows() {
        let spec = parse(
            r#"{"signals":[{"name":"amount","value":1},{"name":"go","value":false}],"data":[
          {"name":"base","values":[{"x":1},{"x":2}],"on":[{"trigger":"go","modify":"data('base')[0]","values":"{x:3}"}]},
          {"name":"derived","source":"base","transform":[{"type":"formula","expr":"datum.x + amount","as":"x"}]}
        ]}"#,
        );
        let mut budget = Budget::new(100000, 1000);
        let mut context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signals
            .get_mut("$")
            .unwrap()
            .insert("amount".into(), R::Number(2.));
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_eq!(
            context.datasets["derived"]
                .iter()
                .map(|row| row.field("x"))
                .collect::<Vec<_>>(),
            vec![R::Number(4.), R::Number(5.)]
        );
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signals
            .get_mut("$")
            .unwrap()
            .insert("go".into(), R::Bool(true));
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_eq!(
            context.datasets["derived"]
                .iter()
                .map(|row| row.field("x"))
                .collect::<Vec<_>>(),
            vec![R::Number(5.), R::Number(5.)]
        );
    }
    #[test]
    fn feedback_mutations_are_bounded_without_recursive_preparation() {
        let spec = parse(
            r#"{"signals":[{"name":"feedback","update":"modify('t', {x:1}) + data('t').length"}],"data":[{"name":"t","values":[]}]}"#,
        );
        let error = prepare(
            &spec,
            &Value::Null,
            &BTreeMap::new(),
            &mut Budget::new(100000, 10000),
        )
        .unwrap_err();
        assert!(
            error.starts_with("Vega operation limit exceeded"),
            "{error}"
        );
    }
    #[test]
    fn data_triggers_run_after_dependent_signals_are_initialized() {
        let spec = parse(
            r#"{"signals":[{"name":"next","update":"data('eaten').length ? null : {x:1}"}],"data":[{"name":"eaten","values":[],"on":[{"trigger":"next","insert":"next"}]}]}"#,
        );
        let context = prepare(
            &spec,
            &Value::Null,
            &BTreeMap::new(),
            &mut Budget::new(100000, 1000),
        )
        .unwrap();
        assert_eq!(context.datasets["eaten"].len(), 1);
        assert_eq!(context.datasets["eaten"][0].field("x"), R::Number(1.));
        assert_eq!(context.signals["next"], R::Null);
    }
    #[test]
    fn callable_scale_bins_follow_recorded_metadata_and_parameter_updates() {
        let fixture = parse(include_str!("../test/callable-bins-reference.json"));
        for case in ["initial", "metadata", "scheduling"] {
            let fixture = fixture.get(case).unwrap();
            let spec = fixture.get("spec").unwrap();
            let mut budget = Budget::new(1_000_000, 1000);
            let mut context = prepare(spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
            let rows = context.datasets["t"].clone();
            let Value::Array(steps) = fixture.get("steps").unwrap() else {
                panic!()
            };
            for (index, step) in steps.iter().enumerate() {
                let previous = context.signals["b"].clone();
                if let Some(Value::Object(fields)) = step.get("metadata") {
                    for (key, value) in fields {
                        let value = R::from_value(value, &mut budget, 0).unwrap();
                        context
                            .signals
                            .get_mut("b")
                            .unwrap()
                            .set_field(&String::from_utf16_lossy(key), value, &mut budget)
                            .unwrap();
                    }
                }
                if let Some(name) = step.get("signal") {
                    let name = text(name);
                    let value = R::from_value(step.get("value").unwrap(), &mut budget, 0).unwrap();
                    context.signals.insert(name.clone(), value.clone());
                    context
                        .state
                        .as_ref()
                        .unwrap()
                        .borrow_mut()
                        .signals
                        .get_mut("$")
                        .unwrap()
                        .insert(name, value);
                    refresh(&mut context, spec, &mut budget).unwrap();
                }
                if let Some(Value::Bool(same)) = step.get("sameAccessor") {
                    assert_eq!(context.signals["b"] == previous, *same);
                }
                assert!(matches!(context.signals["b"], R::Accessor(_)));
                assert_eq!(context.datasets["t"], rows);
                let Value::Object(expected) = step.get("expected").unwrap() else {
                    panic!()
                };
                for (name, expected) in expected {
                    let name = String::from_utf16_lossy(name);
                    let scale = &context.scales[&name];
                    assert_eq!(
                        Value::Array(scale.domain.clone()),
                        *expected.get("domain").unwrap(),
                        "{case} {index} {name} domain"
                    );
                    assert_eq!(
                        Value::Array(scale.bins.clone().unwrap()),
                        *expected.get("bins").unwrap(),
                        "{case} {index} {name} bins"
                    );
                    let Value::Array(range) = expected.get("range").unwrap() else {
                        panic!()
                    };
                    assert_eq!(
                        scale.range.len(),
                        range.len(),
                        "{case} {index} {name} range count"
                    );
                }
            }
        }
    }

    #[test]
    fn scoped_dataset_revisions_update_dependent_scales_and_signals() {
        let fixture = parse(include_str!("../test/scoped-scale-reference.json"));
        let spec = fixture.get("spec").unwrap();
        let Value::Array(marks) = spec.get("marks").unwrap() else {
            panic!()
        };
        let Value::Array(steps) = fixture.get("steps").unwrap() else {
            panic!()
        };
        let mut budget = Budget::new(1_000_000, 10_000);
        let mut context = prepare(spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        for step in steps {
            context
                .state
                .as_ref()
                .unwrap()
                .borrow_mut()
                .signals
                .get_mut("$")
                .unwrap()
                .insert(
                    "step".into(),
                    R::from_value(step.get("step").unwrap(), &mut budget, 0).unwrap(),
                );
            refresh(&mut context, spec, &mut budget).unwrap();
            let child = context
                .scoped(&marks[0], &R::Null, 120., 100., "$/0:0", &mut budget)
                .unwrap();
            assert_eq!(
                Value::Array(child.scales["y"].domain.clone()),
                *step.get("domain").unwrap()
            );
            for name in ["seen", "counts"] {
                assert_eq!(
                    child.signals[name]
                        .clone()
                        .into_value(&mut budget, 0)
                        .unwrap(),
                    *step.get(name).unwrap()
                );
            }
        }
    }

    #[test]
    fn detached_scale_scopes_release_their_retained_runtime_inputs() {
        let mut budget = Budget::new(1_000_000, 10_000);
        let mut context = prepare(
            &parse(r#"{"scales":[{"name":"x","domain":[0,1],"range":[0,10]}]}"#),
            &Value::Null,
            &BTreeMap::new(),
            &mut budget,
        )
        .unwrap();
        let group = parse(
            r#"{"scales":[{"name":"x","domain":{"signal":"parent.extent"},"range":[0,100]}]}"#,
        );
        let parent = R::from_value(&parse(r#"{"extent":[0,5]}"#), &mut budget, 0).unwrap();
        let R::Object(fields) = &parent else { panic!() };
        let weak = std::rc::Rc::downgrade(fields);
        let child = context
            .scoped(&group, &parent, 100., 100., "$/child", &mut budget)
            .unwrap();
        assert_eq!(
            child.scales["x"].domain,
            vec![Value::Number(0.), Value::Number(5.)]
        );
        assert_eq!(
            context.scales["x"].domain,
            vec![Value::Number(0.), Value::Number(1.)]
        );
        drop(child);
        drop(parent);
        assert!(weak.upgrade().is_some());
        context.prune_scopes(&mut budget).unwrap();
        assert!(weak.upgrade().is_none());
        assert_eq!(context.scale_nodes.borrow().len(), 1);
    }

    #[test]
    fn callable_scale_bins_keep_metadata_reads_bounded() {
        let fixture = parse(include_str!("../test/callable-bins-reference.json"));
        let spec = fixture.get("initial").unwrap().get("spec").unwrap();
        let mut budget = Budget::new(100000, 1000);
        let mut context = prepare(spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let accessor = context.signals["b"].clone();
        context
            .signals
            .get_mut("b")
            .unwrap()
            .set_field("self", accessor.clone(), &mut budget)
            .unwrap();
        refresh(&mut context, spec, &mut budget).unwrap();
        assert_eq!(context.signals["b"], accessor);
        context
            .signals
            .get_mut("b")
            .unwrap()
            .set_field("step", R::Number(0.000001), &mut budget)
            .unwrap();
        refresh(&mut context, spec, &mut budget).unwrap();
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signals
            .get_mut("$")
            .unwrap()
            .insert("hi".into(), R::Number(9.));
        assert!(
            refresh(&mut context, spec, &mut budget)
                .unwrap_err()
                .contains("item limit")
        );
        assert_eq!(context.signals["b"], accessor);
    }

    #[test]
    fn bin_scale_boundaries_resolve_signals_and_preserve_explicit_domains() {
        let spec = parse(
            r#"{"signals":[{"name":"step","value":10}],"scales":[
          {"name":"explicit","type":"bin-ordinal","domain":[5,25],"bins":{"step":{"signal":"step"}},"range":["red","blue"]},
          {"name":"implicit","type":"bin-ordinal","bins":[0,10,20],"range":{"scheme":"category10"}},
          {"name":"implicitSteps","type":"bin-ordinal","bins":{"start":0,"stop":20,"step":10},"range":["red","blue"]},
          {"name":"linear","domain":[0,10],"range":[0,100],"bins":{"start":-2,"stop":12,"step":3}}
        ]}"#,
        );
        let context = prepare(
            &spec,
            &Value::Null,
            &BTreeMap::new(),
            &mut Budget::new(100000, 1000),
        )
        .unwrap();
        assert_eq!(
            Value::Array(context.scales["explicit"].domain.clone()),
            parse("[5,25]")
        );
        assert_eq!(
            context.scales["explicit"].bins,
            Some(vec![
                Value::Number(5.),
                Value::Number(15.),
                Value::Number(25.)
            ])
        );
        assert_eq!(
            Value::Array(context.scales["implicit"].domain.clone()),
            parse("[0,10,20]")
        );
        assert_eq!(
            context.scales["implicitSteps"].domain,
            context.scales["implicit"].domain
        );
        assert_eq!(
            Value::Array(context.scales["implicit"].range.clone()),
            parse(r##"["#1f77b4","#ff7f0e"]"##)
        );
        assert_eq!(
            context.scales["linear"].bins,
            Some(vec![
                Value::Number(0.),
                Value::Number(3.),
                Value::Number(6.),
                Value::Number(9.)
            ])
        );
        let enormous =
            parse(r#"{"scales":[{"name":"x","domain":[0,1000000000],"bins":{"step":0.001}}]}"#);
        assert!(
            prepare(
                &enormous,
                &Value::Null,
                &BTreeMap::new(),
                &mut Budget::new(10000, 1000)
            )
            .unwrap_err()
            .contains("item limit")
        );
    }
    #[test]
    fn scale_pulses_refresh_equal_value_snapshots_in_signals_formulas_and_scopes() {
        for kind in ["linear", "time", "utc"] {
            let spec = parse(&format!(
                r#"{{
                "signals":[{{"name":"d","value":[-2,2]}},{{"name":"r","value":[0,1]}},
                    {{"name":"domain","update":"domain('s')"}},
                    {{"name":"inverse","update":"invert('s',[0.75,0.25])"}},
                    {{"name":"chained","update":"domain('q')"}}],
                "scales":[{{"name":"s","type":"{kind}","domain":{{"signal":"d"}},"range":{{"signal":"r"}},"zero":false}},
                    {{"name":"q","domain":{{"signal":"domain('s')"}},"range":[0,1],"zero":false}}],
                "data":[{{"name":"t","values":[{{"x":1}}],"transform":[{{"type":"formula","expr":"domain('s')","as":"seen"}}]}}]
            }}"#
            ));
            for nested in [false, true] {
                let mut budget = Budget::new(10_000_000, 10_000);
                let parent = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
                let mut context = if nested {
                    parent
                        .scoped(&spec, &R::Null, 100., 100., "$/child", &mut budget)
                        .unwrap()
                } else {
                    parent
                };
                for mode in ["unchanged", "force", "equal-new"] {
                    let before = [
                        context.signals["domain"].clone(),
                        context.signals["inverse"].clone(),
                        context.signals["chained"].clone(),
                        context.datasets["t"][0].field("seen"),
                    ];
                    let input = context.signals["d"].clone();
                    if mode == "force" {
                        context
                            .state
                            .as_ref()
                            .unwrap()
                            .borrow_mut()
                            .force_signal(&context.scope, "d");
                    }
                    if mode == "equal-new" {
                        context
                            .state
                            .as_ref()
                            .unwrap()
                            .borrow_mut()
                            .signals
                            .get_mut(&context.scope)
                            .unwrap()
                            .insert("d".into(), R::array(vec![R::Number(-2.), R::Number(2.)]));
                    }
                    refresh(&mut context, &spec, &mut budget).unwrap();
                    let after = [
                        context.signals["domain"].clone(),
                        context.signals["inverse"].clone(),
                        context.signals["chained"].clone(),
                        context.datasets["t"][0].field("seen"),
                    ];
                    for (i, (before, after)) in before.iter().zip(&after).enumerate() {
                        assert_eq!(
                            before == after,
                            mode == "unchanged",
                            "{kind} nested={nested} {mode} consumer {i}"
                        );
                        assert_eq!(
                            before.clone().into_value(&mut budget, 0).unwrap(),
                            after.clone().into_value(&mut budget, 0).unwrap()
                        );
                    }
                    assert_eq!(context.signals["d"] == input, mode != "equal-new");
                }
                let old = context.scales["s"].clone();
                let range = context.signals["r"].clone();
                context
                    .state
                    .as_ref()
                    .unwrap()
                    .borrow_mut()
                    .signals
                    .get_mut(&context.scope)
                    .unwrap()
                    .insert("r".into(), R::Bool(false));
                assert!(refresh(&mut context, &spec, &mut budget).is_err());
                assert_eq!(
                    context.scale_nodes.borrow()[&format!("{}:s", context.scope)].output,
                    old
                );
                context
                    .state
                    .as_ref()
                    .unwrap()
                    .borrow_mut()
                    .signals
                    .get_mut(&context.scope)
                    .unwrap()
                    .insert("r".into(), range);
                context
                    .state
                    .as_ref()
                    .unwrap()
                    .borrow_mut()
                    .force_signal(&context.scope, "r");
                let before = context.signals["domain"].clone();
                refresh(&mut context, &spec, &mut budget).unwrap();
                assert_ne!(context.signals["domain"], before);
            }
        }
    }

    #[test]
    fn scale_generation_refuses_overflow_before_publishing() {
        let spec = parse(
            r#"{"signals":[{"name":"d","value":[0,1]}],"scales":[{"name":"s","domain":{"signal":"d"},"range":[0,100]}]}"#,
        );
        let mut budget = Budget::new(1_000_000, 1000);
        let mut context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        context
            .scale_nodes
            .borrow_mut()
            .get_mut("$:s")
            .unwrap()
            .output
            .generation = u64::MAX;
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_eq!(context.scales["s"].generation, u64::MAX);
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .force_signal("$", "d");
        assert!(
            refresh(&mut context, &spec, &mut budget)
                .unwrap_err()
                .contains("scale generation limit")
        );
        assert_eq!(
            context.scale_nodes.borrow()["$:s"].output.generation,
            u64::MAX
        );
        assert_eq!(context.scales["s"].generation, u64::MAX);
        assert_eq!(
            context.scales["s"].domain,
            [Value::Number(0.), Value::Number(1.)]
        );
    }

    #[test]
    fn scale_range_expressions_precede_domain_option_expressions() {
        for kind in ["linear", "time", "utc"] {
            for scheme in [false, true] {
                let expected_random = RenderContext::default();
                let mut budget = Budget::new(1_000_000, 10_000);
                let mut draw = || {
                    expected_random
                        .evaluate("random()", &R::Undefined, &mut budget)
                        .unwrap()
                        .number()
                };
                let range = if scheme {
                    draw();
                    let low = draw();
                    let high = draw();
                    format!(r#"{{"scheme":"blues","extent":[{low},{high}]}}"#)
                } else {
                    format!("[{},100]", draw())
                };
                let min = draw();
                let max = 8. + draw();
                let mid = 3. + draw();
                let expected_spec = parse(&format!(
                    r#"{{"scales":[{{"name":"s","type":"{kind}","domain":[1,8],"range":{range},"domainMin":{min},"domainMax":{max},"domainMid":{mid},"zero":false}}]}}"#
                ));
                let expected = prepare(
                    &expected_spec,
                    &Value::Null,
                    &BTreeMap::new(),
                    &mut Budget::new(1_000_000, 10_000),
                )
                .unwrap();
                let range = if scheme {
                    r#"{"scheme":{"signal":"random()<2?'blues':'reds'"},"extent":{"signal":"[random(),random()]"}}"#
                } else {
                    r#"{"signal":"[random(),100]"}"#
                };
                let spec = parse(&format!(
                    r#"{{"scales":[{{"name":"s","type":"{kind}","domain":[1,8],"range":{range},"domainMin":{{"signal":"random()"}},"domainMax":{{"signal":"8+random()"}},"domainMid":{{"signal":"3+random()"}},"zero":false}}]}}"#
                ));
                let actual = prepare(
                    &spec,
                    &Value::Null,
                    &BTreeMap::new(),
                    &mut Budget::new(1_000_000, 10_000),
                )
                .unwrap();
                assert_eq!(
                    actual.scales["s"], expected.scales["s"],
                    "{kind} scheme={scheme}"
                );
                assert_eq!(actual.random.get(), expected_random.random.get());
            }
        }
    }

    #[test]
    fn temporal_schemes_follow_post_option_domain_cardinality() {
        let fixture = parse(include_str!("../test/temporal-scheme-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let Value::Array(inputs) = fixture.get("inputs").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let mut budget = Budget::new(1_000_000, 10_000);
            let context = prepare(
                case.get("spec").unwrap(),
                &Value::Null,
                &BTreeMap::new(),
                &mut budget,
            )
            .unwrap();
            let scale = &context.scales["s"];
            let id = text(case.get("id").unwrap());
            if Value::Array(scale.range.clone()) != *case.get("range").unwrap() {
                failures.push(format!("{id} range {:?}", scale.range));
            }
            if Value::Array(scale.domain.clone()) != *case.get("domain").unwrap() {
                failures.push(format!("{id} domain {:?}", scale.domain));
            }
            let Value::Array(expected) = case.get("mapped").unwrap() else {
                panic!()
            };
            for (input, expected) in inputs.iter().zip(expected) {
                let actual = scale
                    .map(&R::Number(number(input)), &mut budget)
                    .unwrap()
                    .into_value(&mut budget, 0)
                    .unwrap();
                if actual != *expected {
                    failures.push(format!("{id} map({input:?}) {actual:?} != {expected:?}"));
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn temporal_scheme_sampling_charges_limits_and_recovers_retained_domains() {
        for kind in ["time", "utc"] {
            for scheme in ["\"blues\"", "\"category10\"", "[\"red\",\"blue\"]"] {
                let spec = parse(&format!(
                    r#"{{"scales":[{{"name":"s","type":"{kind}","domain":{{"signal":"input"}},"range":{{"scheme":{scheme}}},"zero":false}}]}}"#
                ));
                let held = R::array(vec![R::Number(2.), R::Number(10.), R::Number(3.)]);
                let run = |budget: &mut Budget| {
                    let mut context = RenderContext::default();
                    context.signals.insert("input".into(), held.clone());
                    initialize(&mut context, &spec, &BTreeMap::new(), budget)?;
                    Ok::<_, String>(context)
                };
                let mut budget = Budget::new(1_000_000, 1000);
                let mut context = run(&mut budget).unwrap();
                let used = 1_000_000 - budget.remaining;
                assert!(
                    run(&mut Budget::new(used - 1, 1000))
                        .unwrap_err()
                        .contains("operation limit")
                );
                assert_eq!(
                    run(&mut Budget::new(used, 1000)).unwrap().scales["s"],
                    context.scales["s"]
                );
                let mut minimum = 1;
                while run(&mut Budget::new(1_000_000, minimum)).is_err() {
                    minimum += 1;
                    assert!(minimum < 100);
                }
                assert!(
                    run(&mut Budget::new(1_000_000, minimum - 1))
                        .unwrap_err()
                        .contains("item limit")
                );
                let previous = context.scales["s"].clone();
                context.signals.insert(
                    "input".into(),
                    R::array(vec![R::Number(2.), R::Number(10.)]),
                );
                assert!(
                    initialize(
                        &mut context,
                        &spec,
                        &BTreeMap::new(),
                        &mut Budget::new(1, 1000)
                    )
                    .is_err()
                );
                assert_eq!(context.scales["s"], previous);
                initialize(
                    &mut context,
                    &spec,
                    &BTreeMap::new(),
                    &mut Budget::new(1_000_000, 1000),
                )
                .unwrap();
                assert_eq!(context.scales["s"].range.len(), 2);
                context.signals.insert("input".into(), held.clone());
                initialize(
                    &mut context,
                    &spec,
                    &BTreeMap::new(),
                    &mut Budget::new(1_000_000, 1000),
                )
                .unwrap();
                assert_eq!(context.scales["s"].range, previous.range);
                assert_eq!(context.signals["input"], held);
                eprintln!("{kind}/{scheme} exact operations={used} items={minimum}");
            }
        }
    }

    #[test]
    fn scale_dependent_signals_recompute_after_interpolation_parameters_change() {
        let spec = parse(
            r#"{"signals":[{"name":"mode","value":"rgb"},{"name":"gamma","value":1},{"name":"mid","update":"scale('c',0.5)"}],"scales":[{"name":"c","domain":[0,1],"range":["red","blue"],"interpolate":{"type":{"signal":"mode"},"gamma":{"signal":"gamma"}}}]}"#,
        );
        let mut budget = Budget::new(100000, 1000);
        let mut context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        assert_eq!(context.signals["mid"].text(), "rgb(128, 0, 128)");
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signals
            .get_mut("$")
            .unwrap()
            .insert("gamma".into(), R::Number(2.2));
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_eq!(context.signals["mid"].text(), "rgb(186, 0, 186)");
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signals
            .get_mut("$")
            .unwrap()
            .insert("mode".into(), R::string("hsl"));
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_eq!(context.signals["mid"].text(), "rgb(255, 0, 255)");
    }
    #[test]
    fn projection_scale_parameters_do_not_depend_on_named_scales() {
        let spec = parse(
            r#"{"signals":[{"name":"zoom","value":10},{"name":"point","update":"geoCentroid('p', {type:'Point', coordinates:[30,0]})"}],"projections":[{"name":"p","type":"orthographic","scale":{"signal":"zoom"},"translate":[20,30]}]}"#,
        );
        let mut budget = Budget::new(100000, 1000);
        let mut context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        assert!((context.signals["point"].field("0").number() - 25.).abs() < 1e-9);
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signals
            .get_mut("$")
            .unwrap()
            .insert("zoom".into(), R::Number(20.));
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert!((context.signals["point"].field("0").number() - 30.).abs() < 1e-9);
    }
    #[test]
    fn data_driven_scale_and_signal_dimensions() {
        let spec = parse(
            r#"{"signals":[{"name":"width","value":200}],"data":[{"name":"t","values":[{"x":"A","y":2},{"x":"B","y":5}]}],"scales":[{"name":"x","type":"band","domain":{"data":"t","field":"x"},"range":"width"},{"name":"y","type":"linear","domain":{"data":"t","field":"y"},"range":"height"}]}"#,
        );
        let c = prepare(
            &spec,
            &Value::Null,
            &BTreeMap::new(),
            &mut Budget::new(100000, 1000),
        )
        .unwrap();
        assert_eq!(c.width, 200.);
        assert_eq!(c.scales["x"].bandwidth(), 100.);
        assert_eq!(
            c.scale("y", &R::Number(5.), &mut Budget::new(100000, 10000))
                .unwrap(),
            R::Number(0.)
        );
    }
    #[test]
    fn unresolved_io_requests_authorized_loader() {
        let spec = parse(r#"{"data":[{"name":"x","url":"data.csv","format":{"type":"csv"}}]}"#);
        assert_eq!(
            prepare(
                &spec,
                &Value::Null,
                &BTreeMap::new(),
                &mut Budget::new(10_000, 100)
            )
            .unwrap_err(),
            "\0data:{\"dataset\":\"$:x\",\"generation\":1,\"url\":\"data.csv\"}"
        );
    }
    #[test]
    fn declared_datasets_and_marks_share_the_local_namespace() {
        for source in [
            r#"{"data":[{"name":"same","values":[]}],"marks":[{"name":"same","type":"rect"}]}"#,
            r#"{"data":[{"name":"same","values":[]},{"name":"same","values":[]}]}"#,
            r#"{"marks":[{"name":"same","type":"rect"},{"name":"same","type":"rect"}]}"#,
        ] {
            assert_eq!(
                prepare(
                    &parse(source),
                    &Value::Null,
                    &BTreeMap::new(),
                    &mut Budget::new(10000, 1000)
                )
                .unwrap_err(),
                "Duplicate data set name: \"same\""
            );
        }
    }

    #[test]
    fn named_title_and_legend_containers_are_declared_before_initial_signals() {
        let spec = parse(
            r#"{"title":{"text":"T","subtitle":"S","encode":{"group":{"name":"titleBox"},"title":{"name":"titleText"},"subtitle":{"name":"subtitleText"}}},"scales":[{"name":"c","type":"ordinal","domain":["A"],"range":["red"]}],"legends":[{"fill":"c","title":"Legend","encode":{"legend":{"name":"box"},"title":{"name":"legendTitle"},"entries":{"name":"entries"},"labels":{"name":"labels"}}}],"signals":[{"name":"names","init":"[data('titleBox')==null,data('titleText')==null,data('subtitleText')==null,data('box')==null,data('legendTitle')==null,length(data('entries')),length(data('labels'))]"}]}"#,
        );
        let mut budget = Budget::new(100000, 10000);
        let context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        assert_eq!(
            context.signals["names"]
                .clone()
                .into_value(&mut budget, 0)
                .unwrap(),
            parse("[true,true,true,true,true,0,0]")
        );
        for (kind, extra, expected) in [
            ("linear", "", "[true,true]"),
            ("ordinal", r#","type":"gradient""#, "[true,true]"),
            ("linear", r#","type":"symbol""#, "[false,false]"),
            ("ordinal", "", "[false,false]"),
            ("linear", r#","size":"c""#, "[false,false]"),
        ] {
            let source = parse(&format!(
                r#"{{"scales":[{{"name":"c","type":"{kind}","domain":[0,1],"range":["red","blue"]}}],"legends":[{{"fill":"c"{extra},"encode":{{"gradient":{{"name":"gradient"}},"labels":{{"name":"labels"}}}}}}],"signals":[{{"name":"names","init":"[data('gradient')==null,data('labels')==null]"}}]}}"#
            ));
            let context = prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
            assert_eq!(
                context.signals["names"]
                    .clone()
                    .into_value(&mut budget, 0)
                    .unwrap(),
                parse(expected),
                "{kind} {extra}"
            );
        }
        for (extra, expected) in [
            (
                r#","grid":true,"title":"X""#,
                "[true,true,true,true,true,true]",
            ),
            (
                r#","grid":false,"ticks":false,"labels":false,"domain":false,"title":null"#,
                "[true,false,false,false,false,false]",
            ),
        ] {
            let source = parse(&format!(
                r#"{{"scales":[{{"name":"x","domain":[0,1],"range":[0,100]}}],"axes":[{{"scale":"x","orient":"bottom"{extra},"encode":{{"axis":{{"name":"axis"}},"grid":{{"name":"grid"}},"ticks":{{"name":"ticks"}},"labels":{{"name":"labels"}},"domain":{{"name":"domain"}},"title":{{"name":"title"}}}}}}],"signals":[{{"name":"names","init":"[data('axis')==null,data('grid')==null,data('ticks')==null,data('labels')==null,data('domain')==null,data('title')==null]"}}]}}"#
            ));
            let context = prepare(&source, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
            assert_eq!(
                context.signals["names"]
                    .clone()
                    .into_value(&mut budget, 0)
                    .unwrap(),
                parse(expected)
            );
        }
        for guide in [
            r#""title":{"text":"T","encode":{"title":{"name":"same"}}}"#,
            r#""scales":[{"name":"c","type":"ordinal","domain":["A"],"range":["red"]}],"legends":[{"fill":"c","encode":{"legend":{"name":"same"}}}]"#,
        ] {
            let collision = parse(&format!(
                r#"{{"data":[{{"name":"same","values":[]}}],{guide}}}"#
            ));
            assert_eq!(
                prepare(&collision, &Value::Null, &BTreeMap::new(), &mut budget).unwrap_err(),
                "Duplicate data set name: \"same\""
            );
        }
    }
    #[test]
    fn identifier_counter_loads_and_survives_declared_signal_snapshots() {
        let spec = parse(
            r#"{"signals":[{"name":"other","value":0}],"data":[{"name":"rows","values":[{"id":7},{"id":0}],"transform":[{"type":"identifier","as":"id"}]}]}"#,
        );
        for (options, expected) in [
            (Value::Null, 1.),
            (
                parse(r#"{"state":{"signals":{"$":{":vega_identifier:":40}}}}"#),
                41.,
            ),
        ] {
            let mut budget = Budget::new(100000, 1000);
            let context = prepare(&spec, &options, &BTreeMap::new(), &mut budget).unwrap();
            assert_eq!(context.datasets["rows"][0].field("id"), R::Number(7.));
            assert_eq!(context.datasets["rows"][1].field("id"), R::Number(expected));
            assert_eq!(
                context.state.as_ref().unwrap().borrow().signals["$"]
                    .get(crate::data::identifier::COUNTER_NAME),
                Some(&R::Number(expected))
            );
        }
    }
    #[test]
    fn forward_mark_signal_lookups_wait_for_an_actual_signal_change() {
        let spec = parse(
            r#"{"signals":[{"name":"a","value":0},{"name":"s","update":"a + (data('later') == null ? 7 : length(data('later')))"}],"marks":[{"name":"later","type":"rect","encode":{"update":{"width":{"value":1},"height":{"value":1}}}}]}"#,
        );
        let mut budget = Budget::new(100000, 1000);
        let mut context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        crate::render::render(&spec, &mut context, &mut budget).unwrap();
        assert_eq!(context.signals["s"], R::Number(7.));
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_eq!(context.signals["s"], R::Number(7.));
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signals
            .get_mut("$")
            .unwrap()
            .insert("a".into(), R::Number(1.));
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_eq!(context.signals["s"], R::Number(2.));
    }
    #[test]
    fn expression_data_lookup_of_unknown_names_returns_an_empty_array() {
        let context = prepare(
            &parse(r#"{"signals":[{"name":"missing","update":"data('missing')"}]}"#),
            &Value::Null,
            &BTreeMap::new(),
            &mut Budget::new(10000, 1000),
        )
        .unwrap();
        assert!(context.signals["missing"].as_array().unwrap().is_empty());
    }
    #[test]
    fn resolves_forward_signal_data_and_scale_dependencies() {
        let spec = parse(
            r#"{"signals":[{"name":"count","update":"length(data('t'))"},{"name":"twice","update":"later*2"},{"name":"later","value":3},{"name":"scaled","update":"scale('x',twice)"}],"data":[{"name":"t","values":[2,4]}],"scales":[{"name":"x","domain":[0,10],"range":[0,100]}]}"#,
        );
        let c = prepare(
            &spec,
            &Value::Null,
            &BTreeMap::new(),
            &mut Budget::new(100000, 1000),
        )
        .unwrap();
        assert_eq!(c.signals["count"], R::Number(2.));
        assert_eq!(c.signals["scaled"], R::Number(60.));
        assert_eq!(c.data("t").unwrap()[0].get("data"), Some(R::Number(2.)));
    }
    #[test]
    fn raw_domains_and_domain_limits_match_recorded_reference() {
        let Value::Array(cases) = parse(include_str!("../test/scale-domain-reference.json")) else {
            panic!()
        };
        for case in cases {
            let mut scale = case.get("spec").unwrap().clone();
            set_field(&mut scale, "name", string("s")).unwrap();
            let spec = crate::value::object([("scales".into(), Value::Array(vec![scale]))]);
            let context = prepare(
                &spec,
                &Value::Null,
                &BTreeMap::new(),
                &mut Budget::new(100000, 1000),
            )
            .unwrap();
            assert_eq!(
                Value::Array(context.scales["s"].domain.clone()),
                *case.get("domain").unwrap(),
                "{case:?}"
            );
            let Value::Array(samples) = case.get("samples").unwrap() else {
                panic!()
            };
            for sample in samples {
                let Value::Array(pair) = sample else { panic!() };
                let actual = context
                    .scale(
                        "s",
                        &R::from_value(&pair[0], &mut Budget::new(100000, 10000), 0).unwrap(),
                        &mut Budget::new(100000, 10000),
                    )
                    .unwrap();
                let actual = actual
                    .into_value(&mut Budget::new(100000, 10000), 0)
                    .unwrap();
                if let (Value::Number(actual), Value::Number(expected)) = (&actual, &pair[1]) {
                    assert!(
                        (actual - expected).abs() < 1e-9,
                        "{actual} != {expected}, {case:?}"
                    );
                } else {
                    assert_eq!(
                        mcp_protocol_rust::json::stringify(&actual),
                        mcp_protocol_rust::json::stringify(&pair[1]),
                        "{case:?}"
                    );
                }
            }
        }
    }
    #[test]
    fn scale_range_literals_reject_objects_and_deeper_arrays() {
        // Recorded from Vega 6.5.0 parseScaleRange / View construction.
        for (range, offending) in [
            (
                r#"[{"n":0,"nested":[10]},{"n":20}]"#,
                r#"{"n":0,"nested":[10]}"#,
            ),
            (r#"[{"value":0},{"value":20}]"#, r#"{"value":0}"#),
            (r#"[[{"n":0}],[{"n":20}]]"#, r#"{"n":0}"#),
            (r#"[[[0],10],[[20],30]]"#, "[0]"),
        ] {
            let spec = parse(&format!(
                r#"{{"scales":[{{"name":"s","domain":[0,1],"range":{range}}}]}}"#
            ));
            assert_eq!(
                prepare(
                    &spec,
                    &Value::Null,
                    &BTreeMap::new(),
                    &mut Budget::new(100000, 1000)
                )
                .unwrap_err(),
                format!("Unsupported object: {offending}"),
                "{range}",
            );
        }
    }
    #[test]
    fn scale_range_arrays_and_signals_preserve_reference_values() {
        // Each upstream sample was copied immediately: object interpolation
        // reuses its result object in Vega, unlike this JSON value boundary.
        for (range, resolved, mapped) in [
            ("[[0,10],[20,30]]", "[[0,10],[20,30]]", "[10,20]"),
            (
                r#"[[false,"0px",null],[true,"20px",null]]"#,
                r#"[[false,"0px",null],[true,"20px",null]]"#,
                r#"[true,"10px",null]"#,
            ),
            (
                r#"{"signal":"[{n:0,nested:[10]},{n:20,nested:[30],constant:true}]"}"#,
                r#"[{"n":0,"nested":[10]},{"n":20,"nested":[30],"constant":true}]"#,
                r#"{"constant":true,"n":10,"nested":[20]}"#,
            ),
            (
                r#"[{"signal":"({n:0,nested:[10]})"},{"signal":"({n:20,nested:[30],constant:true})"}]"#,
                r#"[{"n":0,"nested":[10]},{"n":20,"nested":[30],"constant":true}]"#,
                r#"{"constant":true,"n":10,"nested":[20]}"#,
            ),
            (
                r#"{"signal":"[[[0],10],[[20],30]]"}"#,
                "[[[0],10],[[20],30]]",
                "[[10],20]",
            ),
            (
                r#"[{"signal":"0","offset":10},{"signal":"20","offset":10}]"#,
                "[0,20]",
                "10",
            ),
            (r#"{"signal":"[0,20]","offset":10}"#, "[0,20]", "10"),
        ] {
            let spec = parse(&format!(
                r#"{{"scales":[{{"name":"s","domain":[0,1],"range":{range}}}]}}"#
            ));
            let mut budget = Budget::new(100000, 1000);
            let context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
            assert_eq!(
                Value::Array(context.scales["s"].range.clone()),
                parse(resolved),
                "{range}"
            );
            assert_eq!(
                context
                    .scale("s", &R::Number(0.5), &mut budget)
                    .unwrap()
                    .into_value(&mut budget, 0)
                    .unwrap(),
                parse(mapped),
                "{range}"
            );
        }
    }
    #[test]
    fn scale_range_nested_signal_references_are_explicitly_unsupported() {
        // Vega retains internal graph $ref objects here. Do not fabricate ids.
        let spec = parse(
            r#"{"scales":[{"name":"s","domain":[0,1],"range":[[{"signal":"0"},10],[{"signal":"20"},30]]}]}"#,
        );
        assert_eq!(
            prepare(
                &spec,
                &Value::Null,
                &BTreeMap::new(),
                &mut Budget::new(100000, 1000)
            )
            .unwrap_err(),
            "Signals nested in literal scale range arrays are not supported; use a signal for the whole range",
        );
    }
    #[test]
    fn color_ranges_and_scheme_sampling_match_recorded_reference() {
        let Value::Array(cases) = parse(include_str!("../test/scale-color-reference.json")) else {
            panic!()
        };
        for case in cases {
            let mut scale = case.get("spec").unwrap().clone();
            set_field(&mut scale, "name", string("c")).unwrap();
            let spec = crate::value::object([("scales".into(), Value::Array(vec![scale]))]);
            let context = prepare(
                &spec,
                &Value::Null,
                &BTreeMap::new(),
                &mut Budget::new(100000, 1000),
            )
            .unwrap();
            let Value::Array(samples) = case.get("samples").unwrap() else {
                panic!()
            };
            for sample in samples {
                let Value::Array(pair) = sample else { panic!() };
                assert_eq!(
                    context
                        .scale(
                            "c",
                            &R::from_value(&pair[0], &mut Budget::new(100000, 10000), 0).unwrap(),
                            &mut Budget::new(100000, 10000)
                        )
                        .unwrap(),
                    R::from_value(&pair[1], &mut Budget::new(100000, 10000), 0).unwrap(),
                    "{case:?}"
                );
            }
        }
    }
    #[test]
    fn explicit_scheme_arrays_keep_all_color_stops() {
        let spec = parse(
            r##"{"scales":[{"name":"color","domain":[0,1],"range":{"scheme":["#000000","#ff0000","#ffffff"]}}]}"##,
        );
        let c = prepare(
            &spec,
            &Value::Null,
            &BTreeMap::new(),
            &mut Budget::new(10000, 1000),
        )
        .unwrap();
        assert_eq!(
            c.scale("color", &R::Number(0.5), &mut Budget::new(100000, 10000))
                .unwrap(),
            R::string("rgb(255, 0, 0)")
        );
    }
    #[test]
    fn inline_formats_and_signal_fields_feed_scale_domains() {
        let spec = parse(
            r#"{"signals":[{"name":"key","value":"date"}],"data":[{"name":"t","values":[{"date":"2020-01-01","amount":"3"},{"date":"2020-02-01","amount":"7"}],"format":{"parse":{"date":"date","amount":"number"}}}],"scales":[{"name":"x","type":"utc","domain":{"data":"t","field":{"signal":"key"}},"range":"width"}]}"#,
        );
        let c = prepare(
            &spec,
            &Value::Null,
            &BTreeMap::new(),
            &mut Budget::new(100000, 1000),
        )
        .unwrap();
        assert_eq!(c.data("t").unwrap()[0].get("amount"), Some(R::Number(3.)));
        assert_eq!(
            c.scales["x"].domain,
            vec![Value::Number(1577836800000.), Value::Number(1580515200000.)]
        );
    }
    #[test]
    fn categorical_height_and_aggregate_domain_sort_match_reference() {
        let spec = parse(
            r#"{"height":300,"data":[{"name":"t","values":[{"k":"A","v":1},{"k":"B","v":5},{"k":"A","v":10},{"k":"C","v":3}]}],"scales":[{"name":"y","type":"band","domain":{"data":"t","field":"k","sort":{"op":"max","field":"v","order":"descending"}},"range":"height","padding":0.1}]}"#,
        );
        let c = prepare(
            &spec,
            &Value::Null,
            &BTreeMap::new(),
            &mut Budget::new(100000, 1000),
        )
        .unwrap();
        assert_eq!(
            c.scales["y"].domain,
            vec![string("A"), string("B"), string("C")]
        );
        assert_eq!(
            c.scales["y"].range,
            vec![Value::Number(0.), Value::Number(300.)]
        );
        assert!((c.scales["y"].bandwidth() - 87.09677419354838).abs() < 1e-10);
    }
    #[test]
    fn interactive_signals_persist_and_recompute_dependent_data() {
        let spec = parse(
            r#"{"signals":[{"name":"count","value":0,"on":[{"events":"click[event.button === 0]","update":"count+1"}]},{"name":"twice","update":"count*2"}],"data":[{"name":"t","values":[{}],"transform":[{"type":"formula","as":"value","expr":"twice"}]}]}"#,
        );
        let mut budget = Budget::new(100000, 1000);
        let options = parse(r#"{"interactive":true,"event":{"type":"click","button":0}}"#);
        let c = prepare(&spec, &options, &BTreeMap::new(), &mut budget).unwrap();
        assert_eq!(c.signals["count"], R::Number(1.));
        assert_eq!(c.data("t").unwrap()[0].field("value"), R::Number(2.));
        let mut options = options;
        set_field(
            &mut options,
            "state",
            c.state.unwrap().borrow().value(&mut budget).unwrap(),
        )
        .unwrap();
        let c = prepare(&spec, &options, &BTreeMap::new(), &mut budget).unwrap();
        assert_eq!(c.signals["count"], R::Number(2.));
        assert_eq!(c.data("t").unwrap()[0].field("value"), R::Number(4.));
    }
    #[test]
    fn signals_begin_with_authored_values_before_self_referential_updates() {
        let spec = parse(
            r#"{"signals":[{"name":"enabled","value":true,"update":"toggle ? !enabled : enabled"},{"name":"toggle","value":false}]}"#,
        );
        let c = prepare(
            &spec,
            &Value::Null,
            &BTreeMap::new(),
            &mut Budget::new(10000, 100),
        )
        .unwrap();
        assert_eq!(c.signals["enabled"], R::Bool(true));
    }
    #[test]
    fn multi_source_scale_domains_include_scalar_signals_and_global_sort() {
        let spec = parse(
            r#"{"signals":[{"name":"extra","value":2}],"data":[{"name":"t","values":[{"k":3},{"k":1}]}],"scales":[{"name":"c","type":"ordinal","domain":{"fields":[{"data":"t","field":"k"},{"signal":"extra"}],"sort":true},"range":"category"}]}"#,
        );
        let c = prepare(
            &spec,
            &Value::Null,
            &BTreeMap::new(),
            &mut Budget::new(10000, 100),
        )
        .unwrap();
        assert_eq!(c.scales["c"].domain, [1., 2., 3.].map(Value::Number));
    }
    #[test]
    fn data_dependent_signals_do_not_publish_provisional_null_values() {
        let spec = parse(
            r#"{"signals":[{"name":"n","update":"length(data('t'))"},{"name":"twice","update":"n*2"}],"data":[{"name":"t","values":[1,2,3]}]}"#,
        );
        let c = prepare(
            &spec,
            &Value::Null,
            &BTreeMap::new(),
            &mut Budget::new(10000, 100),
        )
        .unwrap();
        assert_eq!(c.signals["twice"], R::Number(6.));
    }
    #[test]
    fn authored_band_step_ranges_precede_padding_clamps() {
        let fixture = parse(include_str!("../test/band-step-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let mut budget = Budget::new(100_000, 1_000);
            let context = prepare(
                case.get("spec").unwrap(),
                &Value::Null,
                &BTreeMap::new(),
                &mut budget,
            )
            .unwrap();
            let expected = case.get("expected").unwrap();
            let scale = &context.scales["x"];
            let mut matches =
                Value::Array(scale.range.clone()) == *expected.get("resolvedRange").unwrap();
            matches &= (scale.bandwidth() - number(expected.get("band").unwrap())).abs() < 1e-8;
            matches &= (scale.step() - number(expected.get("stepSize").unwrap())).abs() < 1e-8;
            let Value::Array(positions) = expected.get("positions").unwrap() else {
                panic!()
            };
            for (key, expected) in ["a", "b", "c"].iter().zip(positions) {
                let actual = scale.map(&R::string(key), &mut budget).unwrap();
                matches &= (actual.number() - number(expected)).abs() < 1e-8;
            }
            if !matches {
                failures.push(text(case.get("name").unwrap()));
            }
        }
        assert_eq!(cases.len(), 10);
        assert!(
            failures.is_empty(),
            "authored step mismatches: {failures:?}"
        );
    }

    #[test]
    fn categorical_palette_sampling_and_fixed_band_steps_match_reference() {
        let spec = parse(
            r#"{"scales":[{"name":"c","type":"ordinal","domain":["a","b","c"],"range":{"scheme":"blues"}},{"name":"x","type":"band","domain":["a","a","b","c"],"range":{"step":30},"padding":0.2}]}"#,
        );
        let c = prepare(
            &spec,
            &Value::Null,
            &BTreeMap::new(),
            &mut Budget::new(10000, 100),
        )
        .unwrap();
        assert_eq!(
            c.scales["c"].range,
            [
                "rgb(156, 200, 226)",
                "rgb(91, 163, 207)",
                "rgb(41, 120, 184)"
            ]
            .map(string)
        );
        assert!((c.scales["x"].step() - 30.).abs() < 1e-10);
        assert!((c.scales["x"].bandwidth() - 24.).abs() < 1e-10);
    }
    #[test]
    fn padding_signal_exposes_normalized_sides() {
        for (spec, expected) in [
            (
                r#"{"padding":5}"#,
                r#"{"top":5,"bottom":5,"left":5,"right":5}"#,
            ),
            (
                r#"{"padding":{"left":10,"top":2}}"#,
                r#"{"top":2,"bottom":0,"left":10,"right":0}"#,
            ),
        ] {
            let c = prepare(
                &parse(spec),
                &Value::Null,
                &BTreeMap::new(),
                &mut Budget::new(10000, 100),
            )
            .unwrap();
            assert_eq!(
                c.signals["padding"]
                    .clone()
                    .into_value(&mut Budget::new(10000, 100), 0)
                    .unwrap(),
                parse(expected)
            );
        }
    }
    #[test]
    fn transform_failure_retains_authoritative_node_until_successful_recovery() {
        let spec = mcp_protocol_rust::json::parse(
            br#"{
          "signals":[{"name":"factor","value":1},{"name":"op","value":"sum"}],
          "data":[{"name":"t","values":[{"x":2},{"x":5}],"transform":[
            {"type":"formula","expr":"factor * datum.x","as":"y"},
            {"type":"aggregate","fields":["y"],"ops":[{"signal":"op"}],"as":["total"]}
          ]}]
        }"#,
            Default::default(),
        )
        .unwrap();
        let mut budget = Budget::new(1_000_000, 1000);
        let mut context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let (revision, inputs, output) = {
            let nodes = context.dataflow.borrow();
            let node = &nodes["$:t"];
            (node.revision, node.inputs.clone(), node.output.clone())
        };
        assert_eq!(output[0].field("total"), R::Number(7.));
        {
            let mut state = context.state.as_ref().unwrap().borrow_mut();
            let signals = state.signals.get_mut("$").unwrap();
            signals.insert("factor".into(), R::Number(2.));
            signals.insert("op".into(), R::string("unsupported"));
        }
        assert!(
            refresh(&mut context, &spec, &mut budget)
                .unwrap_err()
                .contains("Unsupported aggregate operation")
        );
        {
            let nodes = context.dataflow.borrow();
            let node = &nodes["$:t"];
            assert_eq!(node.revision, revision);
            assert_eq!(node.inputs, inputs);
            assert_eq!(node.output, output);
            assert_eq!(node.output[0].field("total"), R::Number(7.));
        }
        // The earlier formula writes to authoritative tuples before aggregate fails.
        assert_eq!(inputs[0].field("y"), R::Number(4.));
        {
            let mut state = context.state.as_ref().unwrap().borrow_mut();
            let signals = state.signals.get_mut("$").unwrap();
            signals.insert("factor".into(), R::Number(3.));
            signals.insert("op".into(), R::string("sum"));
        }
        refresh(&mut context, &spec, &mut budget).unwrap();
        {
            let nodes = context.dataflow.borrow();
            let node = &nodes["$:t"];
            assert_eq!(node.inputs, inputs);
            assert_eq!(node.revision, revision + 1);
            assert_eq!(node.output[0].field("total"), R::Number(21.));
        }
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_eq!(context.dataflow.borrow()["$:t"].revision, revision + 1);
    }
}

#[cfg(test)]
mod domain_sort_signal_tests {
    use super::*;

    #[test]
    fn signal_sort_parameters_follow_recorded_live_updates_without_replacing_tuples() {
        let fixture = mcp_protocol_rust::json::parse(
            include_bytes!("../test/scale-domain-sort-signals-reference.json"),
            Default::default(),
        )
        .unwrap();
        let spec = fixture.get("spec").unwrap();
        let mut budget = Budget::new(100000, 1000);
        let mut context = prepare(spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let original = context.datasets["t"].clone();
        let tuple_ids: Vec<_> = original
            .iter()
            .map(|row| context.graph.borrow().tuple_id(row))
            .collect();
        let Value::Array(steps) = fixture.get("steps").unwrap() else {
            panic!()
        };
        for step in steps {
            let Value::Object(signals) = step.get("signals").unwrap() else {
                panic!()
            };
            for (name, value) in signals {
                let name = String::from_utf16_lossy(name);
                let value = R::from_value(value, &mut budget, 0).unwrap();
                context.signals.insert(name.clone(), value.clone());
                context
                    .state
                    .as_ref()
                    .unwrap()
                    .borrow_mut()
                    .signals
                    .get_mut("$")
                    .unwrap()
                    .insert(name, value);
            }
            refresh(&mut context, spec, &mut budget).unwrap();
            assert_eq!(
                Value::Array(context.scales["y"].domain.clone()),
                *step.get("domain").unwrap(),
                "{step:?}"
            );
            assert_eq!(context.datasets["t"], original);
            assert_eq!(
                context.datasets["t"]
                    .iter()
                    .map(|row| context.graph.borrow().tuple_id(row))
                    .collect::<Vec<_>>(),
                tuple_ids
            );
        }
    }

    #[test]
    fn signal_sort_resolution_propagates_errors_and_charges_expression_work() {
        let mut context = RenderContext::default();
        context
            .datasets
            .insert("t".into(), vec![R::object([("k".into(), R::string("A"))])]);
        context
            .signals
            .insert("direction".into(), R::string("descending"));
        let domain = mcp_protocol_rust::json::parse(
            br#"{"data":"t","field":"k","sort":{"order":{"signal":"direction"}}}"#,
            Default::default(),
        )
        .unwrap();
        assert!(
            domain_values(&domain, &context, &mut Budget::new(2, 100), None)
                .unwrap_err()
                .contains("operation limit")
        );
        let missing = mcp_protocol_rust::json::parse(
            br#"{"data":"t","field":"k","sort":{"op":{"signal":"absent"},"field":"k"}}"#,
            Default::default(),
        )
        .unwrap();
        assert!(
            domain_values(&missing, &context, &mut Budget::new(1000, 100), None)
                .unwrap_err()
                .contains("absent")
        );
    }
}

#[cfg(test)]
mod typed_domain_reader_tests {
    use super::*;
    use std::{cell::Cell, rc::Rc};

    fn parse(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }

    #[test]
    fn domain_reader_preserves_signal_types_before_consumer_conversion() {
        let mut context = RenderContext::default();
        let values = R::array(vec![
            R::Undefined,
            R::Null,
            R::Date(Rc::new(Cell::new(123.))),
        ]);
        context.signals.insert("values".into(), values);
        context.signals.insert("missing".into(), R::Undefined);
        for domain in [
            parse(r#"{"signal":"values"}"#),
            parse(r#"[{"signal":"missing"},null,{"signal":"datetime(123)"}]"#),
        ] {
            let values =
                domain_values(&domain, &context, &mut Budget::new(10_000, 100), None).unwrap();
            assert!(matches!(values[0], R::Undefined));
            assert!(matches!(values[1], R::Null));
            assert!(matches!(&values[2], R::Date(value) if value.get() == 123.));
        }
    }

    #[test]
    fn domain_reader_does_not_serialize_cyclic_signal_entries() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(10_000, 100);
        let mut value = R::object([]);
        value.set_field("self", value.clone(), &mut budget).unwrap();
        context.signals.insert(
            "values".into(),
            R::array(vec![value.clone(), value.clone()]),
        );
        let result = domain_values(
            &parse(r#"{"signal":"values"}"#),
            &context,
            &mut budget,
            None,
        );
        value.set_field("self", R::Null, &mut budget).unwrap();
        assert!(
            result.is_ok(),
            "typed reader serialized its input: {result:?}"
        );
        assert_eq!(result.unwrap(), [value.clone(), value]);
    }

    #[test]
    fn typed_reader_keeps_recorded_scale_sort_and_range_outputs() {
        let fixture = parse(include_str!("../test/typed-domain-reader-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        for case in cases {
            let context = prepare(
                case.get("spec").unwrap(),
                &Value::Null,
                &BTreeMap::new(),
                &mut Budget::new(1_000_000, 1000),
            )
            .unwrap();
            let expected = case.get("expected").unwrap();
            assert_eq!(
                Value::Array(context.scales["s"].domain.clone()),
                *expected.get("domain").unwrap(),
                "{} domain",
                text(case.get("id").unwrap())
            );
            assert_eq!(
                Value::Array(context.scales["s"].range.clone()),
                *expected.get("range").unwrap(),
                "{} range",
                text(case.get("id").unwrap())
            );
        }
    }

    #[test]
    fn typed_reader_sort_keeps_accessor_conversion_and_charges_repeated_comparisons() {
        let mut context = RenderContext::default();
        let mut budget = Budget::new(100_000, 1000);
        let accessor =
            R::selection_getter(&R::object([("field".into(), R::string("x"))]), &mut budget)
                .unwrap();
        assert!(accessor.number().is_nan());
        assert_eq!(
            accessor.clone().into_value(&mut budget, 0).unwrap(),
            Value::Null
        );
        let nested = R::array(vec![accessor.clone()]);
        let one = R::array(vec![R::Number(1.)]);
        let empty = R::array(vec![]);
        context.signals.insert(
            "values".into(),
            R::array(vec![nested.clone(), one.clone(), empty.clone()]),
        );
        let domain = parse(r#"{"fields":[{"signal":"values"}],"sort":true}"#);
        let values = domain_values(&domain, &context, &mut budget, None).unwrap();
        assert_eq!(values, [nested, empty, one]);
        context.signals.insert(
            "values".into(),
            R::array(vec![R::Number(1.), accessor.clone(), R::Null]),
        );
        assert_eq!(
            domain_values(&domain, &context, &mut budget, None).unwrap(),
            [accessor, R::Null, R::Number(1.)]
        );

        // Each comparison prepays the existing Value numeric coercion again.
        let a = Value::Array(vec![string(&"2".repeat(128))]);
        let b = Value::Array(vec![string("1")]);
        let mut measured = Budget::new(100_000, 1000);
        compare_domain(&a, &b, &mut measured).unwrap();
        let cost = 100_000 - measured.remaining;
        assert!(cost > 128);
        let mut twice = Budget::new(cost * 2 - 1, 1000);
        compare_domain(&a, &b, &mut twice).unwrap();
        assert!(
            compare_domain(&a, &b, &mut twice)
                .unwrap_err()
                .contains("operation limit")
        );
        compare_domain(&a, &b, &mut Budget::new(cost, 1000)).unwrap();
    }

    #[test]
    fn typed_reader_precharges_copy_items_and_recovers_without_mutation() {
        let mut context = RenderContext::default();
        let mut setup = Budget::new(100_000, 1000);
        let mut hole = R::array(vec![]);
        hole.set_field("1", R::Number(2.), &mut setup).unwrap();
        context.signals.insert("values".into(), hole.clone());
        let domain = parse(r#"{"signal":"values"}"#);
        assert_eq!(
            domain_values(&domain, &context, &mut setup, None).unwrap(),
            [R::Undefined, R::Number(2.)]
        );
        assert_eq!(hole.get("0"), None);
        assert!(
            domain_values(&domain, &context, &mut Budget::new(10_000, 1), None)
                .unwrap_err()
                .contains("item limit")
        );
        let source = R::array(vec![R::string("x".repeat(512)), R::string("y")]);
        context.signals.insert("values".into(), source.clone());
        let mut measured = Budget::new(100_000, 1000);
        let expected = domain_values(&domain, &context, &mut measured, None).unwrap();
        let cost = 100_000 - measured.remaining;
        assert!(cost > 512);
        assert!(
            domain_values(&domain, &context, &mut Budget::new(cost - 1, 1000), None)
                .unwrap_err()
                .contains("operation limit")
        );
        assert_eq!(context.signals["values"], source);
        assert_eq!(
            domain_values(&domain, &context, &mut Budget::new(cost, 1000), None).unwrap(),
            expected
        );
        context.signals.insert("values".into(), R::Number(1.));
        assert!(
            domain_values(&domain, &context, &mut setup, None)
                .unwrap_err()
                .contains("must return an array")
        );
        context.signals.insert("values".into(), source);
        assert_eq!(
            domain_values(&domain, &context, &mut setup, None).unwrap(),
            expected
        );
    }
}

#[cfg(test)]
mod typed_domain_coercion_tests {
    use super::*;

    fn parse(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }

    #[test]
    fn authored_continuous_domains_match_recorded_typed_coercions() {
        let fixture = parse(include_str!("../test/typed-domain-coercion-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let Value::Array(inputs) = fixture.get("inputs").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let kind = text(case.get("kind").unwrap());
            let mode = text(case.get("mode").unwrap());
            let Value::Array(expected) = case.get("expected").unwrap() else {
                panic!()
            };
            for (input, expected) in inputs.iter().zip(expected) {
                let expression = text(input.get("expression").unwrap());
                let domain = if mode == "signal" {
                    crate::value::object([("signal".into(), string(&format!("[{expression},8]")))])
                } else {
                    Value::Array(vec![
                        crate::value::object([("signal".into(), string(&expression))]),
                        Value::Number(8.),
                    ])
                };
                let mut scale = parse(&format!(
                    r#"{{"name":"s","type":"{kind}","range":[0,100],"zero":false,"nice":false}}"#
                ));
                if kind == "pow" {
                    set_field(&mut scale, "exponent", Value::Number(2.)).unwrap();
                }
                set_field(&mut scale, "domain", domain).unwrap();
                let spec = crate::value::object([("scales".into(), Value::Array(vec![scale]))]);
                let mut budget = Budget::new(1_000_000, 1000);
                let context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
                let Value::Array(expected_domain) = expected.get("domain").unwrap() else {
                    panic!()
                };
                let domain = &context.scales["s"].domain;
                let mapped = context.scale("s", &R::Number(4.), &mut budget).unwrap();
                let exact = |actual: f64, expected: f64| {
                    actual.to_bits() == expected.to_bits() || actual.is_nan() && expected.is_nan()
                };
                let expected_map = number(expected.get("mapped").unwrap());
                let map_matches = exact(mapped.number(), expected_map)
                    || matches!(kind.as_str(), "log" | "pow" | "sqrt" | "symlog")
                        && mapped.number().is_finite()
                        && expected_map.is_finite()
                        && mapped.number() != 0.
                        && expected_map != 0.
                        && (mapped.number() - expected_map).abs()
                            <= 1e-10 * expected_map.abs().max(1.);
                if map_matches && !exact(mapped.number(), expected_map) {
                    eprintln!(
                        "mapping ULP difference {kind}/{mode}/{}: actual={:?} expected={expected_map:?}",
                        text(input.get("id").unwrap()),
                        mapped.number()
                    );
                }
                if domain.len() != expected_domain.len()
                    || !domain.iter().zip(expected_domain).all(|(value, expected)| {
                        matches!(value, Value::Number(_)) && exact(number(value), number(expected))
                    })
                    || !matches!(mapped, R::Number(_))
                    || !map_matches
                {
                    failures.push(format!(
                        "{kind}/{mode}/{}: domain={domain:?}, mapped={mapped:?}",
                        text(input.get("id").unwrap())
                    ));
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn authored_domain_coercion_preserves_cycles_and_prepays_numeric_reads() {
        let spec = parse(
            r#"{"scales":[{"name":"s","type":"linear","domain":[{"signal":"input"},8],"range":[0,100],"zero":false}]}"#,
        );
        let mut setup = Budget::new(100_000, 1000);
        let mut cycle = R::object([]);
        cycle.set_field("self", cycle.clone(), &mut setup).unwrap();
        let mut array = R::array(vec![]);
        array.set_field("0", array.clone(), &mut setup).unwrap();
        for (value, expected) in [
            (R::Number(-0.), -0.),
            (cycle.clone(), f64::NAN),
            (array.clone(), 0.),
            (R::Undefined, f64::NAN),
            (R::Null, 0.),
        ] {
            let mut context = RenderContext::default();
            context.signals.insert("input".into(), value.clone());
            initialize(&mut context, &spec, &BTreeMap::new(), &mut setup).unwrap();
            let actual = number(&context.scales["s"].domain[0]);
            assert!(actual.to_bits() == expected.to_bits() || actual.is_nan() && expected.is_nan());
            assert_eq!(context.signals["input"], value);
        }
        assert_eq!(cycle.get("self"), Some(cycle.clone()));
        assert_eq!(array.get("0"), Some(array.clone()));
        cycle.set_field("self", R::Null, &mut setup).unwrap();
        array.set_field("0", R::Null, &mut setup).unwrap();

        let value = R::string(format!("{}2", " ".repeat(2048)));
        let run = |budget: &mut Budget| {
            let mut context = RenderContext::default();
            context.signals.insert("input".into(), value.clone());
            initialize(&mut context, &spec, &BTreeMap::new(), budget)?;
            Ok::<_, String>(context)
        };
        let mut budget = Budget::new(1_000_000, 1000);
        let context = run(&mut budget).unwrap();
        let used = 1_000_000 - budget.remaining;
        assert!(used > 2048);
        assert_eq!(
            context.scales["s"].domain,
            [Value::Number(2.), Value::Number(8.)]
        );
        assert!(
            run(&mut Budget::new(used - 1, 1000))
                .unwrap_err()
                .contains("operation limit")
        );
        let recovered = run(&mut Budget::new(used, 1000)).unwrap();
        assert_eq!(recovered.scales["s"].domain, context.scales["s"].domain);
        assert_eq!(recovered.signals["input"], value);
    }
}

#[cfg(test)]
mod format_signal_tests {
    use super::*;

    #[test]
    fn changing_parse_readds_original_rows_for_initonly_formulas() {
        let spec = mcp_protocol_rust::json::parse(br#"{"signals":[{"name":"kind","value":"number"}],"data":[{"name":"t","values":[{"x":"1"}],"format":{"parse":{"x":{"signal":"kind"}}},"transform":[{"type":"formula","expr":"isString(datum.x)","as":"str","initonly":true}]}]}"#, Default::default()).unwrap();
        let mut budget = Budget::new(100000, 1000);
        let mut context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let row = context.datasets["t"][0].clone();
        assert_eq!(row.field("str"), R::Bool(false));
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signals
            .get_mut("$")
            .unwrap()
            .insert("kind".into(), R::string("string"));
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_eq!(row.field("x"), R::string("1"));
        assert_eq!(row.field("str"), R::Bool(true));
        assert_eq!(context.datasets["t"][0], row);
    }

    #[test]
    fn changing_json_property_preserves_object_rows_but_reparses_text() {
        let parse = |source: &str| {
            mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
        };
        for kind in ["literal", "signal", "string", "url"] {
            let mut spec = parse(
                r#"{"signals":[{"name":"prop","value":"a"},{"name":"input","value":{"a":[{"x":"1"}],"b":[{"x":"2"}]}}],"data":[{"name":"t","values":{"a":[{"x":"1"}],"b":[{"x":"2"}]},"format":{"type":"json","property":{"signal":"prop"},"parse":{"x":"number"}}}]}"#,
            );
            if let Value::Object(fields) = &mut spec {
                let Value::Array(datasets) = &mut fields
                    .iter_mut()
                    .find(|(key, _)| String::from_utf16_lossy(key) == "data")
                    .unwrap()
                    .1
                else {
                    panic!()
                };
                let Value::Object(fields) = &mut datasets[0] else {
                    panic!()
                };
                let (key, value) = fields
                    .iter_mut()
                    .find(|(key, _)| String::from_utf16_lossy(key) == "values")
                    .unwrap();
                match kind {
                    "signal" => *value = parse(r#"{"signal":"input"}"#),
                    "string" => *value = string(r#"{"a":[{"x":"1"}],"b":[{"x":"2"}]}"#),
                    "url" => {
                        *key = "url".encode_utf16().collect();
                        *value = string("rows.json");
                    }
                    _ => {}
                }
            }
            let files = BTreeMap::from([(
                "rows.json".into(),
                r#"{"a":[{"x":"1"}],"b":[{"x":"2"}]}"#.into(),
            )]);
            let mut budget = Budget::new(100000, 1000);
            let mut context = prepare(&spec, &Value::Null, &files, &mut budget).unwrap();
            assert_eq!(context.datasets["t"].len(), 1, "{kind}");
            let first = context.datasets["t"][0].clone();
            assert_eq!(first.field("x"), R::Number(1.), "{kind}");
            for (property, expected) in [("b", 2.), ("a", 1.)] {
                context
                    .state
                    .as_ref()
                    .unwrap()
                    .borrow_mut()
                    .signals
                    .get_mut("$")
                    .unwrap()
                    .insert("prop".into(), R::string(property));
                refresh(&mut context, &spec, &mut budget).unwrap();
                assert_eq!(
                    context.datasets["t"][0].field("x"),
                    R::Number(expected),
                    "{kind}"
                );
            }
            assert_eq!(
                context.datasets["t"][0] == first,
                matches!(kind, "literal" | "signal"),
                "{kind}"
            );
        }
    }
}

#[cfg(test)]
mod configured_locale_tests {
    use super::*;

    #[test]
    fn root_dimensions_follow_config_then_explicit_specification() {
        for (source, width, height) in [
            (r#"{}"#, 0., 0.),
            (r#"{"config":{"width":240,"height":80}}"#, 240., 80.),
            (
                r#"{"width":20,"config":{"width":240,"height":80}}"#,
                20.,
                80.,
            ),
            (
                r#"{"width":0,"height":0,"config":{"width":240,"height":80}}"#,
                0.,
                0.,
            ),
        ] {
            let spec =
                mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap();
            let context = prepare(
                &spec,
                &Value::Null,
                &BTreeMap::new(),
                &mut Budget::new(100000, 1000),
            )
            .unwrap();
            assert_eq!((context.width, context.height), (width, height));
            assert_eq!(context.signals["width"], R::Number(width));
            assert_eq!(context.signals["height"], R::Number(height));
        }
    }

    #[test]
    fn configured_locale_applies_and_options_replace_only_the_supplied_section() {
        let fixture = mcp_protocol_rust::json::parse(
            include_bytes!("../test/config-locale-reference.json"),
            Default::default(),
        )
        .unwrap();
        let spec = fixture.get("spec").unwrap();
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        for case in cases {
            let context = prepare(
                spec,
                case.get("options").unwrap(),
                &BTreeMap::new(),
                &mut Budget::new(100000, 1000),
            )
            .unwrap();
            assert_eq!(
                context.signals["label"].text(),
                text(case.get("expected").unwrap())
            );
        }
    }
}

#[cfg(test)]
mod load_pulse_tests {
    use super::*;
    fn context(source: &str, budget: &mut Budget) -> (Value, RenderContext) {
        let spec = mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap();
        let context = prepare(&spec, &Value::Null, &BTreeMap::new(), budget).unwrap();
        (spec, context)
    }
    fn set(context: &RenderContext, name: &str, value: R) {
        context
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signals
            .get_mut("$")
            .unwrap()
            .insert(name.into(), value);
    }
    #[test]
    fn reparsing_readds_source_rows_and_replaces_derived_tuples() {
        // Vega 6.5: Load preserves the source tuple, Relay derives a new tuple for ADD.
        let mut budget = Budget::new(100000, 10000);
        let (spec, mut context) = context(
            r#"{"signals":[{"name":"kind","value":"number"}],"data":[{"name":"t","values":[{"x":"2"}],"format":{"parse":{"x":{"signal":"kind"}}}},{"name":"d","source":"t","transform":[{"type":"formula","expr":"datum.x","as":"copy","initonly":true}]}]}"#,
            &mut budget,
        );
        let source = context.datasets["t"][0].clone();
        let first = context.datasets["d"][0].clone();
        let first_id = context.graph.borrow().tuple_id(&first);
        set(&context, "kind", R::string("string"));
        refresh(&mut context, &spec, &mut budget).unwrap();
        let next = &context.datasets["d"][0];
        assert_eq!(context.datasets["t"][0], source);
        assert_ne!(*next, first);
        assert_ne!(context.graph.borrow().tuple_id(next), first_id);
        assert_eq!(first.field("copy"), R::Number(2.));
        assert_eq!(next.field("copy"), R::string("2"));
    }
    #[test]
    fn reparsed_aggregate_removals_read_the_live_tuple_before_readdition() {
        // Vega 6.5 removes true (1) from sum 2, then adds true (1): sum remains 2.
        let mut budget = Budget::new(100000, 10000);
        let (spec, mut context) = context(
            r#"{"signals":[{"name":"kind","value":"number"}],"data":[{"name":"t","values":[{"x":"2"}],"format":{"parse":{"x":{"signal":"kind"}}}},{"name":"a","source":"t","transform":[{"type":"aggregate","fields":["x"],"ops":["sum"],"as":["sum"]}]}]}"#,
            &mut budget,
        );
        let before = context.datasets["a"][0].clone();
        let id = context.graph.borrow().tuple_id(&before);
        set(&context, "kind", R::string("boolean"));
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_eq!(context.datasets["t"][0].field("x"), R::Bool(true));
        assert_eq!(context.datasets["a"][0].field("sum"), R::Number(2.));
        assert_eq!(
            context.graph.borrow().tuple_id(&context.datasets["a"][0]),
            id
        );
    }
    #[test]
    fn property_reload_retains_trigger_insertions_in_collect_order() {
        let mut budget = Budget::new(1000000, 10000);
        let (spec, mut context) = context(
            r#"{"signals":[{"name":"prop","value":"a"},{"name":"go","value":0}],"data":[{"name":"t","values":{"a":[{"x":1}],"b":[{"x":2}]},"format":{"property":{"signal":"prop"}},"on":[{"trigger":"go>0","insert":"{x:go+10}"}]}]}"#,
            &mut budget,
        );
        let original = context.datasets["t"][0].clone();
        for (name, value, expected) in [
            ("go", R::Number(1.), vec![1., 11.]),
            ("prop", R::string("b"), vec![11., 2.]),
            ("go", R::Number(2.), vec![11., 2., 12.]),
            ("prop", R::string("a"), vec![11., 12., 1.]),
        ] {
            set(&context, name, value);
            refresh(&mut context, &spec, &mut budget).unwrap();
            assert_eq!(
                context.datasets["t"]
                    .iter()
                    .map(|row| row.field("x").number())
                    .collect::<Vec<_>>(),
                expected
            );
        }
        assert_eq!(context.datasets["t"][2], original);
    }
}

#[cfg(test)]
mod selection_planning_tests {
    use super::*;
    #[test]
    fn selection_indexes_follow_recorded_nested_and_enabled_guide_expressions() {
        let Value::Array(cases) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/selection-planning-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        for case in cases {
            let spec = case.get("spec").unwrap();
            let mut budget = Budget::new(1000000, 10000);
            let context = prepare(spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
            let Value::Array(expected) = case.get("expected").unwrap() else {
                panic!()
            };
            let root = expected.first().map(text).unwrap();
            assert_eq!(
                format!("rootResult:{}", context.signals["rootResult"].text()),
                root,
                "{}",
                text(case.get("name").unwrap())
            );
        }
    }
}

#[cfg(test)]
mod empty_values_tests {
    use super::*;
    #[test]
    fn literal_empty_values_ignore_reader_metadata_but_keep_whitespace_json_errors() {
        let cases = mcp_protocol_rust::json::parse(
            include_bytes!("../test/empty-values-reference.json"),
            Default::default(),
        )
        .unwrap();
        let Value::Array(cases) = cases else { panic!() };
        for case in cases {
            let mut data = case.get("data").unwrap().clone();
            set_field(&mut data, "name", string("t")).unwrap();
            let spec = crate::value::object([
                ("data".into(), Value::Array(vec![data])),
                (
                    "signals".into(),
                    case.get("signals")
                        .cloned()
                        .unwrap_or_else(|| Value::Array(vec![])),
                ),
            ]);
            let mut budget = Budget::new(100_000, 10000);
            let result = prepare(
                &spec,
                &Value::Null,
                &BTreeMap::from([("rows.json".into(), "[{\"from\":\"loader\"}]".into())]),
                &mut budget,
            );
            if case.get("error").is_some() {
                assert!(result.is_err(), "{}", text(case.get("name").unwrap()));
            } else {
                let context = result
                    .unwrap_or_else(|error| panic!("{}: {error}", text(case.get("name").unwrap())));
                let rows = Value::Array(
                    context.datasets["t"]
                        .iter()
                        .cloned()
                        .map(|row| row.into_value(&mut budget, 0).unwrap())
                        .collect(),
                );
                assert_eq!(&rows, case.get("rows").unwrap());
            }
        }
    }
    #[test]
    fn ignored_empty_value_format_signals_do_not_recreate_generated_tuples() {
        let spec=mcp_protocol_rust::json::parse(br#"{"signals":[{"name":"fmt","value":{"type":"json"}}],"data":[{"name":"t","values":"","format":{"signal":"fmt"},"transform":[{"type":"sequence","start":0,"stop":2}]}]}"#,Default::default()).unwrap();
        let mut budget = Budget::new(100_000, 10000);
        let mut context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let rows = context.datasets["t"].clone();
        let revision = context.revisions["t"];
        context.signals.insert("fmt".into(), R::Number(17.));
        refresh(&mut context, &spec, &mut budget).unwrap();
        assert_eq!(context.datasets["t"], rows);
        assert_eq!(context.revisions["t"], revision);
    }
}
#[cfg(test)]
mod raw_domain_tests {
    use super::*;

    fn parse(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }

    #[test]
    fn raw_domain_signal_arrays_coerce_at_the_existing_numeric_owner() {
        let fixture = parse(include_str!("../test/domain-raw-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let Value::Array(inputs) = fixture.get("inputs").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let kind = text(case.get("kind").unwrap());
            let Value::Array(expected) = case.get("expected").unwrap() else {
                panic!()
            };
            for (input, expected) in inputs.iter().zip(expected) {
                let expression = text(input.get("expression").unwrap());
                let mut scale = parse(&format!(
                    r#"{{"name":"s","type":"{kind}","domain":[1,9],"domainMin":3,"domainMax":6,"domainMid":4,"zero":true,"nice":true,"range":[0,100]}}"#
                ));
                if kind == "pow" {
                    set_field(&mut scale, "exponent", Value::Number(2.)).unwrap();
                }
                set_field(
                    &mut scale,
                    "domainRaw",
                    crate::value::object([("signal".into(), string(&format!("[{expression},8]")))]),
                )
                .unwrap();
                let spec = crate::value::object([("scales".into(), Value::Array(vec![scale]))]);
                let mut budget = Budget::new(1_000_000, 1000);
                let context = prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
                let Value::Array(want) = expected.get("domain").unwrap() else {
                    panic!()
                };
                let domain = &context.scales["s"].domain;
                let exact = |a: f64, b: f64| a.to_bits() == b.to_bits() || a.is_nan() && b.is_nan();
                let actual = context
                    .scale("s", &R::Number(4.), &mut budget)
                    .unwrap()
                    .number();
                let mapped = number(expected.get("mapped").unwrap());
                let map_matches = exact(actual, mapped)
                    || matches!(kind.as_str(), "log" | "pow" | "sqrt" | "symlog")
                        && actual.is_finite()
                        && mapped.is_finite()
                        && actual != 0.
                        && mapped != 0.
                        && (actual - mapped).abs() <= 1e-10 * mapped.abs().max(1.);
                if !exact(actual, mapped) && map_matches {
                    eprintln!(
                        "raw mapping ULP {kind}/{} actual={actual:?} expected={mapped:?}",
                        text(input.get("id").unwrap())
                    );
                }
                if domain.len() != want.len()
                    || !domain
                        .iter()
                        .zip(want)
                        .all(|(a, b)| matches!(a, Value::Number(_)) && exact(number(a), number(b)))
                    || !map_matches
                {
                    failures.push(format!(
                        "{kind}/{} domain={domain:?} mapped={actual:?}",
                        text(input.get("id").unwrap())
                    ));
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn raw_domain_preserves_runtime_holes_cycles_shared_entries_and_scope() {
        let spec = parse(
            r#"{"scales":[{"name":"s","type":"linear","domain":[1,9],"domainRaw":{"signal":"input"},"range":[0,100],"zero":false}]}"#,
        );
        let mut setup = Budget::new(1_000_000, 1000);
        let mut object = R::object([]);
        object
            .set_field("self", object.clone(), &mut setup)
            .unwrap();
        let mut array = R::array(vec![]);
        array.set_field("0", array.clone(), &mut setup).unwrap();
        let mut hole = R::array(vec![]);
        hole.set_field("1", R::Number(8.), &mut setup).unwrap();
        let shared = R::array(vec![R::Number(2.)]);
        for scope in ["$", "nested"] {
            let mut context = RenderContext {
                scope: scope.into(),
                ..Default::default()
            };
            for (input, first, last) in [
                (R::array(vec![R::Undefined, R::Number(8.)]), f64::NAN, 8.),
                (R::array(vec![R::Null, R::Number(8.)]), 0., 8.),
                (R::array(vec![R::Number(-0.), R::Number(8.)]), -0., 8.),
                (hole.clone(), f64::NAN, 8.),
                (R::array(vec![shared.clone(), shared.clone()]), 2., 2.),
                (R::array(vec![object.clone(), R::Number(8.)]), f64::NAN, 8.),
                (R::array(vec![array.clone(), R::Number(8.)]), 0., 8.),
                (R::array(vec![R::string("2"), R::Number(8.)]), 2., 8.),
            ] {
                context.signals.insert("input".into(), input.clone());
                for _ in 0..2 {
                    initialize(&mut context, &spec, &BTreeMap::new(), &mut setup).unwrap();
                    for (v, e) in context.scales["s"].domain.iter().zip([first, last]) {
                        let a = number(v);
                        assert!(
                            matches!(v, Value::Number(_))
                                && (a.to_bits() == e.to_bits() || a.is_nan() && e.is_nan())
                        );
                    }
                    assert_eq!(context.signals["input"], input);
                }
            }
            context.signals.insert("input".into(), R::Bool(false));
            assert!(
                initialize(&mut context, &spec, &BTreeMap::new(), &mut setup)
                    .unwrap_err()
                    .contains("domainRaw must resolve to an array or null")
            );
            context.signals.insert(
                "input".into(),
                R::array(vec![R::string("3"), R::Number(8.)]),
            );
            initialize(&mut context, &spec, &BTreeMap::new(), &mut setup).unwrap();
            assert_eq!(
                context.scales["s"].domain,
                [Value::Number(3.), Value::Number(8.)]
            );
        }
        assert_eq!(hole.get("0"), None);
        assert_eq!(hole.get("1"), Some(R::Number(8.)));
        assert_eq!(object.get("self"), Some(object.clone()));
        assert_eq!(array.get("0"), Some(array.clone()));
        object.set_field("self", R::Null, &mut setup).unwrap();
        array.set_field("0", R::Null, &mut setup).unwrap();
    }

    #[test]
    fn raw_domain_precharges_items_and_numeric_coercion_then_recovers() {
        let spec = parse(
            r#"{"scales":[{"name":"s","domainRaw":{"signal":"input"},"range":[0,100],"zero":false}]}"#,
        );
        let input = R::array(vec![
            R::array(vec![R::string(format!("{}2", " ".repeat(2048)))]),
            R::Number(8.),
        ]);
        let run = |budget: &mut Budget| {
            let mut c = RenderContext::default();
            c.signals.insert("input".into(), input.clone());
            initialize(&mut c, &spec, &BTreeMap::new(), budget)?;
            Ok::<_, String>(c)
        };
        let mut measured = Budget::new(1_000_000, 1000);
        let actual = run(&mut measured).unwrap();
        let used = 1_000_000 - measured.remaining;
        assert!(used > 2048);
        assert_eq!(
            actual.scales["s"].domain,
            [Value::Number(2.), Value::Number(8.)]
        );
        assert!(
            run(&mut Budget::new(used - 1, 1000))
                .unwrap_err()
                .contains("operation limit")
        );
        let recovered = run(&mut Budget::new(used, 1000)).unwrap();
        assert_eq!(recovered.scales["s"].domain, actual.scales["s"].domain);
        assert_eq!(recovered.signals["input"], input);
        let large = R::array(vec![R::Number(2.); 64]);
        let mut c = RenderContext::default();
        c.signals.insert("input".into(), large.clone());
        assert!(
            initialize(
                &mut c,
                &spec,
                &BTreeMap::new(),
                &mut Budget::new(1_000_000, 63)
            )
            .unwrap_err()
            .contains("item limit")
        );
        initialize(
            &mut c,
            &spec,
            &BTreeMap::new(),
            &mut Budget::new(1_000_000, 64),
        )
        .unwrap();
        assert_eq!(c.scales["s"].domain.len(), 64);
        assert_eq!(c.signals["input"], large);
    }

    #[test]
    fn raw_domain_keeps_other_kinds_literal_arrays_and_outer_fallbacks() {
        for kind in [
            "ordinal",
            "band",
            "point",
            "threshold",
            "quantile",
            "bin-ordinal",
            "quantize",
            "identity",
            "sequential",
            "diverging",
        ] {
            let spec = parse(&format!(
                r#"{{"scales":[{{"name":"s","type":"{kind}","domainRaw":{{"signal":"['2',8]"}},"range":[0,100],"zero":false}}]}}"#
            ));
            let c = prepare(
                &spec,
                &Value::Null,
                &BTreeMap::new(),
                &mut Budget::new(100000, 1000),
            )
            .unwrap();
            assert_eq!(
                c.scales["s"].domain,
                vec![
                    if kind == "bin-ordinal" {
                        Value::Number(2.)
                    } else {
                        string("2")
                    },
                    Value::Number(8.)
                ],
                "{kind}"
            );
        }
        let literal = parse(r#"{"scales":[{"name":"s","domainRaw":[null,8],"range":[0,100]}]}"#);
        let c = prepare(
            &literal,
            &Value::Null,
            &BTreeMap::new(),
            &mut Budget::new(100000, 1000),
        )
        .unwrap();
        assert_eq!(c.scales["s"].domain, [Value::Null, Value::Number(8.)]);
        let spec = parse(
            r#"{"scales":[{"name":"s","domain":[1,8],"domainRaw":{"signal":"input"},"range":[0,100],"zero":false}]}"#,
        );
        for input in [R::Null, R::Undefined] {
            let mut c = RenderContext::default();
            c.signals.insert("input".into(), input);
            initialize(
                &mut c,
                &spec,
                &BTreeMap::new(),
                &mut Budget::new(100000, 1000),
            )
            .unwrap();
            assert_eq!(c.scales["s"].domain, [Value::Number(1.), Value::Number(8.)]);
        }
        for input in [
            R::Bool(false),
            R::Number(0.),
            R::Number(f64::NAN),
            R::string(""),
        ] {
            let mut c = RenderContext::default();
            c.signals.insert("input".into(), input);
            assert!(
                initialize(
                    &mut c,
                    &spec,
                    &BTreeMap::new(),
                    &mut Budget::new(100000, 1000)
                )
                .unwrap_err()
                .contains("domainRaw must resolve to an array or null")
            );
        }
    }
}

#[cfg(test)]
mod domain_option_tests {
    use super::*;

    fn parse(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }

    fn input(id: &str, budget: &mut Budget) -> R {
        match id {
            "undefined" => R::Undefined,
            "null" => R::Null,
            "string" => R::string("2"),
            "nested-null" => R::array(vec![R::array(vec![R::Null])]),
            "date" => R::Date(std::rc::Rc::new(std::cell::Cell::new(2.))),
            "bool" => R::Bool(true),
            "false" => R::Bool(false),
            "negative-zero" => R::Number(-0.),
            "nan" => R::Number(f64::NAN),
            "empty-string" => R::string(""),
            "empty-array" => R::array(vec![]),
            "hole" => {
                let mut value = R::array(vec![]);
                value.set_field("length", R::Number(1.), budget).unwrap();
                value
            }
            "shared" => {
                let value = R::array(vec![R::string("2")]);
                R::array(vec![value.clone(), value])
            }
            "cyclic-object" | "cyclic-array" => {
                let mut value = if id == "cyclic-object" {
                    R::object([])
                } else {
                    R::array(vec![])
                };
                value
                    .set_field(
                        if id == "cyclic-object" { "self" } else { "0" },
                        value.clone(),
                        budget,
                    )
                    .unwrap();
                value
            }
            "recovery" => R::Number(2.),
            _ => panic!("unknown input {id}"),
        }
    }

    fn expected(value: &Value) -> Value {
        if value.get("type").map(text).as_deref() == Some("number") {
            Value::Number(number(value.get("value").unwrap()))
        } else {
            value.clone()
        }
    }

    fn equal(a: &Value, b: &Value) -> bool {
        match (a, b) {
            (Value::Number(a), Value::Number(b)) => {
                a.to_bits() == b.to_bits() || a.is_nan() && b.is_nan()
            }
            _ => a == b,
        }
    }

    #[test]
    fn domain_options_order_original_values_before_numeric_setter() {
        let fixture = parse(include_str!("../test/domain-options-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let id = text(case.get("id").unwrap());
            let mut budget = Budget::new(1_000_000, 10_000);
            let held = input(&text(case.get("input").unwrap()), &mut budget);
            let mut context = RenderContext::default();
            context.signals.insert("input".into(), held.clone());
            if let Err(error) = initialize(
                &mut context,
                case.get("spec").unwrap(),
                &BTreeMap::new(),
                &mut budget,
            ) {
                failures.push(format!("{id}: {error}"));
                continue;
            }
            let Value::Array(want) = case.get("domain").unwrap() else {
                panic!()
            };
            let actual = &context.scales["s"].domain;
            if actual.len() != want.len()
                || !actual.iter().zip(want).all(|(a, b)| equal(a, &expected(b)))
            {
                failures.push(format!("{id}: domain {actual:?} != {want:?}"));
            }
            let mapped = context.scale("s", &R::Number(4.), &mut budget).unwrap();
            let want = case.get("mapped").unwrap();
            if want.get("type").map(text).as_deref() == Some("undefined") {
                if !matches!(mapped, R::Undefined) {
                    failures.push(format!("{id}: expected undefined map, {mapped:?}"));
                }
            } else {
                let want = expected(want);
                let actual = mapped.into_value(&mut budget, 0).unwrap();
                if !equal(&actual, &want) && case.get("mappedExclusion").is_none() {
                    failures.push(format!("{id}: map {actual:?} != {want:?}"));
                }
            }
            if !matches!(held, R::Number(n) if n.is_nan()) {
                assert_eq!(context.signals["input"], held, "{id} retained input");
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn domain_option_comparisons_coercion_and_insertion_prepay_and_recover() {
        for option in ["domainMin", "domainMax", "domainMid"] {
            let spec = parse(&format!(
                r#"{{"scales":[{{"name":"s","domain":["2","10"],"{option}":{{"signal":"input"}},"range":[0,100],"zero":false}}]}}"#
            ));
            for nested in [false, true] {
                let held = R::string(format!("{}3", " ".repeat(512)));
                let held = if nested {
                    R::array(vec![R::array(vec![held])])
                } else {
                    held
                };
                let run = |budget: &mut Budget| {
                    let mut context = RenderContext::default();
                    context.signals.insert("input".into(), held.clone());
                    initialize(&mut context, &spec, &BTreeMap::new(), budget)?;
                    Ok::<_, String>(context)
                };
                let mut budget = Budget::new(1_000_000, 1000);
                let context = run(&mut budget).unwrap();
                let used = 1_000_000 - budget.remaining;
                assert!(used > 512);
                assert!(
                    run(&mut Budget::new(used - 1, 1000))
                        .unwrap_err()
                        .contains("operation limit")
                );
                assert_eq!(
                    run(&mut Budget::new(used, 1000)).unwrap().scales["s"],
                    context.scales["s"]
                );
                let mut minimum = 1;
                while run(&mut Budget::new(1_000_000, minimum)).is_err() {
                    minimum += 1;
                    assert!(minimum < 100);
                }
                assert!(
                    run(&mut Budget::new(1_000_000, minimum - 1))
                        .unwrap_err()
                        .contains("item limit")
                );
                let mut recovered = context;
                let scale = recovered.scales["s"].clone();
                recovered.signals.insert("input".into(), R::Number(4.));
                assert!(
                    initialize(
                        &mut recovered,
                        &spec,
                        &BTreeMap::new(),
                        &mut Budget::new(1, 1000)
                    )
                    .is_err()
                );
                assert_eq!(recovered.scales["s"], scale);
                initialize(
                    &mut recovered,
                    &spec,
                    &BTreeMap::new(),
                    &mut Budget::new(1_000_000, 1000),
                )
                .unwrap();
                assert!(recovered.scales["s"].domain.contains(&Value::Number(4.)));
                eprintln!("{option} nested={nested} exact operations={used} items={minimum}");
            }
        }
    }
}

#[cfg(test)]
mod temporal_domain_tests {
    use super::*;

    fn parse(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }

    fn input(value: &Value, budget: &mut Budget) -> R {
        match value.get("type").map(text).as_deref() {
            Some("date") => R::Date(std::rc::Rc::new(std::cell::Cell::new(
                input(value.get("value").unwrap(), budget).number(),
            ))),
            Some("number") => R::Number(number(value.get("value").unwrap())),
            _ => R::from_value(value, budget, 0).unwrap(),
        }
    }

    fn exact(a: f64, b: f64) -> bool {
        a.to_bits() == b.to_bits() || a.is_nan() && b.is_nan()
    }

    #[test]
    fn temporal_domain_setter_rounds_after_options_without_time_clip() {
        let fixture = parse(include_str!("../test/temporal-domain-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let id = text(case.get("id").unwrap());
            let mut budget = Budget::new(1_000_000, 10_000);
            let held = input(case.get("input").unwrap(), &mut budget);
            let mut context = RenderContext::default();
            context.signals.insert("input".into(), held.clone());
            initialize(
                &mut context,
                case.get("spec").unwrap(),
                &BTreeMap::new(),
                &mut budget,
            )
            .unwrap();
            let Value::Array(want) = case.get("setterDomain").unwrap() else {
                panic!()
            };
            let actual = &context.scales["s"].domain;
            if actual.len() != want.len()
                || !actual
                    .iter()
                    .zip(want)
                    .all(|(a, b)| exact(number(a), input(b, &mut budget).number()))
            {
                failures.push(format!("{id}: stored domain {actual:?} != {want:?}"));
            }
            let mapped = context.scale("s", &R::Number(4.), &mut budget).unwrap();
            let expected = input(case.get("mapped").unwrap(), &mut budget).number();
            if !exact(mapped.number(), expected) {
                failures.push(format!("{id}: map {:?} != {expected:?}", mapped.number()));
            }
            if !matches!(held,R::Number(n) if n.is_nan()) {
                assert_eq!(context.signals["input"], held, "{id} retained identity");
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn temporal_date_payload_bypasses_rounding_at_both_setter_owners() {
        for kind in ["time", "utc", "linear", "log", "pow", "sqrt", "symlog"] {
            for raw in [false, true] {
                let spec = parse(&format!(
                    r#"{{"scales":[{{"name":"s","type":"{kind}","{}":{{"signal":"[input,8]"}},"range":[0,100],"zero":false}}]}}"#,
                    if raw { "domainRaw" } else { "domain" }
                ));
                let mut context = RenderContext::default();
                let held = R::Date(std::rc::Rc::new(std::cell::Cell::new(0.5)));
                context.signals.insert("input".into(), held.clone());
                initialize(
                    &mut context,
                    &spec,
                    &BTreeMap::new(),
                    &mut Budget::new(1_000_000, 1000),
                )
                .unwrap();
                assert!(
                    exact(number(&context.scales["s"].domain[0]), 0.5),
                    "{kind} raw={raw}"
                );
                assert_eq!(context.signals["input"], held);
                context.signals.insert("input".into(), R::Number(0.5));
                initialize(
                    &mut context,
                    &spec,
                    &BTreeMap::new(),
                    &mut Budget::new(1_000_000, 1000),
                )
                .unwrap();
                let expected = if matches!(kind, "time" | "utc") {
                    1.
                } else {
                    0.5
                };
                assert!(
                    exact(number(&context.scales["s"].domain[0]), expected),
                    "{kind} raw={raw} Number"
                );
            }
        }
    }

    #[test]
    fn temporal_setter_rounding_precharges_coercion_and_recovers() {
        for kind in ["time", "utc"] {
            for route in ["domain", "domainRaw", "domainMid"] {
                let spec = parse(&format!(
                    r#"{{"scales":[{{"name":"s","type":"{kind}",{}"{route}":{{"signal":"{}"}},"range":[0,100],"zero":false}}]}}"#,
                    if route == "domain" {
                        ""
                    } else {
                        "\"domain\":[1,8],"
                    },
                    if route == "domainMid" {
                        "input"
                    } else {
                        "[input,8]"
                    }
                ));
                let held = R::array(vec![R::array(vec![R::string(format!(
                    "{}0.5",
                    " ".repeat(512)
                ))])]);
                let run = |budget: &mut Budget| {
                    let mut context = RenderContext::default();
                    context.signals.insert("input".into(), held.clone());
                    initialize(&mut context, &spec, &BTreeMap::new(), budget)?;
                    Ok::<_, String>(context)
                };
                let mut budget = Budget::new(1_000_000, 1000);
                let context = run(&mut budget).unwrap();
                let used = 1_000_000 - budget.remaining;
                assert!(used > 512);
                assert!(
                    run(&mut Budget::new(used - 1, 1000))
                        .unwrap_err()
                        .contains("operation limit")
                );
                assert_eq!(
                    run(&mut Budget::new(used, 1000)).unwrap().scales["s"],
                    context.scales["s"]
                );
                let mut minimum = 1;
                while run(&mut Budget::new(1_000_000, minimum)).is_err() {
                    minimum += 1;
                    assert!(minimum < 100);
                }
                assert!(
                    run(&mut Budget::new(1_000_000, minimum - 1))
                        .unwrap_err()
                        .contains("item limit")
                );
                let mut recovered = context;
                let scale = recovered.scales["s"].clone();
                recovered.signals.insert("input".into(), R::Number(4.5));
                assert!(
                    initialize(
                        &mut recovered,
                        &spec,
                        &BTreeMap::new(),
                        &mut Budget::new(1, 1000)
                    )
                    .is_err()
                );
                assert_eq!(recovered.scales["s"], scale);
                initialize(
                    &mut recovered,
                    &spec,
                    &BTreeMap::new(),
                    &mut Budget::new(1_000_000, 1000),
                )
                .unwrap();
                assert!(recovered.scales["s"].domain.contains(&Value::Number(5.)));
                eprintln!("{kind}/{route} exact operations={used} items={minimum}");
            }
        }
    }
}
