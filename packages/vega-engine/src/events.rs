use crate::{
    Budget,
    context::RenderContext,
    expression::RuntimeValue as R,
    value::{Value, number, object, string, text, truthy},
};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug)]
pub struct State {
    pub signals: BTreeMap<String, BTreeMap<String, R>>,
    pub streams: BTreeMap<String, Value>,
    pub processed: BTreeSet<String>,
    pub event: R,
    pub dirty: bool,
    pub listeners: BTreeMap<String, bool>,
    pub container_resize: bool,
    pub hover: Option<String>,
    pub hover_values: BTreeMap<String, BTreeMap<String, R>>,
    pub debounce: BTreeMap<String, (R, f64)>,
    pub consumed_events: Vec<f64>,
    fired: Option<R>,
    pub timers: Vec<f64>,
    pub pending_signals: BTreeMap<String, BTreeSet<String>>,
    pub signal_versions: BTreeMap<String, BTreeMap<String, u64>>,
    scales: BTreeMap<String, BTreeMap<String, crate::scale::Scale>>,
    signal_streams: BTreeMap<String, R>,
}

impl Default for State {
    fn default() -> Self {
        Self {
            signals: BTreeMap::new(),
            streams: BTreeMap::new(),
            processed: BTreeSet::new(),
            event: R::Null,
            dirty: false,
            listeners: BTreeMap::new(),
            container_resize: false,
            hover: None,
            hover_values: BTreeMap::new(),
            debounce: BTreeMap::new(),
            consumed_events: Vec::new(),
            fired: None,
            timers: Vec::new(),
            pending_signals: BTreeMap::new(),
            signal_versions: BTreeMap::new(),
            scales: BTreeMap::new(),
            signal_streams: BTreeMap::new(),
        }
    }
}

pub fn selector(source: &str) -> Result<Value, String> {
    if source.len() > 65536 {
        return Err("Event selector exceeds size limit".into());
    }
    Ok(Value::Array(
        split(source, ',')?
            .into_iter()
            .map(|source| single(source, 0))
            .collect::<Result<_, _>>()?,
    ))
}
fn matches(
    stream: &Value,
    id: &str,
    context: &RenderContext,
    state: &mut State,
    budget: &mut Budget,
) -> Result<bool, String> {
    budget.charge(1)?;
    if let Value::String(source) = stream {
        return matches(
            &selector(&String::from_utf16_lossy(source))?,
            id,
            context,
            state,
            budget,
        );
    }
    if let Value::Array(streams) = stream {
        let mut matched = false;
        let mut fired = None;
        for (i, stream) in streams.iter().enumerate() {
            if matches(stream, &format!("{id}.{i}"), context, state, budget)? {
                matched = true;
                fired = state.fired.take().or(fired);
            }
        }
        state.fired = fired;
        return Ok(matched);
    }
    if state
        .event
        .get("type")
        .is_some_and(|v| v.text() == "__vega_debounce")
        && state.event.get("stream").is_some_and(|v| v.text() == id)
    {
        let now = state
            .event
            .get("timeStamp")
            .map(|v| v.number())
            .unwrap_or(0.);
        if state.debounce.get(id).is_none_or(|(_, due)| now < *due) {
            return Ok(false);
        }
        if stream.get("consume") == Some(&Value::Bool(true)) {
            let event_id = event_id(&state.debounce[id].0);
            state.consume(event_id, budget)?;
        }
        state.fired = state.debounce.remove(id).map(|(event, _)| event);
        return Ok(true);
    }
    let nested = if let Some(merge) = stream.get("merge") {
        Some(matches(merge, id, context, state, budget)?)
    } else if let Some(nested) = stream.get("stream") {
        Some(matches(
            nested,
            &format!("{id}:stream"),
            context,
            state,
            budget,
        )?)
    } else {
        None
    };
    let fired = state.fired.take();
    if let Some(Value::Array(pair)) = stream.get("between") {
        if pair.len() != 2 {
            return Err("Event between requires two streams".into());
        }
        let key = format!("{id}:active");
        let ending = matches(&pair[1], &format!("{id}:end"), context, state, budget)?;
        state.fired = None;
        let starting = matches(&pair[0], &format!("{id}:start"), context, state, budget)?;
        state.fired = None;
        if ending {
            state.streams.insert(key.clone(), Value::Bool(false));
        } else if starting {
            state.streams.insert(key.clone(), Value::Bool(true));
        }
        if !state.streams.get(&key).is_some_and(truthy) {
            return Ok(false);
        }
    }
    if nested == Some(false) {
        return Ok(false);
    }
    let event = fired.as_ref().unwrap_or(&state.event);
    let timer = nested.is_none() && stream.get("type").is_some_and(|v| text(v) == "timer");
    if nested.is_none() {
        let source = stream
            .get("source")
            .map(text)
            .unwrap_or_else(|| "scope".into());
        let container_event = event.get("source").is_some_and(|v| v.text() == "container");
        if (source == "container") != container_event
            || (source == "container" && event.get("type").is_none_or(|v| v.text() != "resize"))
        {
            return Ok(false);
        }
        if source != "window" && source != "timer" && event.get("inView") == Some(R::Bool(false)) {
            return Ok(false);
        }
        if source == "scope"
            && let Some(scope) = event.get("scope")
        {
            let scope = scope.text();
            if scope != context.scope && !scope.starts_with(&format!("{}/", context.scope)) {
                return Ok(false);
            }
        }
        if timer
            && event.get("interval").is_some_and(|interval| {
                interval.number() != stream.get("throttle").map(number).unwrap_or(16.)
            })
        {
            return Ok(false);
        }
        if stream.get("type").map(text) != event.get("type").map(|v| v.text()) {
            return Ok(false);
        }
        if let Some(source) = stream.get("source")
            && text(source) == "window"
            && event.get("source").is_some_and(|v| v.text() != "window")
        {
            return Ok(false);
        }
    }
    let item = event.get("item").unwrap_or(R::Undefined);
    for (selector, path) in [
        ("markname", "mark.name"),
        ("marktype", "mark.marktype"),
        ("markrole", "mark.role"),
    ] {
        if !timer
            && let Some(value) = stream.get(selector)
            && (!item.truthy()
                || (selector != "marktype" || text(value) != "*")
                    && text(value) != item.field(path).text())
        {
            return Ok(false);
        }
    }
    if let Some(filters) = stream.get("filter") {
        let filters = match filters {
            Value::Array(v) => v.clone(),
            v => vec![v.clone()],
        };
        let datum = item.get("datum").unwrap_or(R::Undefined);
        let mut event_context = context.clone();
        event_context.event = event.clone();
        for filter in filters {
            if !event_context
                .evaluate(&text(&filter), &datum, budget)?
                .truthy()
            {
                return Ok(false);
            }
        }
    }
    if !timer && let Some(rate) = stream.get("throttle") {
        let key = format!("{id}:time");
        let time = state
            .event
            .get("timeStamp")
            .map(|v| v.number())
            .unwrap_or(0.);
        if state
            .streams
            .get(&key)
            .is_some_and(|previous| time - number(previous) <= number(rate))
        {
            return Ok(false);
        }
        state.streams.insert(key, Value::Number(time));
    }
    if !timer && let Some(delay) = stream.get("debounce") {
        let delay = number(delay);
        if !delay.is_finite() || delay < 0. {
            return Err("Invalid debounce delay".into());
        }
        let now = state
            .event
            .get("timeStamp")
            .map(|v| v.number())
            .unwrap_or(0.);
        budget.items(state.debounce.len() + usize::from(!state.debounce.contains_key(id)))?;
        state
            .debounce
            .insert(id.into(), (event.clone(), now + delay));
        return Ok(false);
    }
    if !timer && stream.get("consume") == Some(&Value::Bool(true)) {
        let event_id = event_id(event);
        state.consume(event_id, budget)?;
    }
    state.fired = fired;
    Ok(true)
}

fn event_id(event: &R) -> Option<f64> {
    match event.get("__vegaEventId") {
        Some(R::Number(id)) if (1. ..=9_007_199_254_740_991.).contains(&id) && id.fract() == 0. => {
            Some(id)
        }
        _ => None,
    }
}

fn split(source: &str, separator: char) -> Result<Vec<&str>, String> {
    let mut start = 0;
    let mut parts = Vec::new();
    let mut stack = Vec::new();
    let mut quote = None;
    let mut escaped = false;
    for (index, ch) in source.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if quote.is_some() && ch == '\\' {
            escaped = true;
            continue;
        }
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            }
            continue;
        }
        if ch == '\'' || ch == '"' {
            quote = Some(ch);
            continue;
        }
        match ch {
            '[' | '{' | '(' => stack.push(ch),
            ']' | '}' | ')' => {
                let expected = match ch {
                    ']' => '[',
                    '}' => '{',
                    _ => '(',
                };
                if stack.pop() != Some(expected) {
                    return Err("Unbalanced event selector".into());
                }
            }
            _ if ch == separator && stack.is_empty() => {
                parts.push(source[start..index].trim());
                start = index + ch.len_utf8();
            }
            _ => (),
        }
    }
    if quote.is_some() || !stack.is_empty() {
        return Err("Unclosed event selector".into());
    }
    parts.push(source[start..].trim());
    Ok(parts)
}

fn single(source: &str, depth: usize) -> Result<Value, String> {
    if depth > 128 {
        return Err("Event selector nesting limit exceeded".into());
    }
    let pieces = split(source, '>')?;
    if pieces.len() >= 2 {
        let between = pieces[0]
            .strip_prefix('[')
            .and_then(|v| v.strip_suffix(']'))
            .ok_or("Ordered events require [start, end]")?;
        let pair = split(between, ',')?;
        if pair.len() != 2 {
            return Err("Ordered events require start and end selectors".into());
        }
        let mut stream = single(&pieces[1..].join(">"), depth + 1)?;
        let between = Value::Array(
            pair.into_iter()
                .map(|source| single(source, depth + 1))
                .collect::<Result<_, _>>()?,
        );
        if stream.get("between").is_some() {
            return Ok(object([
                ("between".into(), between),
                ("stream".into(), stream),
            ]));
        }
        crate::value::set_field(&mut stream, "between", between)?;
        return Ok(stream);
    }
    let end = source.find(['[', '!', '{']).unwrap_or(source.len());
    let name = source[..end].trim();
    let mut fields = vec![];
    if let Some(interval) = name.strip_prefix("timer:") {
        let interval = interval
            .parse::<f64>()
            .map_err(|_| "Invalid timer interval")?;
        if !interval.is_finite() || interval < 0. {
            return Err("Invalid timer interval".into());
        }
        fields.extend([
            ("source".into(), string("timer")),
            ("type".into(), string("timer")),
            ("throttle".into(), Value::Number(interval)),
        ]);
    } else {
        let kind = if let Some((target, kind)) = name.split_once(':') {
            if matches!(target, "window" | "view" | "scope" | "container") {
                fields.push(("source".into(), string(target)));
            } else {
                fields.push(("source".into(), string("scope")));
                fields.push((
                    if target.starts_with('@') {
                        "markname"
                    } else {
                        "marktype"
                    }
                    .into(),
                    string(target.trim_start_matches('@')),
                ));
            }
            kind
        } else {
            fields.push(("source".into(), string("scope")));
            name
        };
        if kind.is_empty()
            || !kind
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
        {
            return Err("Invalid event type".into());
        }
        fields.push(("type".into(), string(kind)));
    }
    let mut tail = &source[end..];
    while !tail.trim().is_empty() {
        tail = tail.trim();
        if let Some(rest) = tail.strip_prefix('!') {
            fields.push(("consume".into(), Value::Bool(true)));
            tail = rest;
            continue;
        }
        let first = tail.chars().next().unwrap();
        if first != '[' && first != '{' {
            return Err("Invalid event selector suffix".into());
        }
        let close = if first == '[' { ']' } else { '}' };
        let mut depth = 0;
        let mut quote = None;
        let mut escaped = false;
        let mut end = None;
        for (i, c) in tail.char_indices() {
            if escaped {
                escaped = false;
                continue;
            }
            if quote.is_some() && c == '\\' {
                escaped = true;
                continue;
            }
            if let Some(q) = quote {
                if c == q {
                    quote = None;
                }
                continue;
            }
            if c == '\'' || c == '"' {
                quote = Some(c);
                continue;
            }
            if c == first {
                depth += 1;
            } else if c == close {
                depth -= 1;
                if depth == 0 {
                    end = Some(i);
                    break;
                }
            }
        }
        let end = end.ok_or("Unclosed event selector suffix")?;
        let contents = tail[1..end].trim();
        if first == '[' {
            if contents.is_empty() {
                return Err("Empty event filter".into());
            }
            if let Some((_, Value::Array(filters))) = fields.iter_mut().find(|(k, _)| k == "filter")
            {
                filters.push(string(contents));
            } else {
                fields.push(("filter".into(), Value::Array(vec![string(contents)])));
            }
        } else {
            let values = contents.split(',').collect::<Vec<_>>();
            if values.len() > 2 {
                return Err("Invalid event rate limits".into());
            }
            for (i, value) in values.iter().enumerate() {
                let value = value
                    .trim()
                    .parse::<f64>()
                    .map_err(|_| "Invalid event rate limit")?;
                if !value.is_finite() || value < 0. {
                    return Err("Event rate limits must be nonnegative".into());
                }
                fields.push((
                    if i == 0 { "throttle" } else { "debounce" }.into(),
                    Value::Number(value),
                ));
            }
        }
        tail = &tail[end + 1..];
    }
    Ok(object(fields))
}

impl State {
    fn consume(&mut self, event_id: Option<f64>, budget: &mut Budget) -> Result<(), String> {
        if let Some(id) = event_id {
            budget.charge(self.consumed_events.len())?;
            if !self.consumed_events.contains(&id) {
                budget.items(self.consumed_events.len() + 1)?;
                self.consumed_events.push(id);
            }
        }
        self.streams.insert("consume".into(), Value::Bool(true));
        Ok(())
    }
    pub(crate) fn force_signal(&mut self, scope: &str, name: &str) {
        let version = self
            .signal_versions
            .entry(scope.into())
            .or_default()
            .entry(name.into())
            .or_default();
        *version = version.saturating_add(1);
    }
    pub(crate) fn retain_scopes(
        &mut self,
        scopes: &BTreeSet<String>,
        budget: &mut Budget,
    ) -> Result<(), String> {
        budget.charge(self.signals.len() + self.scales.len() + self.processed.len())?;
        self.signals.retain(|scope, _| scopes.contains(scope));
        self.scales.retain(|scope, _| scopes.contains(scope));
        self.signal_versions
            .retain(|scope, _| scopes.contains(scope));
        self.processed.retain(|scope| scopes.contains(scope));
        self.pending_signals
            .retain(|scope, _| scopes.contains(scope));
        let consume = self.streams.remove("consume");
        crate::context::retain_scoped(&mut self.streams, scopes, budget)?;
        if let Some(consume) = consume {
            self.streams.insert("consume".into(), consume);
        }
        crate::context::retain_scoped(&mut self.signal_streams, scopes, budget)?;
        crate::context::retain_scoped(&mut self.debounce, scopes, budget)?;
        Ok(())
    }
    pub fn load(value: &Value, event: R, budget: &mut Budget) -> Result<Self, String> {
        let mut state = Self {
            event,
            ..Self::default()
        };
        state.hover = value.get("hover").filter(|v| **v != Value::Null).map(text);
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
        let signals = if let Some(graph) = value.get("signalsGraph") {
            // A saved state belongs to a new View; only references within the
            // snapshot survive, not identities owned by the previous tracker.
            let mut graph = graph.clone();
            if let Value::Object(fields) = &mut graph
                && let Some((_, Value::Array(nodes))) = fields
                    .iter_mut()
                    .find(|(key, _)| String::from_utf16_lossy(key) == "nodes")
            {
                budget.charge(nodes.len())?;
                for node in nodes {
                    if let Value::Object(fields) = node {
                        fields.retain(|(key, _)| String::from_utf16_lossy(key) != "id");
                    }
                }
            }
            let tracker = budget
                .graph
                .clone()
                .ok_or("Missing runtime graph tracker")?;
            tracker.borrow_mut().decode(&graph, budget)?
        } else {
            R::from_value(value.get("signals").unwrap_or(&Value::Null), budget, 0)?
        };
        if let R::Object(scopes) = signals {
            for (scope, signals) in scopes.borrow().iter() {
                if let R::Object(signals) = signals {
                    state.signals.insert(
                        String::from_utf16_lossy(scope),
                        signals
                            .borrow()
                            .iter()
                            .map(|(key, value)| (String::from_utf16_lossy(key), value.clone()))
                            .collect(),
                    );
                }
            }
        }
        if let Some(Value::Object(streams)) = value.get("streams") {
            state.streams = streams
                .iter()
                .filter(|(key, _)| String::from_utf16_lossy(key) != "consume")
                .map(|(key, value)| (String::from_utf16_lossy(key), value.clone()))
                .collect();
        }
        Ok(state)
    }
    pub fn value(&self, budget: &mut Budget) -> Result<Value, String> {
        budget.charge(self.debounce.len() + self.consumed_events.len())?;
        Ok(object([
            (
                "signalsGraph".into(),
                budget
                    .graph
                    .clone()
                    .ok_or("Missing runtime graph tracker")?
                    .borrow_mut()
                    .encode(
                        &R::object(self.signals.iter().map(|(scope, signals)| {
                            (
                                scope.clone(),
                                R::object(
                                    signals
                                        .iter()
                                        .map(|(name, value)| (name.clone(), value.clone())),
                                ),
                            )
                        })),
                        budget,
                    )?,
            ),
            (
                "hover".into(),
                self.hover
                    .as_ref()
                    .map(|id| string(id))
                    .unwrap_or(Value::Null),
            ),
            ("streams".into(), object(self.streams.clone())),
            (
                "consumedEvents".into(),
                Value::Array(
                    self.consumed_events
                        .iter()
                        .copied()
                        .map(Value::Number)
                        .collect(),
                ),
            ),
            (
                "debounce".into(),
                Value::Array(
                    self.debounce
                        .iter()
                        .map(|(id, (event, due))| {
                            let mut fields = vec![
                                ("id".into(), string(id)),
                                ("due".into(), Value::Number(*due)),
                            ];
                            if let Some(id) = event_id(event) {
                                fields.push(("eventId".into(), Value::Number(id)));
                            }
                            object(fields)
                        })
                        .collect(),
                ),
            ),
            (
                "timers".into(),
                Value::Array(self.timers.iter().copied().map(Value::Number).collect()),
            ),
            ("containerResize".into(), Value::Bool(self.container_resize)),
            (
                "listeners".into(),
                object(
                    self.listeners
                        .iter()
                        .map(|(name, consume)| (name.clone(), Value::Bool(*consume))),
                ),
            ),
        ]))
    }
}

pub fn apply(
    signals: &[&Value],
    context: &mut RenderContext,
    budget: &mut Budget,
) -> Result<bool, String> {
    let Some(shared) = context.state.clone() else {
        return Ok(false);
    };
    let mut state = shared.borrow_mut();
    let first_pass = state.processed.insert(context.scope.clone());
    if signals.is_empty() {
        return Ok(false);
    }
    let mut changed = state
        .pending_signals
        .remove(&context.scope)
        .unwrap_or_default();
    if let Some(previous) = state.signals.get(&context.scope) {
        changed.extend(
            signals
                .iter()
                .filter_map(|signal| signal.get("name").map(text))
                .filter(|name| previous.get(name) != context.signals.get(name)),
        );
    }
    let mut changed_scales = state
        .scales
        .get(&context.scope)
        .map(|previous| {
            context
                .scales
                .iter()
                .filter(|(name, scale)| previous.get(*name) != Some(*scale))
                .map(|(name, _)| name.clone())
                .collect::<BTreeSet<_>>()
        })
        .unwrap_or_default();
    let mut any = false;
    for (index, signal) in signals.iter().enumerate().filter(|_| first_pass) {
        let name = text(signal.get("name").ok_or("Signal requires a name")?);
        if let Some(Value::Array(handlers)) = signal.get("on") {
            for (handler_index, handler) in handlers.iter().enumerate() {
                let source = handler
                    .get("events")
                    .ok_or("Signal handler requires events")?;
                let parsed;
                let events = if matches!(source, Value::String(_)) {
                    parsed = selector(&text(source))?;
                    &parsed
                } else {
                    source
                };
                register(events, false, context, &mut state, budget)?;
                if events.get("signal").is_some() || events.get("scale").is_some() {
                    continue;
                }
                let id = format!("{}:{index}:{handler_index}", context.scope);
                if state.event != R::Null && matches(events, &id, context, &mut state, budget)? {
                    let value = if let Some(event) = state.fired.take() {
                        let mut event_context = context.clone();
                        event_context.event = event;
                        handler_value(handler, &event_context, budget)?
                    } else {
                        handler_value(handler, context, budget)?
                    };
                    let different = context.signals.get(&name) != Some(&value);
                    context.signals.insert(name.clone(), value.clone());
                    let forced = handler.get("force") == Some(&Value::Bool(true));
                    if forced {
                        state.force_signal(&context.scope, &name);
                    }
                    if different || forced {
                        changed.insert(name.clone());
                        any = true;
                    }
                    push_outer(signal, &name, value, forced, context, &mut state);
                }
            }
        }
    }
    for _ in 0..signals.len() + 1 {
        if changed.is_empty() && changed_scales.is_empty() {
            break;
        }
        let mut next = BTreeSet::new();
        let mut evaluated = BTreeMap::new();
        for signal in signals {
            budget.charge(1)?;
            let name = text(signal.get("name").unwrap());
            let mut value = None;
            let mut forced = false;
            if let Some(update) = signal.get("update") {
                let expression = crate::expression::Expression::parse(&text(update), budget)?;
                if expression
                    .dependencies()
                    .iter()
                    .any(|name| changed.contains(name))
                {
                    value = Some(context.evaluate(&text(update), &R::Undefined, budget)?);
                }
            }
            if let Some(Value::Array(handlers)) = signal.get("on") {
                for handler in handlers {
                    let events = handler.get("events").unwrap_or(&Value::Null);
                    if changed_stream(
                        events,
                        (&changed, &changed_scales),
                        context,
                        &mut state,
                        &mut evaluated,
                        budget,
                    )? {
                        value = Some(handler_value(handler, context, budget)?);
                        forced |= handler.get("force") == Some(&Value::Bool(true));
                    }
                }
            }
            if let Some(value) = value
                && (context.signals.get(&name) != Some(&value) || forced)
            {
                if forced {
                    state.force_signal(&context.scope, &name);
                }
                context.signals.insert(name.clone(), value.clone());
                next.insert(name.clone());
                any = true;
                push_outer(signal, &name, value, forced, context, &mut state);
            }
        }
        changed = next;
        changed_scales.clear();
    }
    if !changed.is_empty() {
        return Err("Cyclic signal event dependency".into());
    }
    let saved = signals
        .iter()
        .filter_map(|signal| signal.get("name").map(text))
        .filter_map(|name| {
            context
                .signals
                .get(&name)
                .cloned()
                .map(|value| (name, value))
        })
        .collect::<BTreeMap<_, _>>();
    state
        .signals
        .entry(context.scope.clone())
        .or_default()
        .extend(saved);
    state
        .scales
        .insert(context.scope.clone(), context.scales.clone());
    Ok(any)
}
fn changed_stream(
    stream: &Value,
    changed: (&BTreeSet<String>, &BTreeSet<String>),
    context: &RenderContext,
    state: &mut State,
    evaluated: &mut BTreeMap<String, bool>,
    budget: &mut Budget,
) -> Result<bool, String> {
    budget.charge(1)?;
    if let Value::Array(streams) = stream {
        let mut matches = false;
        for stream in streams {
            matches |= changed_stream(stream, changed, context, state, evaluated, budget)?;
        }
        return Ok(matches);
    }
    if let Some(merge) = stream.get("merge") {
        return changed_stream(merge, changed, context, state, evaluated, budget);
    }
    if let Some(source) = stream.get("signal") {
        let source = text(source);
        if changed.0.contains(&source) {
            return Ok(true);
        }
        let key = format!("{}:{source}", context.scope);
        if let Some(matched) = evaluated.get(&key) {
            return Ok(*matched);
        }
        let expression = context.compiled(&source, budget)?;
        let matched = if expression
            .dependencies()
            .iter()
            .any(|name| changed.0.contains(name))
        {
            let value = context.evaluate(&source, &R::Undefined, budget)?;
            let different = state.signal_streams.get(&key) != Some(&value);
            state.signal_streams.insert(key.clone(), value);
            different
        } else {
            false
        };
        evaluated.insert(key, matched);
        return Ok(matched);
    }
    Ok(stream
        .get("scale")
        .is_some_and(|name| changed.1.contains(&text(name))))
}

fn register(
    events: &Value,
    consume: bool,
    context: &RenderContext,
    state: &mut State,
    budget: &mut Budget,
) -> Result<(), String> {
    budget.charge(1)?;
    let consume = consume || events.get("consume") == Some(&Value::Bool(true));
    if let Value::Array(events) = events {
        for event in events {
            register(event, consume, context, state, budget)?;
        }
    }
    if let Some(merge) = events.get("merge") {
        register(merge, consume, context, state, budget)?;
    }
    if let Some(stream) = events.get("stream") {
        register(stream, consume, context, state, budget)?;
    }
    if let Some(between) = events.get("between") {
        register(between, false, context, state, budget)?;
    }
    if let Some(source) = events.get("signal") {
        let source = text(source);
        let key = format!("{}:{source}", context.scope);
        if let std::collections::btree_map::Entry::Vacant(entry) = state.signal_streams.entry(key) {
            let value = context.evaluate(&source, &R::Undefined, budget)?;
            entry.insert(value);
        }
    }
    if let Some(kind) = events.get("type") {
        if events.get("source").is_some_and(|s| text(s) == "container") {
            state.container_resize |= text(kind) == "resize";
        } else if text(kind) == "timer" {
            let interval = events.get("throttle").map(number).unwrap_or(16.);
            if !interval.is_finite() || interval < 0. {
                return Err("Invalid timer interval".into());
            }
            if !state.timers.contains(&interval) {
                budget.items(state.timers.len() + 1)?;
                state.timers.push(interval);
            }
        } else {
            *state.listeners.entry(text(kind)).or_default() |= consume;
        }
    }
    Ok(())
}

fn handler_value(
    handler: &Value,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<R, String> {
    if let Some(update) = handler.get("update") {
        if update.get("signal").is_some() {
            return context.encode(update, &R::Undefined, budget);
        }
        let datum = context.event.field("item.datum");
        return context.evaluate(&text(update), &datum, budget);
    }
    if let Some(value) = handler.get("value") {
        return R::from_value(value, budget, 0);
    }
    Err("Signal handler requires update or value".into())
}

fn push_outer(
    signal: &Value,
    name: &str,
    value: R,
    forced: bool,
    context: &RenderContext,
    state: &mut State,
) {
    if signal.get("push").is_some_and(|v| text(v) == "outer") {
        let mut scope = context.scope.as_str();
        while let Some((parent, _)) = scope.rsplit_once('/') {
            scope = parent;
            if let Some(signals) = state.signals.get_mut(scope)
                && signals.contains_key(name)
            {
                if signals.get(name) != Some(&value) || forced {
                    signals.insert(name.into(), value);
                    state.dirty = true;
                    if forced {
                        state.force_signal(scope, name);
                    }
                }
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn parse(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }
    fn dispatch(stream: &Value, state: &mut State, event: &str) -> bool {
        let mut budget = Budget::new(100000, 1000);
        state.event = R::from_value(&parse(event), &mut budget, 0).unwrap();
        state.fired = None;
        let context = RenderContext {
            event: state.event.clone(),
            ..RenderContext::default()
        };
        matches(stream, "test", &context, state, &mut budget).unwrap()
    }
    fn exported(state: &State) -> Value {
        let mut budget = Budget::new(100000, 1000);
        budget.graph = Some(Default::default());
        state.value(&mut budget).unwrap()
    }
    #[test]
    fn delayed_consumption_uses_replacement_identity_even_at_the_same_deadline() {
        let stream =
            parse(r#"{"type":"click","debounce":20,"consume":true,"filter":"event.shiftKey"}"#);
        let mut state = State::default();
        for id in [1, 2] {
            assert!(!dispatch(
                &stream,
                &mut state,
                &format!(
                    r#"{{"type":"click","timeStamp":1000,"shiftKey":true,"__vegaEventId":{id}}}"#
                )
            ));
        }
        assert!(!dispatch(
            &stream,
            &mut state,
            r#"{"type":"click","timeStamp":1005,"shiftKey":false,"__vegaEventId":3}"#
        ));
        assert_eq!(
            exported(&state).get("debounce"),
            Some(&parse(r#"[{"id":"test","due":1020,"eventId":2}]"#))
        );
        assert_eq!(exported(&state).get("consumedEvents"), Some(&parse("[]")));
        assert!(dispatch(
            &stream,
            &mut state,
            r#"{"type":"__vega_debounce","stream":"test","timeStamp":1020,"__vegaEventId":99}"#
        ));
        let saved = exported(&state);
        assert_eq!(saved.get("consumedEvents"), Some(&parse("[2]")));
        assert_eq!(saved.get("debounce"), Some(&parse("[]")));
        assert_eq!(
            saved.get("streams").unwrap().get("consume"),
            Some(&Value::Bool(true))
        );
        let mut budget = Budget::new(100000, 1000);
        budget.graph = Some(Default::default());
        let restored = State::load(&saved, R::Null, &mut budget).unwrap();
        assert_eq!(
            exported(&restored).get("consumedEvents"),
            Some(&parse("[]"))
        );
        assert!(restored.debounce.is_empty());
    }
    #[test]
    fn nested_debounce_carries_original_identity_through_each_deadline() {
        let stream =
            parse(r#"{"stream":{"type":"click","debounce":20},"debounce":30,"consume":true}"#);
        let mut state = State::default();
        assert!(!dispatch(
            &stream,
            &mut state,
            r#"{"type":"click","timeStamp":1000,"__vegaEventId":7}"#
        ));
        assert_eq!(
            exported(&state).get("debounce"),
            Some(&parse(r#"[{"id":"test:stream","due":1020,"eventId":7}]"#))
        );
        assert!(!dispatch(
            &stream,
            &mut state,
            r#"{"type":"__vega_debounce","stream":"test:stream","timeStamp":1020,"__vegaEventId":8}"#
        ));
        assert_eq!(
            exported(&state).get("debounce"),
            Some(&parse(r#"[{"id":"test","due":1050,"eventId":7}]"#))
        );
        assert!(dispatch(
            &stream,
            &mut state,
            r#"{"type":"__vega_debounce","stream":"test","timeStamp":1050,"__vegaEventId":9}"#
        ));
        assert_eq!(exported(&state).get("consumedEvents"), Some(&parse("[7]")));
    }
    #[test]
    fn nested_consumers_deduplicate_original_event_identity() {
        let stream =
            parse(r#"{"stream":{"type":"click","debounce":20,"consume":true},"consume":true}"#);
        let mut state = State::default();
        assert!(!dispatch(
            &stream,
            &mut state,
            r#"{"type":"click","timeStamp":1000,"__vegaEventId":11}"#
        ));
        assert!(dispatch(
            &stream,
            &mut state,
            r#"{"type":"__vega_debounce","stream":"test:stream","timeStamp":1020}"#
        ));
        assert_eq!(exported(&state).get("consumedEvents"), Some(&parse("[11]")));
    }
    #[test]
    fn retained_debounce_records_allow_replacement_at_the_item_limit() {
        let stream = parse(r#"{"type":"click","debounce":20}"#);
        let mut state = State::default();
        let mut budget = Budget::new(100000, 1);
        let mut context = RenderContext::default();
        for id in [1, 2] {
            state.event = R::object([
                ("type".into(), R::String("click".encode_utf16().collect())),
                ("__vegaEventId".into(), R::Number(f64::from(id))),
            ]);
            context.event = state.event.clone();
            assert!(!matches(&stream, "$/gone:0:0", &context, &mut state, &mut budget).unwrap());
        }
        assert_eq!(state.debounce.len(), 1);
        assert!(
            matches(&stream, "$:0:0", &context, &mut state, &mut budget)
                .unwrap_err()
                .contains("item limit")
        );
        state
            .retain_scopes(&BTreeSet::from(["$".into()]), &mut budget)
            .unwrap();
        assert!(state.debounce.is_empty());
    }
    #[test]
    fn consumed_event_ids_only_accept_positive_safe_integers() {
        let stream = parse(r#"{"type":"click","consume":true}"#);
        for token in [
            "null",
            "true",
            "\"1\"",
            "0",
            "-1",
            "1.5",
            "9007199254740992",
        ] {
            let mut state = State::default();
            assert!(dispatch(
                &stream,
                &mut state,
                &format!(r#"{{"type":"click","__vegaEventId":{token}}}"#)
            ));
            assert_eq!(
                exported(&state).get("consumedEvents"),
                Some(&parse("[]")),
                "{token}"
            );
            assert!(state.streams.get("consume").is_some_and(truthy));
        }
        let mut state = State::default();
        assert!(dispatch(
            &stream,
            &mut state,
            r#"{"type":"click","__vegaEventId":9007199254740991}"#
        ));
        assert_eq!(
            exported(&state).get("consumedEvents"),
            Some(&parse("[9007199254740991]"))
        );
    }
    #[test]
    fn consumed_event_ids_are_bounded_without_charging_duplicates_as_items() {
        let stream = parse(r#"{"type":"click","consume":true}"#);
        let mut state = State::default();
        let mut budget = Budget::new(100000, 1);
        let mut context = RenderContext::default();
        for id in [1, 1, 2] {
            state.event = R::object([
                ("type".into(), R::String("click".encode_utf16().collect())),
                ("__vegaEventId".into(), R::Number(f64::from(id))),
            ]);
            context.event = state.event.clone();
            let result = matches(&stream, "test", &context, &mut state, &mut budget);
            if id == 2 {
                assert!(result.unwrap_err().contains("item limit"));
            } else {
                assert!(result.unwrap());
            }
        }
        assert_eq!(exported(&state).get("consumedEvents"), Some(&parse("[1]")));
    }
    #[test]
    fn merged_stream_applies_outer_between_filter_throttle_and_consume() {
        let stream = parse(
            r#"{"merge":[{"type":"click"},{"type":"pointermove"}],"between":[{"type":"pointerdown"},{"type":"pointerup"}],"filter":"event.buttons === 1","throttle":10,"consume":true}"#,
        );
        let mut state = State::default();
        for (event, expected) in [
            (r#"{"type":"click","buttons":1,"timeStamp":1000}"#, false),
            (r#"{"type":"pointerdown","timeStamp":1001}"#, false),
            (r#"{"type":"click","buttons":0,"timeStamp":1002}"#, false),
            (r#"{"type":"click","buttons":1,"timeStamp":1003}"#, true),
            (
                r#"{"type":"pointermove","buttons":1,"timeStamp":1013}"#,
                false,
            ),
            (
                r#"{"type":"pointermove","buttons":1,"timeStamp":1014}"#,
                true,
            ),
            (r#"{"type":"pointerup","timeStamp":1015}"#, false),
            (r#"{"type":"click","buttons":1,"timeStamp":1030}"#, false),
        ] {
            state.streams.remove("consume");
            assert_eq!(dispatch(&stream, &mut state, event), expected, "{event}");
            assert_eq!(state.streams.get("consume").is_some_and(truthy), expected);
        }
    }
    #[test]
    fn nested_stream_registers_and_filters_its_source() {
        let stream = parse(r#"{"stream":{"type":"click"},"filter":"event.buttons === 1"}"#);
        let mut state = State::default();
        register(
            &stream,
            false,
            &RenderContext::default(),
            &mut state,
            &mut Budget::new(100000, 1000),
        )
        .unwrap();
        assert!(state.listeners.contains_key("click"));
        assert!(!dispatch(
            &stream,
            &mut state,
            r#"{"type":"click","buttons":0}"#
        ));
        assert!(dispatch(
            &stream,
            &mut state,
            r#"{"type":"click","buttons":1}"#
        ));
    }
    #[test]
    fn consuming_wrappers_register_nonpassive_descendants() {
        let stream = parse(
            r#"{"merge":[{"stream":{"type":"click"}},{"type":"pointermove"}],"consume":true,"between":[{"type":"pointerdown"},{"type":"pointerup"}]}"#,
        );
        let mut state = State::default();
        register(
            &stream,
            false,
            &RenderContext::default(),
            &mut state,
            &mut Budget::new(100000, 1000),
        )
        .unwrap();
        assert_eq!(
            state.listeners,
            BTreeMap::from([
                ("click".into(), true),
                ("pointermove".into(), true),
                ("pointerdown".into(), false),
                ("pointerup".into(), false)
            ])
        );
    }
    #[test]
    fn nested_ordered_selectors_preserve_both_gates() {
        let stream = selector("[mousedown, mouseup] > [keydown, keyup] > pointermove").unwrap();
        assert_eq!(
            stream,
            parse(
                r#"[{"between":[{"source":"scope","type":"mousedown"},{"source":"scope","type":"mouseup"}],"stream":{"source":"scope","type":"pointermove","between":[{"source":"scope","type":"keydown"},{"source":"scope","type":"keyup"}]}}]"#
            )
        );
        let mut state = State::default();
        for (kind, expected) in [
            ("keydown", false),
            ("pointermove", false),
            ("mousedown", false),
            ("pointermove", true),
            ("keyup", false),
            ("pointermove", false),
        ] {
            assert_eq!(
                dispatch(&stream, &mut state, &format!(r#"{{"type":"{kind}"}}"#)),
                expected,
                "{kind}"
            );
        }
    }
    #[test]
    fn mark_role_and_wildcard_filters_require_matching_items() {
        let role = parse(r#"{"type":"click","markrole":"legend-symbol"}"#);
        let wildcard = parse(r#"{"type":"click","marktype":"*"}"#);
        let mut state = State::default();
        assert!(!dispatch(
            &role,
            &mut state,
            r#"{"type":"click","item":{"mark":{"role":"legend-label"}}}"#
        ));
        assert!(dispatch(
            &role,
            &mut state,
            r#"{"type":"click","item":{"mark":{"role":"legend-symbol"}}}"#
        ));
        assert!(dispatch(
            &wildcard,
            &mut state,
            r#"{"type":"click","item":{"mark":{"marktype":"rect"}}}"#
        ));
        assert!(!dispatch(&wildcard, &mut state, r#"{"type":"click"}"#));
    }
    #[test]
    fn throttle_precedes_debounce_and_excludes_exact_boundary() {
        // Vega 6.5 EventStream with a recorded clock: only 1000 and 1011
        // survive throttle(10); debounce(20) emits event 4 at 1031.
        let stream = parse(r#"{"type":"click","throttle":10,"debounce":20,"consume":true}"#);
        let mut state = State::default();
        for (time, n, due) in [
            (1000, 1, 1020.),
            (1005, 2, 1020.),
            (1010, 3, 1020.),
            (1011, 4, 1031.),
        ] {
            assert!(!dispatch(
                &stream,
                &mut state,
                &format!(r#"{{"type":"click","timeStamp":{time},"n":{n}}}"#)
            ));
            assert_eq!(state.debounce["test"].1, due);
        }
        assert!(dispatch(
            &stream,
            &mut state,
            r#"{"type":"__vega_debounce","stream":"test","timeStamp":1031}"#
        ));
        assert_eq!(state.fired.as_ref().unwrap().field("n"), R::Number(4.));
        assert!(state.streams.get("consume").is_some_and(truthy));
    }
    #[test]
    fn merged_stream_debounce_retains_original_event() {
        let stream = parse(r#"{"merge":[{"type":"click"},{"type":"pointermove"}],"debounce":20}"#);
        let mut state = State::default();
        assert!(!dispatch(
            &stream,
            &mut state,
            r#"{"type":"click","timeStamp":1000,"buttons":1}"#
        ));
        assert!(!dispatch(
            &stream,
            &mut state,
            r#"{"type":"pointermove","timeStamp":1005,"buttons":2}"#
        ));
        assert!(dispatch(
            &stream,
            &mut state,
            r#"{"type":"__vega_debounce","stream":"test","timeStamp":1025}"#
        ));
        assert_eq!(
            state.fired.as_ref().unwrap().field("buttons"),
            R::Number(2.)
        );
    }
    #[test]
    fn nested_debounce_filters_the_original_event() {
        let stream =
            parse(r#"{"stream":{"type":"click","debounce":20},"filter":"event.buttons === 1"}"#);
        let mut state = State::default();
        assert!(!dispatch(
            &stream,
            &mut state,
            r#"{"type":"click","timeStamp":1000,"buttons":1}"#
        ));
        let id = state
            .debounce
            .keys()
            .next()
            .expect("nested deadline")
            .clone();
        assert!(dispatch(
            &stream,
            &mut state,
            &format!(r#"{{"type":"__vega_debounce","stream":"{id}","timeStamp":1020}}"#)
        ));
        assert_eq!(
            state.fired.as_ref().unwrap().field("buttons"),
            R::Number(1.)
        );
    }
    #[test]
    fn timer_interval_is_not_reapplied_as_throttle_or_debounce() {
        let stream = parse(
            r#"{"type":"timer","throttle":10,"debounce":20,"consume":true,"filter":"event.interval === 10"}"#,
        );
        let mut state = State::default();
        for time in [1000, 1005] {
            assert!(dispatch(
                &stream,
                &mut state,
                &format!(r#"{{"type":"timer","interval":10,"timeStamp":{time}}}"#)
            ));
        }
        assert!(state.debounce.is_empty());
        assert!(!state.streams.contains_key("consume"));
        assert!(!dispatch(
            &stream,
            &mut state,
            r#"{"type":"timer","interval":20,"timeStamp":1010}"#
        ));
    }
    #[test]
    fn timer_selector_uses_interval_instead_of_mark_name() {
        assert_eq!(
            selector("timer:500").unwrap(),
            parse(r#"[{"source":"timer","type":"timer","throttle":500}]"#)
        );
    }
    #[test]
    fn timer_selector_preserves_its_filter() {
        let stream = selector("timer:500[event.interval === 500]").unwrap();
        assert_eq!(
            stream,
            parse(
                r#"[{"source":"timer","type":"timer","throttle":500,"filter":["event.interval === 500"]}]"#
            )
        );
    }
    #[test]
    fn event_selector_grammar_preserves_merge_filters_between_and_rate_limits() {
        let parsed=selector("[@brush:pointerdown, window:pointerup] > window:pointermove[event.buttons === 1]!{16,32}, keydown[event.key === ',']").unwrap();
        assert_eq!(
            parsed,
            parse(
                r#"[{"source":"window","type":"pointermove","filter":["event.buttons === 1"],"consume":true,"throttle":16,"debounce":32,"between":[{"source":"scope","markname":"brush","type":"pointerdown"},{"source":"window","type":"pointerup"}]},{"source":"scope","type":"keydown","filter":["event.key === ','"]}]"#
            )
        );
        for bad in [
            "",
            "[pointerdown] > pointermove",
            "pointermove[",
            "foo:",
            "pointermove{-1}",
        ] {
            assert!(selector(bad).is_err(), "{bad}");
        }
    }
    #[test]
    fn between_streams_retain_state_and_filter_before_dispatch() {
        let stream = selector(
            "[@brush:pointerdown, window:pointerup] > window:pointermove[event.buttons === 1]!",
        )
        .unwrap();
        let mut c = RenderContext::default();
        let mut state = State::default();
        let mut budget = Budget::new(100000, 1000);
        for (event, want) in [
            (
                r#"{"type":"pointermove","source":"window","buttons":1}"#,
                false,
            ),
            (
                r#"{"type":"pointerdown","item":{"mark":{"name":"brush"}}}"#,
                false,
            ),
            (
                r#"{"type":"pointermove","source":"window","buttons":0}"#,
                false,
            ),
            (
                r#"{"type":"pointermove","source":"window","buttons":1}"#,
                true,
            ),
            (r#"{"type":"pointerup","source":"window"}"#, false),
            (
                r#"{"type":"pointermove","source":"window","buttons":1}"#,
                false,
            ),
        ] {
            state.event = R::from_value(&parse(event), &mut budget, 0).unwrap();
            c.event = state.event.clone();
            assert_eq!(
                matches(&stream, "brush", &c, &mut state, &mut budget).unwrap(),
                want
            );
        }
    }
}

#[cfg(test)]
mod container_tests {
    use super::*;
    #[test]
    fn container_resize_is_separate_from_window_and_view_streams() {
        let stream = selector("container:resize").unwrap();
        let first = match &stream {
            Value::Array(values) => &values[0],
            _ => &stream,
        };
        assert_eq!(first.get("source"), Some(&string("container")));
        let context = RenderContext::default();
        let mut budget = Budget::new(100000, 1000);
        for source in ["container", "window", "view"] {
            let mut state = State {
                event: R::object([
                    ("type".into(), R::string("resize")),
                    ("source".into(), R::string(source)),
                    ("inView".into(), R::Bool(true)),
                ]),
                ..Default::default()
            };
            for target in ["container", "window", "view"] {
                let stream = selector(&format!("{target}:resize")).unwrap();
                let matches = matches(&stream, target, &context, &mut state, &mut budget).unwrap();
                if source == "container" || target == "container" {
                    assert_eq!(matches, source == target, "{source} -> {target}");
                }
            }
        }
    }
}
