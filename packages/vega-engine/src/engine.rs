use crate::{
    Budget,
    context::{RenderContext, Resource},
    expression::RuntimeValue as R,
    prepare, render, styles,
    value::{Value, number, set_field, text},
};
use std::collections::BTreeMap;

#[derive(Default)]
pub struct View {
    spec: Option<Value>,
    options: Option<Value>,
    context: Option<RenderContext>,
    pending: Option<(RenderContext, Budget)>,
    pub(crate) input_accepted: bool,
    input_ids: Vec<u64>,
    pub(crate) failure_sync: Option<Vec<u8>>,
}

pub fn render_request(request: &[u8]) -> Result<Vec<u8>, String> {
    View::default().render_request(request)
}

// Keep only the depth consumed by the default browser tooltip formatter. In
// particular, an item-valued tooltip must not export its mark/scene graph.
fn presentation_value(value: &R, depth: u8, budget: &mut Budget) -> Result<R, String> {
    budget.charge(1)?;
    match value {
        R::Array(values) if depth < 2 => {
            let values = values.borrow();
            budget.items(values.values.len())?;
            budget.charge(values.values.len())?;
            Ok(R::array(
                values
                    .values
                    .iter()
                    .enumerate()
                    .map(|(index, value)| {
                        if values.holes.contains(&index) {
                            Ok(R::Undefined)
                        } else {
                            presentation_value(value, 2, budget)
                        }
                    })
                    .collect::<Result<_, _>>()?,
            ))
        }
        R::Array(_) => Ok(R::string("[…]")),
        R::Object(_) | R::Color(_) | R::Regex(_) | R::Accessor(_) | R::Set(_) if depth > 0 => {
            Ok(R::string("{…}"))
        }
        R::Object(values) => {
            let values = values.borrow();
            budget.items(values.len())?;
            budget.charge(values.len())?;
            let values = values
                .iter()
                .map(|(key, value)| {
                    budget.charge(key.len())?;
                    Ok((key.clone(), presentation_value(value, 1, budget)?))
                })
                .collect::<Result<_, String>>()?;
            Ok(R::Object(std::rc::Rc::new(std::cell::RefCell::new(values))))
        }
        R::Color(_) | R::Regex(_) | R::Accessor(_) | R::Set(_) => {
            let values = value
                .enumerable_fields(budget)?
                .into_iter()
                .map(|(key, value)| Ok((key, presentation_value(&value, 1, budget)?)))
                .collect::<Result<_, String>>()?;
            Ok(R::Object(std::rc::Rc::new(std::cell::RefCell::new(values))))
        }
        R::String(value) => {
            budget.charge(value.len())?;
            budget.items(value.len())?;
            Ok(R::String(value.clone()))
        }
        _ => Ok(value.clone()),
    }
}

fn sync_graph(
    context: &RenderContext,
    input_ids: &[u64],
    budget: &mut Budget,
) -> Result<Value, String> {
    budget.charge(input_ids.len())?;
    budget.items(input_ids.len())?;
    let mut graph = context.graph.borrow_mut();
    graph.collect(budget)?;
    let values = R::array(graph.exported_values(budget)?);
    let live_graph = graph.encode(&values, budget)?;
    drop(values);
    let live_ids = graph.live_ids(budget)?;
    drop(graph);
    let image_resources = render::image::metadata(context, budget)?;
    let dataflow = context.dataflow.borrow();
    budget.charge(dataflow.len())?;
    budget.items(dataflow.len())?;
    let mut resources = Vec::new();
    for node in dataflow.values() {
        if let Some(load) = &node.load {
            budget.charge(load.key.len())?;
            resources.push(crate::value::string(&load.key));
        }
    }
    Ok(crate::value::object([
        ("dataResources".into(), Value::Array(resources)),
        ("imageResources".into(), image_resources),
        ("liveGraph".into(), live_graph),
        (
            "liveIds".into(),
            Value::Array(
                live_ids
                    .into_iter()
                    .map(|id| Value::Number(id as f64))
                    .collect(),
            ),
        ),
        (
            "inputIds".into(),
            Value::Array(
                input_ids
                    .iter()
                    .map(|id| Value::Number(*id as f64))
                    .collect(),
            ),
        ),
    ]))
}

fn sync_signals(context: &RenderContext, budget: &mut Budget) -> Result<Option<Value>, String> {
    Ok(if let Some(state) = &context.state {
        let state = state.borrow();
        let mut count = state.signals.len();
        budget.items(count)?;
        budget.charge(count)?;
        for values in state.signals.values() {
            count = count.saturating_add(values.len());
            budget.items(count)?;
            budget.charge(values.len())?;
        }
        let signals = R::object(state.signals.iter().map(|(scope, values)| {
            (
                scope.clone(),
                R::object(values.iter().map(|(name, saved)| {
                    let value = if scope == &context.scope {
                        context.signals.get(name).unwrap_or(saved)
                    } else {
                        saved
                    };
                    (name.clone(), value.clone())
                })),
            )
        }));
        Some(context.graph.borrow_mut().encode(&signals, budget)?)
    } else {
        None
    })
}

impl View {
    #[cfg(any(test, target_arch = "wasm32"))]
    pub(crate) fn resource_update(&mut self, url: &str) -> Result<Vec<u8>, String> {
        let max_output = self
            .options
            .as_ref()
            .and_then(|options| options.get("limits"))
            .and_then(|limits| limits.get("maxOutputBytes"))
            .map(number)
            .unwrap_or(64. * 1024. * 1024.) as usize;
        let (context, budget) = self
            .pending
            .as_mut()
            .ok_or("Missing resource continuation")?;
        let data_resource = if let Some(source) = url
            .strip_prefix("\0data:")
            .or_else(|| url.strip_prefix("\0image:"))
        {
            budget.charge(source.len())?;
            Some(
                mcp_protocol_rust::json::parse(source.as_bytes(), Default::default())
                    .map_err(|error| error.to_string())?,
            )
        } else {
            None
        };
        let signals_graph = sync_signals(context, budget)?;
        let mut response = sync_graph(context, &self.input_ids, budget)?;
        if let Some(signals) = signals_graph {
            set_field(&mut response, "signalsGraph", signals)?;
        }
        if let Some(resource) = data_resource {
            set_field(
                &mut response,
                "url",
                resource
                    .get("url")
                    .ok_or("Missing data resource URL")?
                    .clone(),
            )?;
            set_field(&mut response, "key", crate::value::string(url))?;
            if url.starts_with("\0image:") {
                let parsed = render::image::parse(url, budget)?;
                let id = parsed.item.ok_or("Missing image resource item")?;
                let item = context
                    .graph
                    .borrow()
                    .live_value(id)
                    .ok_or("Missing image scene item")?;
                let path =
                    render::image::path(&item, budget)?.ok_or("Detached image scene item")?;
                set_field(&mut response, "item", Value::Number(id as f64))?;
                set_field(
                    &mut response,
                    "path",
                    Value::Array(path.into_iter().map(|n| Value::Number(n as f64)).collect()),
                )?;
            } else {
                set_field(
                    &mut response,
                    "dataset",
                    resource
                        .get("dataset")
                        .ok_or("Missing data resource dataset")?
                        .clone(),
                )?;
            }
        } else {
            set_field(&mut response, "url", crate::value::string(url))?;
        }
        set_field(
            &mut response,
            "remainingOperations",
            Value::Number(budget.remaining as f64),
        )?;
        let output = mcp_protocol_rust::json::stringify(&response).into_bytes();
        if output.len() > max_output {
            return Err("Vega output byte limit exceeded".into());
        }
        Ok(output)
    }

    pub fn render_request(&mut self, request: &[u8]) -> Result<Vec<u8>, String> {
        self.failure_sync = None;
        let request = mcp_protocol_rust::json::parse(
            request,
            mcp_protocol_rust::json::Limits {
                max_bytes: 64 * 1024 * 1024,
                max_depth: 128,
                max_nodes: 2_000_000,
            },
        )
        .map_err(|e| e.to_string())?;
        if request.get("action").is_none() {
            self.input_accepted = false;
            self.input_ids.clear();
        }
        let svg_namespace = match request.get("svgNamespace") {
            None => None,
            Some(Value::Number(n))
                if *n >= 1. && *n <= 9_007_199_254_740_991. && n.fract() == 0. =>
            {
                Some(*n)
            }
            _ => return Err("Invalid Vega SVG namespace".into()),
        };
        let options = request
            .get("options")
            .or(self.options.as_ref())
            .cloned()
            .unwrap_or(Value::Null);
        let limits = options.get("limits").unwrap_or(&Value::Null);
        let limit = |name: &str, default: usize| -> Result<usize, String> {
            match limits.get(name) {
                None => Ok(default),
                Some(Value::Number(n))
                    if n.is_finite() && *n >= 0. && n.fract() == 0. && *n <= usize::MAX as f64 =>
                {
                    Ok(*n as usize)
                }
                _ => Err(format!("Invalid {name}")),
            }
        };
        let max_operations = limit("maxOperations", 10_000_000)?;
        let max_items = limit("maxItems", 1_000_000)?;
        let max_output = limit("maxOutputBytes", 64 * 1024 * 1024)?;
        let max_pixels = limit("maxPixels", 16_777_216)?;
        let resume =
            request.get("options").and_then(|o| o.get("resume")) == Some(&Value::Bool(true));
        let pending_budget = self
            .pending
            .as_ref()
            .filter(|_| resume)
            .map(|(_, budget)| budget);
        let mut budget = Budget::new(
            pending_budget.map_or(max_operations, |budget| {
                budget.remaining.min(max_operations)
            }),
            pending_budget.map_or(max_items, |budget| budget.max_items.min(max_items)),
        );
        budget.charge(1)?;
        if let Some(action) = request.get("action") {
            if text(action) == "recover" {
                if let Some((context, _)) = self.pending.take() {
                    self.context = Some(context);
                }
                let ids = self
                    .context
                    .as_ref()
                    .map(|context| context.graph.borrow().live_ids(&mut budget))
                    .transpose()?
                    .unwrap_or_default();
                budget.charge(ids.len().saturating_add(self.input_ids.len()))?;
                budget.items(self.input_ids.len())?;
                let mut response = crate::value::object([
                    (
                        "liveIds".into(),
                        Value::Array(ids.into_iter().map(|id| Value::Number(id as f64)).collect()),
                    ),
                    (
                        "inputIds".into(),
                        Value::Array(
                            self.input_ids
                                .iter()
                                .map(|id| Value::Number(*id as f64))
                                .collect(),
                        ),
                    ),
                    ("inputAccepted".into(), Value::Bool(self.input_accepted)),
                    ("initialized".into(), Value::Bool(self.context.is_some())),
                ]);
                if self.input_accepted
                    && request.get("values") == Some(&Value::Bool(true))
                    && let Some(context) = &self.context
                {
                    let Value::Object(fields) = sync_graph(context, &self.input_ids, &mut budget)?
                    else {
                        unreachable!()
                    };
                    for (key, value) in fields {
                        set_field(&mut response, &String::from_utf16_lossy(&key), value)?;
                    }
                }
                if response.get("imageResources").is_none()
                    && let Some(context) = &self.context
                {
                    set_field(
                        &mut response,
                        "imageResources",
                        render::image::metadata(context, &mut budget)?,
                    )?;
                }
                set_field(
                    &mut response,
                    "remainingOperations",
                    Value::Number(budget.remaining as f64),
                )?;
                let output = mcp_protocol_rust::json::stringify(&response).into_bytes();
                if output.len() > max_output {
                    return Err("Vega output byte limit exceeded".into());
                }
                return Ok(output);
            }
            if text(action) == "presentation" {
                let id = request.get("item").map(text).unwrap_or_default();
                budget.charge(id.len())?;
                let item = self
                    .context
                    .as_ref()
                    .and_then(|context| context.scene.borrow().get(&id).cloned());
                let mut values = vec![R::Undefined, R::Undefined];
                if let Some(R::Object(fields)) = item {
                    let fields = fields.borrow();
                    budget.charge(fields.len())?;
                    for (key, value) in fields.iter() {
                        let index = if key.iter().copied().eq("tooltip".encode_utf16()) {
                            0
                        } else if key.iter().copied().eq("cursor".encode_utf16()) {
                            1
                        } else {
                            continue;
                        };
                        values[index] = presentation_value(value, 0, &mut budget)?;
                    }
                }
                let graph = crate::expression::transport::encode(&R::array(values), &mut budget)?;
                let response = crate::value::object([
                    ("graph".into(), graph),
                    (
                        "remainingOperations".into(),
                        Value::Number(budget.remaining as f64),
                    ),
                ]);
                let output = mcp_protocol_rust::json::stringify(&response).into_bytes();
                if output.len() > max_output {
                    return Err("Vega output byte limit exceeded".into());
                }
                return Ok(output);
            }
            if text(action) != "invoke" {
                return Err("Unknown Vega runtime action".into());
            }
            // Closed accessors can outlive their originating View. Rehydrate a
            // bounded snapshot without changing the retained rendering graph.
            let mut graph = crate::expression::transport::GraphTracker::default();
            let input = graph.decode(
                request.get("graph").ok_or("Missing invocation graph")?,
                &mut budget,
            )?;
            let input_ids = graph.take_decoded_ids();
            let R::Array(values) = input else {
                return Err("Invocation requires an argument array".into());
            };
            let values = values.borrow();
            let (accessor, args) = values
                .values
                .split_first()
                .ok_or("Missing callable accessor")?;
            let value = accessor.invoke(args, &mut budget)?;
            budget.charge(input_ids.len())?;
            let response = if let Some(index) = input_ids
                .iter()
                .position(|id| graph.live_value(*id).as_ref() == Some(&value))
            {
                crate::value::object([("inputRef".into(), Value::Number(index as f64))])
            } else {
                crate::expression::transport::encode(&value, &mut budget)?
            };
            let output = mcp_protocol_rust::json::stringify(&response).into_bytes();
            if output.len() > max_output {
                return Err("Vega output byte limit exceeded".into());
            }
            return Ok(output);
        }
        let mut spec = request
            .get("spec")
            .or(self.spec.as_ref())
            .ok_or("Missing Vega specification")?
            .clone();
        if let Some(defaults) = options.get("config") {
            let mut config = spec
                .get("config")
                .cloned()
                .unwrap_or_else(|| Value::Object(vec![]));
            prepare::merge_config(&mut config, defaults);
            set_field(&mut spec, "config", config)?;
        }
        let files = match request.get("files") {
            Some(Value::Object(files)) => {
                budget.items(files.len())?;
                files
                    .iter()
                    .map(|(name, value)| {
                        crate::value::work(value, &mut budget, 0)?;
                        budget.charge(name.len())?;
                        let name = String::from_utf16_lossy(name);
                        let resource = match value {
                            Value::String(source) => {
                                Resource::Text(String::from_utf16_lossy(source))
                            }
                            Value::Object(fields)
                                if (name.starts_with("\0data:")
                                    || name.starts_with("\0image:"))
                                    && fields.len() == 1 =>
                            {
                                let Some(Value::String(error)) = value.get("error") else {
                                    return Err("Invalid Vega data resource receipt".to_owned());
                                };
                                Resource::Failed(String::from_utf16_lossy(error))
                            }
                            _ => return Err("Invalid Vega resource receipt".to_owned()),
                        };
                        Ok((name, resource))
                    })
                    .collect::<Result<BTreeMap<_, _>, String>>()?
            }
            _ => BTreeMap::new(),
        };
        render::image::validate(files.keys(), &mut budget)?;
        let pending = self.pending.take().filter(|_| resume);
        let mut context = if let Some((context, _)) = pending {
            budget.graph = Some(context.graph.clone());
            render::image::update(&context, files, &mut budget)?;
            if let Some(graph) = options.get("resumeGraph") {
                context.graph.borrow_mut().decode(graph, &mut budget)?;
                self.input_ids = context.graph.borrow_mut().take_decoded_ids();
            }
            self.input_accepted = true;
            context
        } else if let Some(mut context) = self.context.clone() {
            budget.graph = Some(context.graph.clone());
            render::image::update(&context, files, &mut budget)?;
            let mut event =
                R::from_value(options.get("event").unwrap_or(&Value::Null), &mut budget, 0)?;
            let item = event.field("item.id");
            if let Some(item) = context.scene.borrow().get(&item.text()).cloned() {
                event.set_field("item", item, &mut budget)?;
            }
            context.event = event.clone();
            if let Some(shared) = &context.state {
                let mut state = shared.borrow_mut();
                state.event = event;
                state.processed.clear();
                state.streams.remove("consume");
                state.consumed_events.clear();
                state.dirty = false;
                match state.event.get("type").map(|v| v.text()).as_deref() {
                    Some("pointerover" | "mouseover") => {
                        state.hover = state
                            .event
                            .get("item")
                            .and_then(|item| item.get("id"))
                            .map(|v| v.text())
                    }
                    Some("pointerout" | "mouseout") => state.hover = None,
                    _ => (),
                }
            }
            let signals = if let Some(graph) = options.get("inputGraph") {
                // Exported values are mutable independently of signal setters.
                // Hydrate native-held values before evaluating dependent updates.
                let input = context.graph.borrow_mut().decode(graph, &mut budget)?;
                input.get("changes").ok_or("Missing input graph changes")?
            } else if let Some(graph) = options.get("signalsGraph") {
                context.graph.borrow_mut().decode(graph, &mut budget)?
            } else {
                R::from_value(
                    options.get("signals").unwrap_or(&Value::Null),
                    &mut budget,
                    0,
                )?
            };
            if let R::Object(signals) = signals {
                for (name, value) in signals.borrow().iter() {
                    let name = String::from_utf16_lossy(name);
                    if name == crate::data::identifier::COUNTER_NAME {
                        context.identifiers.borrow_mut().counter = value.clone();
                    }
                    let different = context.signals.get(&name) != Some(value);
                    let force = options.get("forceSignals").is_some_and(|names| {
                        matches!(names, Value::Array(names) if names.iter().any(|n| text(n) == name))
                    });
                    if different || force {
                        match name.as_str() {
                            "width" => context.width = value.number(),
                            "height" => context.height = value.number(),
                            _ => (),
                        }
                    }
                    context.signals.insert(name.clone(), value.clone());
                    if let Some(state) = &context.state {
                        let mut state = state.borrow_mut();
                        state
                            .signals
                            .entry("$".into())
                            .or_default()
                            .insert(name.clone(), value.clone());
                        if different || force {
                            state
                                .pending_signals
                                .entry("$".into())
                                .or_default()
                                .insert(name.clone());
                        }
                        if force {
                            state.force_signal("$", &name);
                        }
                    }
                }
            }
            self.input_ids = context.graph.borrow_mut().take_decoded_ids();
            self.input_accepted = true;
            if context.event.field("type").text() == "__vega_force" {
                let ticked: Result<(), String> = (|| {
                    let mut changes = std::collections::BTreeMap::new();
                    for (key, force) in context.force_states.borrow_mut().iter_mut() {
                        if force.tick(&mut budget)? {
                            for name in force.affected_datasets() {
                                let resume =
                                    (name == force.dataset).then(|| (force.index, key.clone()));
                                changes
                                    .entry((force.scope.clone(), name.to_owned()))
                                    .and_modify(|old: &mut Option<(usize, String)>| {
                                        *old = match (old.take(), resume.clone()) {
                                            (Some(a), Some(b)) => {
                                                Some(if a.0 < b.0 { a } else { b })
                                            }
                                            _ => None,
                                        };
                                    })
                                    .or_insert(resume);
                            }
                            if let (Some(signal), Some(state)) = (&force.signal, &context.state) {
                                state
                                    .borrow_mut()
                                    .pending_signals
                                    .entry(force.scope.clone())
                                    .or_default()
                                    .insert(signal.clone());
                            }
                        }
                    }
                    for ((scope, name), resume) in changes {
                        prepare::force_changed(&mut context, &scope, &name, resume);
                    }
                    Ok(())
                })();
                if let Err(error) = ticked {
                    self.context = Some(context);
                    return Err(error);
                }
            }
            context
        } else {
            let context = prepare::create_context(&spec, &options, files, &mut budget)?;
            self.input_ids = context.graph.borrow_mut().take_decoded_ids();
            self.input_accepted = true;
            context
        };
        if let Some(namespace) = svg_namespace {
            context.svg_prefix = format!("view-{namespace:.0}-");
            budget.charge(context.svg_prefix.len())?;
        }
        if request.get("resize") == Some(&Value::Bool(true))
            && let Some(viewport) = context.viewport.as_mut()
        {
            viewport.resize = true;
        }
        drop(request);
        self.spec = Some(spec.clone());
        self.options = Some(options.clone());
        let rendered: Result<String, String> = (|| {
            context.set_environment(
                options.get("environment").unwrap_or(&Value::Null),
                &mut budget,
            )?;
            prepare::refresh(&mut context, &spec, &mut budget)?;
            let mut svg = render::render(&spec, &mut context, &mut budget)?;
            for _ in 0..16 {
                let Some(state) = context
                    .state
                    .as_ref()
                    .filter(|state| state.borrow().dirty)
                    .cloned()
                else {
                    break;
                };
                state.borrow_mut().dirty = false;
                // Keep the event marked as processed while propagating an outer update.
                prepare::refresh(&mut context, &spec, &mut budget)?;
                svg = render::render(&spec, &mut context, &mut budget)?;
            }
            if context
                .state
                .as_ref()
                .is_some_and(|state| state.borrow().dirty)
            {
                return Err("Cyclic outer signal update".into());
            }
            Ok(svg)
        })();
        let mut svg = match rendered {
            Ok(svg) => svg,
            Err(error) => {
                if error.starts_with("\0load:")
                    || error.starts_with("\0data:")
                    || error.starts_with("\0image:")
                {
                    // Continue this pulse after the host supplies its resource.
                    // In particular, keep event-handler acknowledgements and input graph IDs.
                    self.pending = Some((context, budget));
                } else {
                    self.context = Some(context);
                    if self.input_accepted
                        && options.get("interactive") == Some(&Value::Bool(true))
                        && options.get("format").map(text).as_deref() == Some("view")
                    {
                        // Publish accepted writes only if the failed pulse can still
                        // afford the snapshot. The original error remains authoritative.
                        self.failure_sync = (|| {
                            let context = self.context.as_ref().unwrap();
                            let signals = sync_signals(context, &mut budget)?;
                            let mut response = sync_graph(context, &self.input_ids, &mut budget)?;
                            if let Some(signals) = signals {
                                set_field(&mut response, "signalsGraph", signals)?;
                            }
                            set_field(&mut response, "inputAccepted", Value::Bool(true))?;
                            set_field(&mut response, "initialized", Value::Bool(true))?;
                            set_field(&mut response, "remainingOperations", Value::Number(0.))?;
                            // Prepay serialization and host decoding before publishing.
                            crate::value::work(&response, &mut budget, 0)?;
                            set_field(
                                &mut response,
                                "remainingOperations",
                                Value::Number(budget.remaining as f64),
                            )?;
                            let output = mcp_protocol_rust::json::stringify(&response).into_bytes();
                            if output.len() > max_output.saturating_sub(error.len()) {
                                return Err("Vega output byte limit exceeded".to_owned());
                            }
                            Ok(output)
                        })()
                        .ok();
                    }
                }
                return Err(error);
            }
        };
        self.context = Some(context);
        let context = self.context.as_ref().unwrap();
        if let Some(state) = &context.state {
            let mut state = state.borrow_mut();
            let signals = state.signals.entry(context.scope.clone()).or_default();
            for name in ["width", "height"] {
                budget.charge(name.len() + 1)?;
                budget.items(signals.len() + usize::from(!signals.contains_key(name)))?;
                signals.insert(name.into(), context.signals[name].clone());
            }
        }
        let scale = options.get("scale").map(number).unwrap_or(1.);
        let ppi = options.get("ppi").map(number).unwrap_or(72.);
        if !scale.is_finite() || scale <= 0. || !ppi.is_finite() || ppi <= 0. {
            return Err("Scale and PPI must be positive finite numbers".into());
        }
        let format = options
            .get("format")
            .map(text)
            .unwrap_or_else(|| "svg".into());
        let mut dimensions = svg_renderer_rust::xml::parse_with_budget(&svg, &mut budget.remaining)
            .map_err(str::to_owned)?;
        let width = dimensions
            .attribute("width")
            .unwrap_or("0")
            .parse::<f64>()
            .map_err(|_| "Invalid SVG width")?;
        let height = dimensions
            .attribute("height")
            .unwrap_or("0")
            .parse::<f64>()
            .map_err(|_| "Invalid SVG height")?;
        let pixel_scale = scale * if format == "png" { ppi / 72. } else { 1. };
        if (width * pixel_scale).ceil() * (height * pixel_scale).ceil() > max_pixels as f64 {
            return Err("Vega pixel limit exceeded".into());
        }
        if format == "svg" && scale != 1. {
            // Retain the plot's viewBox while changing only the exported size.
            budget.charge(svg.len())?;
            dimensions.set_attribute("width", (width * scale).to_string());
            dimensions.set_attribute("height", (height * scale).to_string());
            svg = dimensions.serialize();
        }
        drop(dimensions);
        {
            let roots = R::array(
                context
                    .signals
                    .values()
                    .cloned()
                    .chain(context.datasets.values().flatten().cloned())
                    .chain(context.scene.borrow().values().cloned())
                    .chain(std::iter::once(context.event.clone()))
                    .collect(),
            );
            context.graph.borrow_mut().track(&roots, &mut budget)?;
        }
        let mut view_output = None;
        let mut output = match format.as_str() {
            "view" => {
                view_output = Some(crate::value::object([
                    ("svg".into(), crate::value::string(&svg)),
                    ("state".into(), {
                        let mut state = context
                            .state
                            .as_ref()
                            .map(|state| state.borrow().value(&mut budget))
                            .transpose()?
                            .unwrap_or_else(|| crate::value::object([]));
                        set_field(
                            &mut state,
                            "forceActive",
                            Value::Bool(
                                context
                                    .force_states
                                    .borrow()
                                    .values()
                                    .any(|force| force.active()),
                            ),
                        )?;
                        state
                    }),
                ]));
                Vec::new()
            }
            "svg" => svg.into_bytes(),
            "png" | "pdf" => {
                let fonts = styles::font_faces()?;
                let raster_options = svg_renderer_rust::raster::Options {
                    scale: pixel_scale,
                    max_pixels,
                    max_operations: budget.remaining,
                    fonts: &fonts,
                };
                if format == "pdf" {
                    svg_renderer_rust::pdf::render(&svg, raster_options, max_output)
                        .map_err(str::to_owned)?
                } else {
                    let image = svg_renderer_rust::raster::render(&svg, raster_options)
                        .map_err(str::to_owned)?;
                    svg_renderer_rust::png::encode(&image, max_output, Some(ppi))
                        .map_err(str::to_owned)?
                }
            }
            "html" => return Err("Interactive HTML export is not implemented yet".into()),
            _ => return Err(format!("Unknown output format: {format}")),
        };
        if output.len() > max_output {
            return Err("Vega output byte limit exceeded".into());
        }
        // Drop the previous context before collecting cycles and reporting liveness.
        if let Some(mut view) = view_output {
            let Value::Object(fields) = sync_graph(context, &self.input_ids, &mut budget)? else {
                unreachable!()
            };
            for (key, value) in fields {
                set_field(&mut view, &String::from_utf16_lossy(&key), value)?;
            }
            set_field(
                &mut view,
                "remainingOperations",
                Value::Number(budget.remaining as f64),
            )?;
            output = mcp_protocol_rust::json::stringify(&view).into_bytes();
            if output.len() > max_output {
                return Err("Vega output byte limit exceeded".into());
            }
        } else {
            self.context
                .as_ref()
                .unwrap()
                .graph
                .borrow_mut()
                .collect(&mut budget)?;
        }
        Ok(output)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn svg_namespace_covers_gradients_patterns_and_every_clip_site() {
        let source = r#"{"width":80,"height":40,"scales":[{"name":"c","type":"ordinal","domain":["a"],"range":["red"]}],"legends":[{"fill":"c","clipHeight":8}],"marks":[{"type":"group","encode":{"update":{"width":{"value":70},"height":{"value":30},"clip":{"value":true}}},"marks":[{"type":"rect","clip":{"path":"M0,0h40v20h-40Z"},"encode":{"update":{"width":{"value":60},"height":{"value":20},"fill":{"value":{"gradient":"linear","stops":[{"offset":0,"color":"red"},{"offset":1,"color":"blue"}]}}}}},{"type":"rect","encode":{"update":{"y":{"value":20},"width":{"value":60},"height":{"value":10},"fill":{"value":{"gradient":"radial","stops":[{"offset":0,"color":"white"},{"offset":1,"color":"blue"}]}}}}}]}]}"#;
        let baseline = String::from_utf8(
            render_request(format!(r#"{{"spec":{source}}}"#).as_bytes()).unwrap(),
        )
        .unwrap();
        let mut view = View::default();
        let namespaced = String::from_utf8(
            view.render_request(format!(r#"{{"spec":{source},"svgNamespace":7}}"#).as_bytes())
                .unwrap(),
        )
        .unwrap();
        assert!(
            namespaced.contains("id=\"vega-view-7-gradient-"),
            "{namespaced}"
        );
        assert!(namespaced.contains("id=\"vega-view-7-pattern-"));
        assert_eq!(namespaced.matches("id=\"vega-view-7-clip-").count(), 3);
        assert_eq!(namespaced.replace("vega-view-7-", "vega-"), baseline);
        assert_eq!(view.render_request(b"{}").unwrap(), namespaced.as_bytes());
        for invalid in [
            "0",
            "-1",
            "1.5",
            "9007199254740992",
            "true",
            "\"untrusted\"",
        ] {
            assert_eq!(
                view.render_request(format!(r#"{{"svgNamespace":{invalid}}}"#).as_bytes())
                    .unwrap_err(),
                "Invalid Vega SVG namespace"
            );
        }
        assert_eq!(view.render_request(b"{}").unwrap(), namespaced.as_bytes());
    }

    #[test]
    fn graph_sync_keeps_internal_tuple_identities_native_until_exported() {
        let mut view = View::default();
        let request=br#"{"spec":{"signals":[{"name":"show","value":false},{"name":"rows","update":"show ? data('t') : null"}],"data":[{"name":"t","transform":[{"type":"sequence","start":0,"stop":200,"as":"x"},{"type":"bin","field":"x","extent":[0,200],"step":10}]}]},"options":{"format":"view"}}"#;
        let bytes = view.render_request(request).unwrap();
        let output = mcp_protocol_rust::json::parse(&bytes, Default::default()).unwrap();
        let Value::Array(nodes) = output.get("liveGraph").unwrap().get("nodes").unwrap() else {
            panic!()
        };
        assert!(nodes.len() < 20, "{} internal nodes published", nodes.len());
        let context = view.context.as_ref().unwrap();
        assert!(
            context
                .graph
                .borrow()
                .live_ids(&mut Budget::new(10000, 10000))
                .unwrap()
                .len()
                >= 200
        );
        let row = context.datasets["t"][0].clone();
        view.render_request(br#"{"options":{"format":"view","signals":{"show":true}}}"#)
            .unwrap();
        let bytes = view
            .render_request(br#"{"options":{"format":"view","signals":{"show":false}}}"#)
            .unwrap();
        let output = mcp_protocol_rust::json::parse(&bytes, Default::default()).unwrap();
        let context = view.context.as_ref().unwrap();
        let id = context
            .graph
            .borrow_mut()
            .stable_id(&row, &mut Budget::new(10000, 10000))
            .unwrap();
        let Value::Array(nodes) = output.get("liveGraph").unwrap().get("nodes").unwrap() else {
            panic!()
        };
        assert!(
            nodes
                .iter()
                .any(|node| node.get("id") == Some(&Value::Number(id as f64)))
        );
    }

    #[test]
    fn implicit_builtin_dimension_setters_refresh_scales_and_saved_state() {
        let request = br#"{"spec":{"width":100,"height":60,"padding":5,"signals":[{"name":"dimensions","update":"[width,height]"}],"scales":[{"name":"x","domain":[0,1],"range":"width"}],"marks":[{"type":"rect","encode":{"update":{"width":{"scale":"x","value":1},"height":{"signal":"height"}}}}]},"options":{"format":"svg"}}"#;
        let mut view = View::default();
        view.render_request(request).unwrap();
        let output = String::from_utf8(
            view.render_request(br#"{"options":{"signals":{"width":140,"height":90}}}"#)
                .unwrap(),
        )
        .unwrap();
        assert!(output.contains("width=\"150\" height=\"100\""), "{output}");
        assert!(output.contains("width=\"140\" height=\"90\""), "{output}");
        let dimensions = view.context.as_ref().unwrap().signals["dimensions"].clone();
        assert_eq!(dimensions.field("0").number(), 140.);
        assert_eq!(dimensions.field("1").number(), 90.);
        let mut restored = View::default();
        let output = String::from_utf8(restored.render_request(br#"{"spec":{"width":100,"height":60,"padding":5},"options":{"format":"svg","state":{"signals":{"$":{"width":130,"height":80}}}}}"#).unwrap()).unwrap();
        assert!(output.contains("width=\"140\" height=\"90\""), "{output}");
    }

    #[test]
    fn fit_internal_plot_size_does_not_become_an_external_dimension_setter() {
        let mut view = View::default();
        let source = br#"{"spec":{"width":200,"height":100,"padding":5,"autosize":{"type":"fit","contains":"padding"},"scales":[{"name":"y","domain":[0,100000],"range":"height"}],"axes":[{"scale":"y","orient":"left"}]},"options":{"format":"svg"}}"#;
        let first = String::from_utf8(view.render_request(source).unwrap()).unwrap();
        assert!(first.contains("width=\"200\" height=\"100\""), "{first}");
        for _ in 0..2 {
            let output =
                String::from_utf8(view.render_request(br#"{"options":{}}"#).unwrap()).unwrap();
            assert!(output.contains("width=\"200\" height=\"100\""), "{output}");
        }
        let fitted_width = view.context.as_ref().unwrap().signals["width"].number();
        let request = format!(r#"{{"options":{{"signals":{{"width":{fitted_width}}}}}}}"#);
        let output = String::from_utf8(view.render_request(request.as_bytes()).unwrap()).unwrap();
        assert!(output.contains("width=\"200\" height=\"100\""), "{output}");
        let output = String::from_utf8(
            view.render_request(br#"{"options":{"signals":{"width":240}}}"#)
                .unwrap(),
        )
        .unwrap();
        assert!(output.contains("width=\"240\" height=\"100\""), "{output}");
    }

    #[test]
    fn root_dimension_signal_references_and_overrides_match_vega() {
        let Value::Array(cases) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/root-dimensions-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!("cases")
        };
        for case in cases {
            let mut view = View::default();
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!("states")
            };
            for (i, state) in states.iter().enumerate() {
                let mut request = crate::value::object([(
                    "options".into(),
                    crate::value::object([
                        ("format".into(), crate::value::string("svg")),
                        (
                            "signals".into(),
                            crate::value::object([(
                                "phase".into(),
                                state.get("phase").unwrap().clone(),
                            )]),
                        ),
                    ]),
                )]);
                if i == 0 {
                    set_field(&mut request, "spec", case.get("spec").unwrap().clone()).unwrap();
                }
                let svg = String::from_utf8(
                    view.render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
                        .unwrap_or_else(|e| {
                            panic!("{} state {i}: {e}", text(case.get("label").unwrap()))
                        }),
                )
                .unwrap();
                let Value::Array(dimensions) = state.get("dimensions").unwrap() else {
                    panic!("dimensions")
                };
                assert!(
                    svg.contains(&format!(
                        "width=\"{}\" height=\"{}\"",
                        text(&dimensions[0]),
                        text(&dimensions[1])
                    )),
                    "{} state {i}: {svg}",
                    text(case.get("label").unwrap())
                );
                let context = view.context.as_ref().unwrap();
                let Value::Array(inner) = state.get("inner").unwrap() else {
                    panic!("inner")
                };
                assert_eq!(
                    [context.width, context.height],
                    [number(&inner[0]), number(&inner[1])]
                );
            }
        }
    }

    #[test]
    fn implicit_dimensions_are_published_without_authored_signals() {
        let mut view = View::default();
        view.render_request(br#"{"spec":{"width":100,"height":60},"options":{"format":"view"}}"#)
            .unwrap();
        let context = view.context.as_ref().unwrap();
        let state = context.state.as_ref().unwrap().borrow();
        assert_eq!(
            state.signals.get("$").and_then(|s| s.get("width")),
            Some(&R::Number(100.))
        );
        assert_eq!(
            state.signals.get("$").and_then(|s| s.get("height")),
            Some(&R::Number(60.))
        );
    }

    #[test]
    fn fit_layout_retains_plot_dimensions_until_resized() {
        let Value::Array(cases) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/fit-retained-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!("reference cases")
        };
        for (case_index, case) in cases.iter().enumerate() {
            let mut view = View::default();
            let mut previous_stamp = None;
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!("states")
            };
            for (state_index, state) in states.iter().enumerate() {
                let step = state.get("step").unwrap();
                let mut request = crate::value::object([
                    (
                        "options".into(),
                        crate::value::object([
                            ("format".into(), crate::value::string("svg")),
                            (
                                "signals".into(),
                                step.get("signals").cloned().unwrap_or(Value::Null),
                            ),
                        ]),
                    ),
                    (
                        "resize".into(),
                        step.get("resize").cloned().unwrap_or(Value::Bool(false)),
                    ),
                ]);
                if state_index == 0 {
                    set_field(&mut request, "spec", case.get("spec").unwrap().clone()).unwrap();
                }
                let svg = String::from_utf8(
                    view.render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
                        .unwrap(),
                )
                .unwrap();
                let Value::Array(dimensions) = state.get("dimensions").unwrap() else {
                    panic!("dimensions")
                };
                let Value::Array(origin) = state.get("origin").unwrap() else {
                    panic!("origin")
                };
                assert!(
                    svg.contains(&format!(
                        "width=\"{}\" height=\"{}\"",
                        text(&dimensions[0]),
                        text(&dimensions[1])
                    )),
                    "{case_index}/{state_index}: {svg}"
                );
                assert!(
                    svg.contains(&format!(
                        "translate({},{})",
                        text(&origin[0]),
                        text(&origin[1])
                    )),
                    "{case_index}/{state_index}: {svg}"
                );
                let Value::Array(inner) = state.get("inner").unwrap() else {
                    panic!("inner")
                };
                for (key, expected) in ["width", "height"].into_iter().zip(inner) {
                    assert_eq!(
                        view.context.as_ref().unwrap().signals[key].number(),
                        number(expected),
                        "{case_index}/{state_index}: {key}"
                    );
                }
                let stamp = view.context.as_ref().unwrap().signals["stamp"].clone();
                assert_eq!(
                    previous_stamp.as_ref() == Some(&stamp),
                    state.get("sameStamp") == Some(&Value::Bool(true)),
                    "{case_index}/{state_index}: width dependency identity"
                );
                previous_stamp = Some(stamp);
            }
        }
    }
    #[test]
    fn explicit_resize_requests_invalidate_viewport_without_becoming_events() {
        let mut view = View::default();
        view.render_request(br#"{"spec":{"width":100,"height":60,"padding":5,"signals":[{"name":"left","value":-10}],"marks":[{"type":"rect","encode":{"update":{"x":{"signal":"left"},"width":{"value":20},"height":{"value":10}}}}]},"options":{"format":"svg"}}"#).unwrap();
        for (request, width) in [
            (r#"{"options":{"signals":{"left":-40}}}"#, 120),
            (r#"{"resize":true,"options":{}}"#, 150),
            (
                r#"{"options":{"signals":{"left":-60},"event":{"type":"resize","source":"window"}}}"#,
                150,
            ),
            (r#"{"resize":true,"options":{}}"#, 170),
            (r#"{"options":{}}"#, 170),
        ] {
            let output =
                String::from_utf8(view.render_request(request.as_bytes()).unwrap()).unwrap();
            assert!(
                output.contains(&format!("width=\"{width}\" height=\"70\"")),
                "{request}: {output}"
            );
        }
    }

    #[test]
    fn generated_svg_larger_than_legacy_xml_input_limit_exports_with_caller_budget() {
        let description = "&".repeat(430_000);
        for format in ["svg", "png", "pdf"] {
            let source = format!(
                r#"{{"spec":{{"width":2,"height":2,"marks":[{{"type":"rect","encode":{{"update":{{"width":{{"value":2}},"height":{{"value":2}},"description":{{"value":"{description}"}}}}}}}}]}},"options":{{"format":"{format}","limits":{{"maxOperations":100000000}}}}}}"#
            );
            let output = super::render_request(source.as_bytes()).unwrap();
            if format == "svg" {
                assert!(output.len() > 2 * 1024 * 1024);
            } else {
                assert!(!output.is_empty());
            }
        }
    }
    use super::*;
    #[test]
    fn resource_updates_are_charged_to_the_pending_budget_and_output_limit() {
        let request=br#"{"spec":{"data":[{"name":"t","url":"rows.json"}]},"options":{"format":"view","limits":{"maxOutputBytes":4096}}}"#;
        let mut view = View::default();
        assert_eq!(
            view.render_request(request).unwrap_err(),
            "\0data:{\"dataset\":\"$:t\",\"generation\":1,\"url\":\"rows.json\"}"
        );
        let before = view.pending.as_ref().unwrap().1.remaining;
        let output = view.resource_update("rows.json").unwrap();
        assert!(view.pending.as_ref().unwrap().1.remaining < before);
        let output = mcp_protocol_rust::json::parse(&output, Default::default()).unwrap();
        assert_eq!(output.get("url"), Some(&crate::value::string("rows.json")));
        assert!(output.get("liveGraph").is_some());
        view.pending.as_mut().unwrap().1.remaining = 0;
        assert!(
            view.resource_update("rows.json")
                .unwrap_err()
                .contains("operation limit")
        );
        let mut small = View::default();
        assert_eq!(small.render_request(br#"{"spec":{"data":[{"name":"t","url":"rows.json"}]},"options":{"format":"view","limits":{"maxOutputBytes":1}}}"#).unwrap_err(), "\0data:{\"dataset\":\"$:t\",\"generation\":1,\"url\":\"rows.json\"}");
        assert!(
            small
                .resource_update("rows.json")
                .unwrap_err()
                .contains("output byte limit")
        );
    }
    #[test]
    fn resource_continuation_keeps_event_acknowledgements_across_multiple_loads() {
        let mut view = View::default();
        view.render_request(br#"{"spec":{"signals":[{"name":"path","value":"a.json","on":[{"events":"click","update":"'b.json'"}]},{"name":"calls","value":0,"on":[{"events":"click","update":"calls+1"}]}],"data":[{"name":"a","url":{"signal":"path"}},{"name":"b","url":{"signal":"path+'2'"}}]},"files":{"a.json":"[]","a.json2":"[]"},"options":{"interactive":true}}"#).unwrap();
        let event = br#"{"options":{"interactive":true,"event":{"type":"click"}},"files":{"a.json":"[]","a.json2":"[]"}}"#;
        assert_eq!(
            view.render_request(event).unwrap_err(),
            "\0data:{\"dataset\":\"$:a\",\"generation\":2,\"url\":\"b.json\"}"
        );
        assert_eq!(
            view.pending.as_ref().unwrap().0.signals["calls"],
            R::Number(1.)
        );
        assert_eq!(view.render_request(br#"{"options":{"interactive":true,"resume":true,"event":{"type":"click"}},"files":{"a.json":"[]","a.json2":"[]","b.json":"[]"}}"#).unwrap_err(), "\0data:{\"dataset\":\"$:b\",\"generation\":2,\"url\":\"b.json2\"}");
        assert_eq!(
            view.pending.as_ref().unwrap().0.signals["calls"],
            R::Number(1.)
        );
        view.render_request(br#"{"options":{"interactive":true,"resume":true,"event":{"type":"click"}},"files":{"a.json":"[]","a.json2":"[]","b.json":"[]","b.json2":"[]"}}"#).unwrap();
        assert!(view.pending.is_none());
        assert_eq!(
            view.context.as_ref().unwrap().signals["calls"],
            R::Number(1.)
        );
        view.render_request(br#"{"options":{"interactive":true,"event":{"type":"click"}},"files":{"a.json":"[]","a.json2":"[]","b.json":"[]","b.json2":"[]"}}"#).unwrap();
        assert_eq!(
            view.context.as_ref().unwrap().signals["calls"],
            R::Number(2.)
        );
    }
    #[test]
    fn shared_text_kerning_matches_browser_word_advances_and_anchors() {
        use svg_renderer_rust::{
            font::Font,
            raster::{Options, render},
        };
        let fonts = [Font::new(include_bytes!("../assets/LiberationSans-Bold.ttf")).unwrap()];
        let options = || Options {
            fonts: &fonts,
            ..Options::default()
        };
        // Chrome SVG/Canvas, bold 13px Liberation Sans, default font-kerning:auto.
        // SVG drops the final space for anchoring; the same space before C survives.
        for (word, width, anchor_width) in [
            ("AV", 17.09423828125, 17.09423828125),
            ("A ", 13., 9.38818359375),
            ("A title", 36.11181640625, 36.11181640625),
            ("A title AV", 56.81787109375, 56.81787109375),
            ("WA", 20.94091796875, 20.94091796875),
            ("W A", 25.27001953125, 25.27001953125),
        ] {
            let svg = format!(
                "<svg width='120' height='30'><text x='10' y='20' font-size='13' font-weight='bold'>{word}<tspan fill='red'>C</tspan></text></svg>"
            );
            let expected = format!(
                "<svg width='120' height='30'><text x='{}' y='20' font-size='13' font-weight='bold' fill='red'>C</text></svg>",
                10. + width
            );
            let actual = render(&svg, options()).unwrap();
            let expected = render(&expected, options()).unwrap();
            let red = |rgba: Vec<u8>| {
                rgba.as_chunks::<4>()
                    .0
                    .iter()
                    .map(|p| if p[0] > p[1] { p[3] } else { 0 })
                    .collect::<Vec<_>>()
            };
            assert!(red(actual.rgba) == red(expected.rgba), "{word} advance");
            let anchored = format!(
                "<svg width='120' height='30'><text x='100' y='20' font-size='13' font-weight='bold' text-anchor='end'>{word}</text></svg>"
            );
            let positioned = format!(
                "<svg width='120' height='30'><text x='{}' y='20' font-size='13' font-weight='bold'>{word}</text></svg>",
                100. - anchor_width
            );
            assert!(
                render(&anchored, options()).unwrap().rgba
                    == render(&positioned, options()).unwrap().rgba,
                "{word} anchor"
            );
        }
    }
    #[test]
    fn callable_request_invokes_a_closed_snapshot_without_rendering() {
        let request = br#"{"action":"invoke","graph":{"version":1,"root":{"ref":0},"nodes":[{"type":"array","values":[{"ref":1},{"ref":2}]},{"type":"accessor","descriptor":{"kind":"bin","field":"x","start":0,"stop":3,"step":1},"entries":[["step",100]]},{"type":"object","entries":[["x",1.7]]}]}}"#;
        let output = render_request(request).unwrap();
        let output = mcp_protocol_rust::json::parse(&output, Default::default()).unwrap();
        assert_eq!(output.get("root"), Some(&Value::Number(1.)));
        let mut request = mcp_protocol_rust::json::parse(request, Default::default()).unwrap();
        set_field(
            &mut request,
            "options",
            crate::value::object([(
                "limits".into(),
                crate::value::object([("maxOperations".into(), Value::Number(0.))]),
            )]),
        )
        .unwrap();
        assert!(
            render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
                .unwrap_err()
                .contains("limit")
        );
    }

    #[test]
    fn field_callable_returns_original_input_node_reference() {
        let request = br#"{"action":"invoke","graph":{"version":1,"root":{"ref":0},"nodes":[{"type":"array","values":[{"ref":1},{"ref":2}]},{"type":"accessor","descriptor":{"kind":"selection-field","path":["child"]},"entries":[]},{"type":"object","entries":[["child",{"ref":3}]]},{"type":"object","entries":[["self",{"ref":3}]]}]}}"#;
        let mut view = super::View::default();
        let result = view.render_request(request).unwrap();
        let value = mcp_protocol_rust::json::parse(&result, Default::default()).unwrap();
        assert_eq!(value.get("inputRef"), Some(&Value::Number(3.)));
    }
    #[test]
    fn engine_renders_without_host_access() {
        let bytes=render_request(br#"{"spec":{"width":40,"height":30,"marks":[{"type":"rect","encode":{"enter":{"x":{"value":2},"y":{"value":3},"width":{"value":10},"height":{"value":12},"fill":{"value":"red"}}}}]},"options":{"format":"svg"}}"#).unwrap();
        let svg = String::from_utf8(bytes).unwrap();
        assert!(svg.contains("red"));
        assert!(svg.contains("<svg"));
    }
    #[test]
    fn failed_export_keeps_the_existing_view_state() {
        let mut view = View::default();
        view.render_request(br#"{"spec":{"signals":[{"name":"n","value":0}],"marks":[{"type":"text","encode":{"update":{"text":{"signal":"n"}}}}]},"options":{"interactive":true,"format":"svg"}}"#).unwrap();
        view.render_request(
            br#"{"options":{"interactive":true,"format":"svg","signals":{"n":7}}}"#,
        )
        .unwrap();
        assert!(
            view.render_request(br#"{"options":{"interactive":true,"format":"svg","scale":0}}"#)
                .is_err()
        );
        let output = view
            .render_request(br#"{"options":{"interactive":true,"format":"svg"}}"#)
            .unwrap();
        assert!(String::from_utf8(output).unwrap().contains(">7</text>"));
    }
    #[test]
    fn removing_a_group_releases_its_scoped_cyclic_values() {
        let mut view = View::default();
        view.render_request(br#"{"spec":{"signals":[{"name":"rows","value":[{"x":1}]}],"data":[{"name":"t","values":{"signal":"rows"},"transform":[{"type":"formula","expr":"datum","as":"self"}]}],"marks":[{"type":"group","from":{"data":"t"},"signals":[{"name":"held","init":"parent"}],"data":[{"name":"local","values":[{"x":2}]}]}]},"options":{"interactive":true,"format":"svg"}}"#).unwrap();
        let weak = {
            let context = view.context.as_ref().unwrap();
            let R::Object(value) = &context.datasets["t"][0] else {
                panic!()
            };
            std::rc::Rc::downgrade(value)
        };
        view.render_request(
            br#"{"options":{"interactive":true,"format":"svg","signals":{"rows":[]}}}"#,
        )
        .unwrap();
        let context = view.context.as_ref().unwrap();
        assert_eq!(context.state.as_ref().unwrap().borrow().signals.len(), 1);
        assert!(
            context
                .sources
                .borrow()
                .keys()
                .all(|key| key.starts_with("$:"))
        );
        assert!(
            weak.upgrade().is_none(),
            "removed group retained its cyclic datum"
        );
    }
    #[test]
    fn output_limits_apply_before_return() {
        assert!(
            render_request(br#"{"spec":{},"options":{"limits":{"maxOutputBytes":1}}}"#)
                .unwrap_err()
                .contains("limit")
        );
    }
}

#[cfg(test)]
mod recovery_tests {
    use super::*;
    fn json(bytes: &[u8]) -> Value {
        mcp_protocol_rust::json::parse(bytes, Default::default()).unwrap()
    }
    #[test]
    fn recovery_reports_live_ids_and_deducts_work_without_replacing_native_rows() {
        let mut view = View::default();
        view.render_request(br#"{"spec":{"signals":[{"name":"kind","value":"number"},{"name":"rows","update":"data('t')"}],"data":[{"name":"t","values":[{"x":"2"}],"format":{"parse":{"x":{"signal":"kind"}}}}]},"options":{"format":"view"}}"#).unwrap();
        let row = view.context.as_ref().unwrap().datasets["t"][0].clone();
        let id = view
            .context
            .as_ref()
            .unwrap()
            .graph
            .borrow_mut()
            .stable_id(&row, &mut Budget::new(1000, 100))
            .unwrap();
        assert!(view.render_request(br#"{"options":{"format":"view","signals":{"kind":"string"},"limits":{"maxOutputBytes":1}}}"#).unwrap_err().contains("output byte limit"));
        let output = view
            .render_request(br#"{"action":"recover","values":true,"options":{"limits":{"maxOperations":10000}}}"#)
            .unwrap();
        let output = json(&output);
        assert_eq!(output.get("inputAccepted"), Some(&Value::Bool(true)));
        assert_eq!(output.get("initialized"), Some(&Value::Bool(true)));
        assert!(output.get("liveGraph").is_some());
        let Value::Array(ids) = output.get("liveIds").unwrap() else {
            panic!()
        };
        assert!(ids.contains(&Value::Number(id as f64)));
        assert!(number(output.get("remainingOperations").unwrap()) < 10000.);
        assert_eq!(view.context.as_ref().unwrap().datasets["t"][0], row);
        assert_eq!(row.field("x"), R::string("2"));
        assert!(
            view.render_request(
                br#"{"action":"recover","options":{"limits":{"maxOperations":1}}}"#
            )
            .unwrap_err()
            .contains("operation limit")
        );
        assert!(view.render_request(br#"{"options":{"format":"view","inputGraph":{"version":1,"root":{"ref":0},"nodes":[{"type":"object","id":9007199254740990,"entries":[]}]}}}"#).unwrap_err().contains("Unknown or expired stable runtime graph id"));
    }
    #[test]
    fn recovery_promotes_accepted_resource_state_without_replaying_events() {
        let mut view = View::default();
        view.render_request(br#"{"spec":{"signals":[{"name":"url","value":"a","on":[{"events":"click","update":"'b'"}]},{"name":"calls","value":0,"on":[{"events":"click","update":"calls+1"}]}],"data":[{"name":"t","url":{"signal":"url"}}]},"files":{"a":"[]"},"options":{"format":"view","interactive":true}}"#).unwrap();
        assert_eq!(view.render_request(br#"{"options":{"format":"view","interactive":true,"event":{"type":"click"}},"files":{"a":"[]"}}"#).unwrap_err(), "\0data:{\"dataset\":\"$:t\",\"generation\":2,\"url\":\"b\"}");
        let recovered = json(
            &view
                .render_request(
                    br#"{"action":"recover","options":{"limits":{"maxOperations":100000}}}"#,
                )
                .unwrap(),
        );
        assert_eq!(recovered.get("inputAccepted"), Some(&Value::Bool(true)));
        assert!(view.pending.is_none());
        view.render_request(
            br#"{"options":{"format":"view","interactive":true},"files":{"a":"[]","b":"[]"}}"#,
        )
        .unwrap();
        assert_eq!(
            view.context.as_ref().unwrap().signals["calls"],
            R::Number(1.)
        );
    }
}

#[cfg(test)]
mod load_generation_tests {
    use super::*;
    #[test]
    fn independent_load_generations_match_recorded_url_and_format_parameters() {
        let fixture = mcp_protocol_rust::json::parse(
            include_bytes!("../test/url-refresh-reference.json"),
            Default::default(),
        )
        .unwrap();
        let Value::Array(steps) = fixture.get("steps").unwrap() else {
            panic!()
        };
        let mut view = View::default();
        let mut files = BTreeMap::new();
        let mut calls = Vec::new();
        for (index, step) in steps.iter().enumerate() {
            let mut options = crate::value::object([
                ("format".into(), crate::value::string("view")),
                ("interactive".into(), Value::Bool(true)),
            ]);
            if let Some(name) = step.get("name") {
                set_field(
                    &mut options,
                    "signals",
                    crate::value::object([(text(name), step.get("value").unwrap().clone())]),
                )
                .unwrap();
                if step.get("force") == Some(&Value::Bool(true)) {
                    set_field(
                        &mut options,
                        "forceSignals",
                        Value::Array(vec![name.clone()]),
                    )
                    .unwrap();
                }
            }
            let mut request = crate::value::object([("options".into(), options.clone())]);
            if index == 0 {
                set_field(&mut request, "spec", fixture.get("spec").unwrap().clone()).unwrap();
            }
            let output = loop {
                set_field(
                    &mut request,
                    "files",
                    crate::value::object(files.iter().map(|(key, value): (&String, &String)| {
                        (key.clone(), crate::value::string(value))
                    })),
                )
                .unwrap();
                match view.render_request(mcp_protocol_rust::json::stringify(&request).as_bytes()) {
                    Ok(bytes) => {
                        break mcp_protocol_rust::json::parse(&bytes, Default::default()).unwrap();
                    }
                    Err(error) => {
                        assert!(error.starts_with("\0data:"), "{error}");
                        let response = view.resource_update(&error).unwrap();
                        let response =
                            mcp_protocol_rust::json::parse(&response, Default::default()).unwrap();
                        calls.push(response.get("url").unwrap().clone());
                        let id = calls.len();
                        files.insert(
                            text(response.get("key").unwrap()),
                            format!("{{\"a\":[{{\"id\":{id}}}],\"b\":[{{\"id\":{}}}]}}", id * 10),
                        );
                        set_field(&mut options, "resume", Value::Bool(true)).unwrap();
                        set_field(&mut request, "options", options.clone()).unwrap();
                    }
                }
            };
            let actual = Value::Array(
                ["direct", "computed", "formatted"]
                    .into_iter()
                    .map(|name| {
                        Value::Number(
                            view.context.as_ref().unwrap().datasets[name][0]
                                .field("id")
                                .number(),
                        )
                    })
                    .collect(),
            );
            assert_eq!(&actual, step.get("values").unwrap(), "step {index}");
            assert_eq!(
                &Value::Array(calls.clone()),
                step.get("calls").unwrap(),
                "step {index}"
            );
            let Value::Array(resources) = output.get("dataResources").unwrap() else {
                panic!()
            };
            assert_eq!(resources.len(), 3);
        }
    }
}

#[cfg(test)]
mod scoped_resource_tests {
    use super::*;
    #[test]
    fn scoped_loads_use_supplied_files_and_release_detached_resource_metadata() {
        let mut view = View::default();
        let initial=view.render_request(br#"{"spec":{"signals":[{"name":"remove","value":false}],"data":[{"name":"groups","values":[{"id":1}],"on":[{"trigger":"remove","remove":"true"}]}],"marks":[{"type":"group","from":{"data":"groups"},"data":[{"name":"remote","url":"rows.json"}]}]},"files":{"rows.json":"[]"},"options":{"format":"view","interactive":true}}"#).unwrap();
        let initial = mcp_protocol_rust::json::parse(&initial, Default::default()).unwrap();
        let Value::Array(resources) = initial.get("dataResources").unwrap() else {
            panic!()
        };
        assert_eq!(resources.len(), 1);
        let updated=view.render_request(br#"{"options":{"format":"view","interactive":true,"signals":{"remove":true}},"files":{"rows.json":"[]"}}"#).unwrap();
        let updated = mcp_protocol_rust::json::parse(&updated, Default::default()).unwrap();
        assert_eq!(updated.get("dataResources"), Some(&Value::Array(vec![])));
    }
}

#[cfg(test)]
mod environment_resume_tests {
    use super::*;
    #[test]
    fn initial_resource_wait_samples_environment_when_the_load_finishes() {
        let mut view = View::default();
        let resource=view.render_request(br#"{"spec":{"data":[{"name":"t","url":"data.json","format":{"type":"json"}}],"signals":[{"name":"once","update":"windowSize()"},{"name":"after","update":"data('t').length ? windowSize() : []"}]},"options":{"format":"svg","environment":{"window":{"width":640,"height":480}}}}"#).unwrap_err();
        assert!(resource.starts_with("\0data:"));
        let options = mcp_protocol_rust::json::parse(
            br#"{"resume":true,"environment":{"window":{"width":900,"height":600}}}"#,
            Default::default(),
        )
        .unwrap();
        let request = crate::value::object([
            ("options".into(), options),
            (
                "files".into(),
                crate::value::object([(resource, crate::value::string("[{}]"))]),
            ),
        ]);
        view.render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
            .unwrap();
        let context = view.context.as_ref().unwrap();
        assert_eq!(context.signals["once"].get("0"), Some(R::Number(900.)));
        assert_eq!(context.signals["after"].get("0"), Some(R::Number(900.)));
    }
}

#[cfg(test)]
mod environment_load_order_tests {
    use super::*;
    fn parse(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }
    #[test]
    fn only_static_root_loads_delay_environment_initializers() {
        for (kind, data, nested) in [
            (
                "static",
                r#"{"name":"t","url":"data.json","format":{"type":"json"}}"#,
                false,
            ),
            (
                "dynamic-url",
                r#"{"name":"t","url":{"signal":"url"},"format":{"type":"json"}}"#,
                false,
            ),
            (
                "dynamic-format",
                r#"{"name":"t","url":"data.json","format":{"type":{"signal":"format"}}}"#,
                false,
            ),
            (
                "nested-static",
                r#"{"name":"t","url":"data.json","format":{"type":"json"}}"#,
                true,
            ),
        ] {
            let mut spec = parse(
                r#"{"signals":[{"name":"url","value":"data.json"},{"name":"format","value":"json"},{"name":"once","update":"windowSize()"}]}"#,
            );
            if nested {
                set_field(
                    &mut spec,
                    "marks",
                    Value::Array(vec![crate::value::object([
                        ("type".into(), crate::value::string("group")),
                        ("data".into(), Value::Array(vec![parse(data)])),
                    ])]),
                )
                .unwrap();
            } else {
                set_field(&mut spec, "data", Value::Array(vec![parse(data)])).unwrap();
            }
            let request = crate::value::object([
                ("spec".into(), spec),
                (
                    "options".into(),
                    parse(
                        r#"{"format":"svg","environment":{"window":{"width":640,"height":480}}}"#,
                    ),
                ),
            ]);
            let mut view = View::default();
            let resource = view
                .render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
                .unwrap_err();
            assert!(resource.starts_with("\0data:"), "{kind}: {resource}");
            assert_eq!(
                view.pending
                    .as_ref()
                    .unwrap()
                    .0
                    .signals
                    .contains_key("once"),
                kind != "static"
            );
            let request = crate::value::object([
                (
                    "options".into(),
                    parse(r#"{"resume":true,"environment":{"window":{"width":900,"height":600}}}"#),
                ),
                (
                    "files".into(),
                    crate::value::object([(resource, crate::value::string("[{}]"))]),
                ),
            ]);
            view.render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
                .unwrap();
            assert_eq!(
                view.context.as_ref().unwrap().signals["once"].get("0"),
                Some(R::Number(if kind == "static" { 900. } else { 640. })),
                "{kind}"
            );
        }
    }

    #[test]
    fn static_load_preflight_retries_keys_and_waits_for_all_dataset_receipts() {
        let mut view = View::default();
        let source=br#"{"spec":{"signals":[{"name":"once","update":"windowSize()"}],"data":[{"name":"a","url":"same.json"},{"name":"b","url":"same.json"}]},"options":{"format":"svg","environment":{"window":{"width":640,"height":480}}}}"#;
        let first = view.render_request(source).unwrap_err();
        assert!(first.starts_with("\0data:"));
        let retry=view.render_request(br#"{"options":{"resume":true,"environment":{"window":{"width":700,"height":500}}}}"#).unwrap_err();
        assert_eq!(retry, first);
        let mut request = crate::value::object([
            (
                "options".into(),
                parse(r#"{"resume":true,"environment":{"window":{"width":800,"height":550}}}"#),
            ),
            (
                "files".into(),
                crate::value::object([(first.clone(), crate::value::string("[{\"x\":1}]"))]),
            ),
        ]);
        let second = view
            .render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
            .unwrap_err();
        assert!(second.starts_with("\0data:"));
        assert_ne!(second, first);
        assert!(
            !view
                .pending
                .as_ref()
                .unwrap()
                .0
                .signals
                .contains_key("once")
        );
        set_field(
            &mut request,
            "options",
            parse(r#"{"resume":true,"environment":{"window":{"width":900,"height":600}}}"#),
        )
        .unwrap();
        set_field(
            &mut request,
            "files",
            crate::value::object([
                (first, crate::value::string("[{\"x\":1}]")),
                (second, crate::value::string("[{\"x\":2}]")),
            ]),
        )
        .unwrap();
        view.render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
            .unwrap();
        let context = view.context.as_ref().unwrap();
        assert_eq!(context.signals["once"].get("0"), Some(R::Number(900.)));
        assert_eq!(context.datasets["a"][0].field("x"), R::Number(1.));
        assert_eq!(context.datasets["b"][0].field("x"), R::Number(2.));
        let mut supplied = View::default();
        let mut request = parse(std::str::from_utf8(source).unwrap());
        set_field(&mut request, "files", parse(r#"{"same.json":"[]"}"#)).unwrap();
        supplied
            .render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
            .unwrap();
        assert_eq!(
            supplied.context.as_ref().unwrap().signals["once"].get("0"),
            Some(R::Number(640.))
        );
    }
}

#[cfg(test)]
mod failed_load_receipt_tests {
    use super::*;
    fn parse(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }
    #[test]
    fn failed_data_receipt_completes_one_generation_and_supplied_source_wins() {
        for supplied in [false, true] {
            let mut view = View::default();
            let key = view.render_request(br#"{"spec":{"signals":[{"name":"url","value":"rows.json"}],"data":[{"name":"t","url":{"signal":"url"}}]},"options":{"format":"view","interactive":true}}"#).unwrap_err();
            assert!(key.starts_with("\0data:"));
            let mut files =
                crate::value::object([(key.clone(), parse(r#"{"error":"unavailable"}"#))]);
            if supplied {
                set_field(&mut files, "rows.json", crate::value::string("[{\"x\":7}]")).unwrap();
            }
            let mut request = crate::value::object([
                ("files".into(), files),
                (
                    "options".into(),
                    parse(r#"{"format":"view","interactive":true,"resume":true}"#),
                ),
            ]);
            view.render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
                .unwrap();
            assert_eq!(
                view.context.as_ref().unwrap().datasets["t"].len(),
                usize::from(supplied)
            );
            set_field(
                &mut request,
                "options",
                parse(r#"{"format":"view","interactive":true}"#),
            )
            .unwrap();
            view.render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
                .unwrap();
            if !supplied {
                set_field(&mut request, "options", parse(r#"{"format":"view","interactive":true,"signals":{"url":"rows.json"},"forceSignals":["url"]}"#)).unwrap();
                let next = view
                    .render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
                    .unwrap_err();
                assert!(next.starts_with("\0data:"));
                assert_ne!(next, key);
            }
        }
    }
    #[test]
    fn malformed_or_non_data_failure_receipts_are_rejected() {
        for (key, receipt) in [
            ("image.png", r#"{"error":"no"}"#),
            ("\0data:{}", r#"{"error":17}"#),
            ("\0data:{}", r#"{"error":"no","extra":true}"#),
            ("\0data:{}", "null"),
        ] {
            let request = crate::value::object([
                ("spec".into(), parse("{}")),
                (
                    "files".into(),
                    crate::value::object([(key.into(), parse(receipt))]),
                ),
            ]);
            assert!(
                View::default()
                    .render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
                    .is_err()
            );
        }
    }
}

#[cfg(test)]
mod image_receipt_tests {
    use super::*;
    use crate::value::{object, string};
    const PIXEL: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==";
    fn json(bytes: &[u8]) -> Value {
        mcp_protocol_rust::json::parse(bytes, Default::default()).unwrap()
    }
    fn request(view: &mut View, value: Value) -> Result<Vec<u8>, String> {
        view.render_request(mcp_protocol_rust::json::stringify(&value).as_bytes())
    }
    #[test]
    fn image_callback_receipts_belong_to_independent_noninteractive_items() {
        let mut view = View::default();
        let first = view.render_request(br#"{"spec":{"marks":[{"type":"image","interactive":false,"encode":{"update":{"url":{"value":"a.png"},"width":{"value":20},"height":{"value":12}}}},{"type":"image","interactive":false,"encode":{"update":{"url":{"value":"a.png"},"width":{"value":20},"height":{"value":12}}}}]},"options":{"format":"view"}}"#).unwrap_err();
        assert!(first.starts_with("\0image:"), "{first:?}");
        let update = json(&view.resource_update(&first).unwrap());
        assert_eq!(
            update.get("path"),
            Some(&Value::Array(vec![Value::Number(0.), Value::Number(0.)]))
        );
        let second = request(
            &mut view,
            object([
                (
                    "options".into(),
                    object([
                        ("format".into(), string("view")),
                        ("resume".into(), Value::Bool(true)),
                    ]),
                ),
                (
                    "files".into(),
                    object([(
                        first.clone(),
                        object([("error".into(), string("rejected"))]),
                    )]),
                ),
            ]),
        )
        .unwrap_err();
        assert!(second.starts_with("\0image:"), "{second:?}");
        assert_ne!(first, second);
        let result = request(
            &mut view,
            object([
                (
                    "options".into(),
                    object([
                        ("format".into(), string("view")),
                        ("resume".into(), Value::Bool(true)),
                    ]),
                ),
                (
                    "files".into(),
                    object([
                        (first, object([("error".into(), string("rejected"))])),
                        (second, string(PIXEL)),
                    ]),
                ),
            ]),
        )
        .unwrap();
        let output = json(&result);
        let svg = text(output.get("svg").unwrap());
        assert!(svg.contains("xlink:href=\"\""));
        assert!(svg.contains(PIXEL));
        assert!(matches!(output.get("imageResources"), Some(Value::Array(v)) if v.len() == 2));
    }
    #[test]
    fn direct_image_receipt_survives_accepted_output_failure_for_recovery() {
        let mut view = View::default();
        let source = format!(
            r#"{{"spec":{{"marks":[{{"type":"image","encode":{{"update":{{"url":{{"value":"{PIXEL}"}},"width":{{"value":20}},"height":{{"value":12}}}}}}}}]}},"options":{{"format":"view","limits":{{"maxOutputBytes":1}}}}}}"#
        );
        assert_eq!(
            view.render_request(source.as_bytes()).unwrap_err(),
            "Vega output byte limit exceeded"
        );
        let result = json(
            &view
                .render_request(
                    br#"{"action":"recover","options":{"limits":{"maxOperations":1000000}}}"#,
                )
                .unwrap(),
        );
        assert!(
            matches!(result.get("imageResources"), Some(Value::Array(v)) if v.len() == 1),
            "{result:?}"
        );
    }
    #[test]
    fn native_svg_keeps_direct_receipt_when_next_request_omits_files() {
        let mut view = View::default();
        let source = format!(
            r#"{{"spec":{{"signals":[{{"name":"url","value":"{PIXEL}"}}],"marks":[{{"type":"image","encode":{{"update":{{"url":{{"signal":"url"}},"width":{{"value":20}},"height":{{"value":12}}}}}}}}]}},"options":{{"format":"svg"}}}}"#
        );
        view.render_request(source.as_bytes()).unwrap();
        let output = view
            .render_request(br#"{"options":{"format":"svg","signals":{"url":""}}}"#)
            .unwrap();
        assert!(String::from_utf8(output).unwrap().contains(PIXEL));
    }
    #[test]
    fn native_direct_sibling_receipt_survives_callback_only_resume_files() {
        let mut view = View::default();
        let source = format!(
            r#"{{"spec":{{"signals":[{{"name":"url","value":"{PIXEL}"}}],"marks":[{{"type":"image","encode":{{"update":{{"url":{{"signal":"url"}},"width":{{"value":20}},"height":{{"value":12}}}}}}}},{{"type":"image","encode":{{"update":{{"url":{{"value":"external.png"}},"width":{{"value":20}},"height":{{"value":12}}}}}}}}]}},"options":{{"format":"svg"}}}}"#
        );
        let pending = view.render_request(source.as_bytes()).unwrap_err();
        assert!(pending.starts_with("\0image:"));
        let response = json(&view.resource_update(&pending).unwrap());
        assert!(matches!(response.get("imageResources"), Some(Value::Array(v)) if v.len() == 1));
        // A host submits only the callback receipt. The first item becomes falsy
        // before continuation, so reconstructing it from authored URL cannot help.
        view.pending
            .as_mut()
            .unwrap()
            .0
            .signals
            .insert("url".into(), R::string(""));
        view.pending
            .as_mut()
            .unwrap()
            .0
            .state
            .as_ref()
            .unwrap()
            .borrow_mut()
            .signals
            .get_mut("$")
            .unwrap()
            .insert("url".into(), R::string(""));
        let output = request(
            &mut view,
            object([
                (
                    "options".into(),
                    object([
                        ("format".into(), string("svg")),
                        ("resume".into(), Value::Bool(true)),
                    ]),
                ),
                (
                    "files".into(),
                    object([(pending, object([("error".into(), string("missing"))]))]),
                ),
            ]),
        )
        .unwrap();
        assert!(String::from_utf8(output).unwrap().contains(PIXEL));
    }

    #[test]
    fn image_seed_rekeys_falsy_url_and_nested_suspension_uses_structural_path() {
        let mut view = View::default();
        let spec = json(br#"{"marks":[{"type":"rect"},{"type":"group","marks":[{"type":"image","encode":{"update":{"url":{"value":""},"width":{"value":20},"height":{"value":12}}}}]},{"type":"image","encode":{"update":{"url":{"value":"later.png"},"width":{"value":20},"height":{"value":12}}}}]}"#);
        let seed = "\0image:{\"path\":[1,0,0,0],\"url\":\"old.png\"}";
        let error = request(
            &mut view,
            object([
                ("spec".into(), spec),
                (
                    "options".into(),
                    object([("format".into(), string("view"))]),
                ),
                ("files".into(), object([(seed.into(), string(PIXEL))])),
            ]),
        )
        .unwrap_err();
        let response = json(&view.resource_update(&error).unwrap());
        assert_eq!(
            response.get("path"),
            Some(&Value::Array(vec![Value::Number(2.), Value::Number(0.)]))
        );
        let Value::Array(images) = response.get("imageResources").unwrap() else {
            panic!()
        };
        assert_eq!(images.len(), 1);
        assert_eq!(
            images[0].get("path"),
            Some(&Value::Array(vec![
                Value::Number(1.),
                Value::Number(0.),
                Value::Number(0.),
                Value::Number(0.)
            ]))
        );
        assert!(
            !view
                .pending
                .as_ref()
                .unwrap()
                .0
                .resources
                .borrow()
                .contains_key(seed)
        );
        let output = request(
            &mut view,
            object([
                (
                    "options".into(),
                    object([
                        ("format".into(), string("view")),
                        ("resume".into(), Value::Bool(true)),
                    ]),
                ),
                (
                    "files".into(),
                    object([(error, object([("error".into(), string("unavailable"))]))]),
                ),
            ]),
        )
        .unwrap();
        assert!(text(json(&output).get("svg").unwrap()).contains(PIXEL));
        assert_eq!(view.context.as_ref().unwrap().resources.borrow().len(), 2);
    }
    #[test]
    fn failed_image_geometry_keeps_authored_dimensions_without_intrinsic_size() {
        for (dimensions, expected) in [
            ("", [40., 50., 0., 0.]),
            (",\"width\":{\"value\":20}", [30., 50., 20., 0.]),
            (",\"height\":{\"value\":12}", [40., 38., 0., 12.]),
            (
                ",\"width\":{\"value\":20},\"height\":{\"value\":12}",
                [30., 38., 20., 12.],
            ),
        ] {
            let mut view = View::default();
            let source = format!(
                r#"{{"spec":{{"marks":[{{"type":"image","encode":{{"update":{{"url":{{"value":"a"}},"x":{{"value":40}},"y":{{"value":50}},"align":{{"value":"center"}},"baseline":{{"value":"bottom"}}{dimensions}}}}}}}]}},"options":{{"format":"svg"}}}}"#
            );
            let key = view.render_request(source.as_bytes()).unwrap_err();
            let output = request(
                &mut view,
                object([
                    (
                        "options".into(),
                        object([
                            ("format".into(), string("svg")),
                            ("resume".into(), Value::Bool(true)),
                        ]),
                    ),
                    (
                        "files".into(),
                        object([(key, object([("error".into(), string("missing"))]))]),
                    ),
                ]),
            )
            .unwrap();
            let svg = String::from_utf8(output).unwrap();
            assert!(
                svg.contains(&format!(
                    "<image x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" xlink:href=\"\"",
                    expected[0], expected[1], expected[2], expected[3]
                )),
                "{svg}"
            );
        }
    }
}

#[cfg(test)]
mod presentation_tests {
    use super::*;
    use crate::{
        expression::transport::GraphTracker,
        value::{object, string},
    };

    fn json(bytes: &[u8]) -> Value {
        mcp_protocol_rust::json::parse(bytes, Default::default()).unwrap()
    }
    fn read(view: &mut View) -> R {
        let bytes = view
            .render_request(br#"{"action":"presentation","item":"$/0:0"}"#)
            .unwrap();
        let response = json(&bytes);
        assert!(number(response.get("remainingOperations").unwrap()) < 10_000_000.);
        GraphTracker::default()
            .decode(
                response.get("graph").unwrap(),
                &mut Budget::new(100_000, 1000),
            )
            .unwrap()
    }
    #[test]
    fn presentation_values_remain_typed_through_paint_projection() {
        for kind in ["text", "rect"] {
            let mut payload = R::object([
                (
                    "z".into(),
                    R::Date(std::rc::Rc::new(std::cell::Cell::new(1577934245000.))),
                ),
                (
                    "a".into(),
                    R::array(vec![R::Null, R::array(vec![R::Number(2.)])]),
                ),
            ]);
            let mut tail = R::object([]);
            tail.set_field("self", payload.clone(), &mut Budget::new(1000, 100))
                .unwrap();
            payload
                .set_field("tail", tail, &mut Budget::new(1000, 100))
                .unwrap();
            let signals = crate::expression::transport::encode(
                &R::object([("$".into(), R::object([("payload".into(), payload)]))]),
                &mut Budget::new(10000, 1000),
            )
            .unwrap();
            let spec = json(format!(r#"{{"signals":[{{"name":"payload","value":null}}],"marks":[{{"type":"{kind}","encode":{{"update":{{"text":{{"value":"<safe>"}},"width":{{"value":20}},"height":{{"value":10}},"tooltip":{{"signal":"payload"}},"cursor":{{"value":"pointer"}}}}}}}}]}}"#).as_bytes());
            let request = object([
                ("spec".into(), spec),
                (
                    "options".into(),
                    object([
                        ("format".into(), string("view")),
                        ("interactive".into(), Value::Bool(true)),
                        ("state".into(), object([("signalsGraph".into(), signals)])),
                    ]),
                ),
            ]);
            let mut view = View::default();
            let output = view
                .render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
                .unwrap();
            let svg = text(json(&output).get("svg").unwrap());
            assert!(!svg.contains("<title>") && !svg.contains(" cursor=\""));
            let raw = view
                .context
                .as_ref()
                .unwrap()
                .scene
                .borrow()
                .get("$/0:0")
                .unwrap()
                .field("tooltip");
            assert_eq!(raw.field("tail.self"), raw);
            assert!(matches!(raw.get("z"), Some(R::Date(v)) if v.get() == 1577934245000.));
            let display = read(&mut view);
            assert_eq!(display.field("0.tail").text(), "{…}");
            assert_eq!(display.field("0.a.1").text(), "[…]");
            assert!(matches!(display.field("0.z"), R::Date(v) if v.get() == 1577934245000.));
            assert_eq!(display.field("1").text(), "pointer");
        }
    }
    #[test]
    fn presentation_reads_current_item_before_pulse_and_after_encoder_failure() {
        let fixture = json(include_bytes!("../test/tooltip-reference.json"));
        let request = object([
            ("spec".into(), fixture.get("timing").unwrap().clone()),
            (
                "options".into(),
                object([
                    ("format".into(), string("svg")),
                    ("interactive".into(), Value::Bool(true)),
                ]),
            ),
        ]);
        let mut view = View::default();
        view.render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
            .unwrap();
        assert_eq!(read(&mut view).get("0").unwrap().text(), "tip-0");
        assert_eq!(read(&mut view).get("1").unwrap().text(), "pointer");
        let event = br#"{"options":{"format":"svg","interactive":true,"event":{"type":"pointermove","inView":true,"item":{"id":"$/0:0","scope":"$"}}}}"#;
        view.render_request(event).unwrap();
        assert_eq!(read(&mut view).get("0").unwrap().text(), "tip-1");
        view.render_request(br#"{"options":{"format":"svg","interactive":true}}"#)
            .unwrap();
        assert_eq!(read(&mut view).get("0").unwrap().text(), "tip-1");
        assert!(
            view.render_request(
                br#"{"options":{"format":"svg","interactive":true,"signals":{"fail":true}}}"#
            )
            .is_err()
        );
        for expected in ["tip-2", "tip-3"] {
            assert!(view.render_request(event).is_err());
            let accepted = view.input_accepted;
            let ids = view.input_ids.clone();
            assert_eq!(read(&mut view).get("0").unwrap().text(), expected);
            assert_eq!(view.input_accepted, accepted);
            assert_eq!(view.input_ids, ids);
        }
    }
    #[test]
    fn presentation_is_shallow_ordered_typed_and_bounded() {
        let mut view = View::default();
        view.render_request(br#"{"spec":{"marks":[{"type":"rect","encode":{"update":{"width":{"value":20},"height":{"value":10}}}}]},"options":{"format":"svg","interactive":true}}"#).unwrap();
        let mut item = view
            .context
            .as_ref()
            .unwrap()
            .scene
            .borrow()
            .get("$/0:0")
            .unwrap()
            .clone();
        let date = R::Date(std::rc::Rc::new(std::cell::Cell::new(1577934245000.)));
        let tooltip = R::object([
            ("z".into(), date),
            (
                "a".into(),
                R::array(vec![R::Null, R::array(vec![R::Number(2.)]), item.clone()]),
            ),
            ("tail".into(), item.clone()),
        ]);
        item.set_field("tooltip", tooltip, &mut Budget::new(1000, 100))
            .unwrap();
        let result = read(&mut view).get("0").unwrap();
        let fields = result
            .enumerable_fields(&mut Budget::new(1000, 100))
            .unwrap();
        assert_eq!(
            fields
                .iter()
                .map(|(key, _)| String::from_utf16_lossy(key))
                .collect::<Vec<_>>(),
            ["z", "a", "tail"]
        );
        assert!(matches!(result.get("z"), Some(R::Date(v)) if v.get() == 1577934245000.));
        assert!(matches!(result.field("a.0"), R::Null));
        assert_eq!(result.field("a.1").text(), "[…]");
        assert_eq!(result.field("a.2").text(), "{…}");
        assert_eq!(result.field("tail").text(), "{…}");
        // Cyclic item/mark graphs remain private; only selected display fields cross.
        for (limit, value, error) in [
            ("maxOperations", 1, "operation"),
            ("maxItems", 1, "item"),
            ("maxOutputBytes", 1, "output byte"),
        ] {
            let request = format!(
                r#"{{"action":"presentation","item":"$/0:0","options":{{"limits":{{"{limit}":{value}}}}}}}"#
            );
            assert!(
                view.render_request(request.as_bytes())
                    .unwrap_err()
                    .contains(error)
            );
        }
        let missing = json(
            &view
                .render_request(br#"{"action":"presentation","item":"missing"}"#)
                .unwrap(),
        );
        let missing = GraphTracker::default()
            .decode(missing.get("graph").unwrap(), &mut Budget::new(1000, 100))
            .unwrap();
        assert!(matches!(missing.get("0"), Some(R::Undefined)));
        assert!(matches!(missing.get("1"), Some(R::Undefined)));
        assert_eq!(
            read(&mut view).get("0").unwrap().field("tail").text(),
            "{…}"
        );
    }
}

#[cfg(test)]
mod failure_sync_tests {
    use super::*;
    use crate::expression::transport::GraphTracker;
    const ERROR: &str = "Cannot access property of null or undefined";
    fn initialized() -> View {
        let mut view = View::default();
        view.render_request(br#"{"spec":{"signals":[{"name":"tick","value":0,"on":[{"events":"pointermove","update":"tick+1"}]},{"name":"cursor","value":"default","on":[{"events":"pointermove","update":"'crosshair'"}]},{"name":"selected","value":null,"on":[{"events":"pointermove","update":"event.item"}]},{"name":"fail","value":false}],"marks":[{"type":"rect","encode":{"update":{"width":{"value":20},"height":{"value":10},"tooltip":{"signal":"'tip-'+tick"},"fill":{"signal":"fail ? item.missing.value : 'steelblue'"}}}}]},"options":{"format":"view","interactive":true}}"#).unwrap();
        assert!(view.failure_sync.is_none());
        view
    }
    fn failure(view: &mut View, operations: usize, output: usize) -> String {
        view.render_request(format!(r#"{{"options":{{"format":"view","interactive":true,"signals":{{"fail":true}},"event":{{"type":"pointermove","inView":true,"item":{{"id":"$/0:0","scope":"$"}}}},"limits":{{"maxOperations":{operations},"maxOutputBytes":{output}}}}}}}"#).as_bytes()).unwrap_err()
    }
    fn receipt(view: &View) -> Value {
        mcp_protocol_rust::json::parse(
            view.failure_sync
                .as_ref()
                .expect("accepted failure snapshot"),
            Default::default(),
        )
        .unwrap()
    }
    #[test]
    fn failure_sync_publishes_partial_values_with_original_error_and_budget() {
        let mut view = initialized();
        assert_eq!(failure(&mut view, 1_000_000, 1_000_000), ERROR);
        let response = receipt(&view);
        assert_eq!(response.get("inputAccepted"), Some(&Value::Bool(true)));
        assert_eq!(response.get("initialized"), Some(&Value::Bool(true)));
        let mut wire = response.get("signalsGraph").unwrap().clone();
        let Value::Array(mut nodes) = wire.get("nodes").unwrap().clone() else {
            panic!()
        };
        for node in &mut nodes {
            let Value::Object(fields) = node else {
                panic!()
            };
            fields.retain(|(key, _)| String::from_utf16_lossy(key) != "id");
        }
        set_field(&mut wire, "nodes", Value::Array(nodes)).unwrap();
        let signals = GraphTracker::default()
            .decode(&wire, &mut Budget::new(1_000_000, 10000))
            .unwrap();
        assert_eq!(signals.field("$.cursor").text(), "crosshair");
        assert_eq!(signals.field("$.tick"), R::Number(1.));
        assert_eq!(signals.field("$.selected.tooltip").text(), "tip-1");
        assert!(response.get("liveGraph").is_some());
        let used = 1_000_000 - number(response.get("remainingOperations").unwrap()) as usize;
        assert!(used > 0 && used < 1_000_000);
        let mut exact = initialized();
        assert_eq!(failure(&mut exact, used, 1_000_000), ERROR);
        assert_eq!(
            receipt(&exact).get("remainingOperations"),
            Some(&Value::Number(0.))
        );
        let mut short = initialized();
        assert_eq!(failure(&mut short, used - 1, 1_000_000), ERROR);
        assert!(
            short.failure_sync.is_none(),
            "snapshot refuses without replacing original error"
        );
    }
    #[test]
    fn failure_sync_caps_error_plus_metadata_and_clears_before_parsing() {
        let mut baseline = initialized();
        assert_eq!(failure(&mut baseline, 1_000_000, 1_000_000), ERROR);
        let cap = ERROR.len() + baseline.failure_sync.as_ref().unwrap().len();
        for (limit, present) in [(cap, true), (cap - 1, false), (ERROR.len(), false)] {
            let mut view = initialized();
            assert_eq!(failure(&mut view, 1_000_000, limit), ERROR);
            assert_eq!(view.failure_sync.is_some(), present);
        }
        assert!(baseline.render_request(b"{").is_err());
        assert!(
            baseline.failure_sync.is_none(),
            "malformed next input must not expose old metadata"
        );
        assert_eq!(failure(&mut baseline, 1_000_000, 1_000_000), ERROR);
        assert!(baseline.failure_sync.is_some());
        baseline
            .render_request(
                br#"{"options":{"format":"view","interactive":true,"signals":{"fail":false}}}"#,
            )
            .unwrap();
        assert!(baseline.failure_sync.is_none());
    }
    #[test]
    fn failure_sync_does_not_capture_resources_or_rejected_admission() {
        let mut view = initialized();
        assert!(failure(&mut view, 0, 1_000_000).contains("operation limit"));
        assert!(!view.input_accepted);
        assert!(view.failure_sync.is_none());
        for options in [
            r#"{"format":"svg","interactive":true,"signals":{"fail":true}}"#,
            r#"{"format":"view","interactive":false,"signals":{"fail":true}}"#,
        ] {
            let mut excluded = initialized();
            assert_eq!(
                excluded
                    .render_request(format!(r#"{{"options":{options}}}"#).as_bytes())
                    .unwrap_err(),
                ERROR
            );
            assert!(excluded.failure_sync.is_none());
        }
        let mut resource = View::default();
        let error = resource.render_request(br#"{"spec":{"data":[{"name":"rows","url":"data.json"}]},"options":{"format":"view","interactive":true}}"#).unwrap_err();
        assert!(error.starts_with("\0data:"));
        assert!(resource.pending.is_some());
        assert!(resource.failure_sync.is_none());
        assert!(resource.resource_update(&error).is_ok());
        assert!(resource.pending.is_some());
        assert!(resource.failure_sync.is_none());
    }
}
