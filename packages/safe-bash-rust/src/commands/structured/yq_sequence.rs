//! Mike yq operators carry document provenance through each candidate sequence.
use super::{JVal, JqFault, JqScope, is_matching_outer_delim, jq_parser, split_jq_top, visit_jq};
use std::{collections::BTreeMap, ops::ControlFlow, rc::Rc};

#[derive(Clone)]
struct Candidate {
    value: Rc<JVal>,
    document: Option<usize>,
    root: bool,
    origin: usize,
    scalar_text: Option<Rc<str>>,
}

type Flow = Result<ControlFlow<()>, JqFault>;
type Emit<'a> = dyn FnMut(Candidate) -> Flow + 'a;

pub(super) fn number(text: &str) -> Option<JVal> {
    if !text.contains(['.', 'e', 'E']) {
        return if text == "-0" {
            Some(JVal::Number(0.0, None))
        } else {
            super::jq_number::literal(text)
        };
    }
    let value = text.parse::<f64>().ok().filter(|value| value.is_finite())?;
    let unsigned = text.strip_prefix('-').unwrap_or(text);
    let (coefficient, exponent) = unsigned
        .split_once(['e', 'E'])
        .map_or((unsigned, None), |(c, e)| (c, Some(e)));
    let (whole, fraction) = coefficient
        .split_once('.')
        .map_or((coefficient, None), |(w, f)| (w, Some(f)));
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let json = digits(whole)
        && (whole == "0" || !whole.starts_with('0'))
        && fraction.is_none_or(digits)
        && exponent.is_none_or(|e| digits(e.strip_prefix(['+', '-']).unwrap_or(e)));
    let spelling = if json {
        text.to_owned()
    } else if value.fract() == 0.0 {
        format!("{value:.1}")
    } else {
        value.to_string()
    };
    Some(JVal::Number(value, Some(spelling.into_boxed_str())))
}

pub(super) fn parse_json(input: &str) -> Result<Vec<JVal>, String> {
    let mut parser = super::jq_json::Parser::new(false, 1, 0);
    parser.yq = true;
    let mut values = Vec::new();
    for byte in input.bytes() {
        parser.feed(byte).map_err(str::to_owned)?;
        values.extend(parser.events.drain(..));
    }
    parser.finish(false, true).map_err(str::to_owned)?;
    values.extend(parser.events);
    Ok(values)
}

pub(super) fn visit(
    expression: &str,
    input: &JVal,
    vars: &JqScope<'_>,
    emit: &mut dyn FnMut(JVal) -> Flow,
) -> Flow {
    let yq = vars.yq.expect("yq sequence context");
    let (documents, first_document) = if yq.eval_all {
        let JVal::Array(documents) = input else {
            return Err("expected slurped yq documents".into());
        };
        (documents.as_slice(), 0)
    } else {
        (std::slice::from_ref(input), yq.next.get().saturating_sub(1))
    };
    let mut remaining = vars.max_value_bytes;
    let mut candidates = Vec::new();
    for (index, value) in documents.iter().enumerate() {
        charge(value, &mut remaining)?;
        let document = first_document + index;
        candidates.push(Candidate {
            value: Rc::new(value.clone()),
            document: Some(document),
            root: true,
            origin: document,
            scalar_text: yq
                .docs
                .get(document)
                .and_then(|meta| meta.scalar_text.as_deref())
                .map(Rc::from),
        });
    }
    let next_document = yq.next.get();
    let result = evaluate(
        expression,
        &candidates,
        vars,
        &BTreeMap::new(),
        &mut |candidate| {
            yq.output_origins.borrow_mut().push(candidate.origin);
            emit(Rc::unwrap_or_clone(candidate.value))
        },
    );
    yq.next.set(next_document);
    result
}

fn charge(value: &JVal, remaining: &mut usize) -> Result<(), JqFault> {
    let bytes = size_of::<Candidate>()
        + match value {
            JVal::Str(value) => value.len(),
            JVal::Number(_, Some(value)) => value.len(),
            _ => 0,
        };
    *remaining = remaining
        .checked_sub(bytes)
        .ok_or(JqFault::Limit("maxMemoryBytes"))?;
    match value {
        JVal::Array(items) => {
            for item in items {
                charge(item, remaining)?;
            }
        }
        JVal::Object(items) => {
            for (key, value) in items {
                *remaining = remaining
                    .checked_sub(key.len())
                    .ok_or(JqFault::Limit("maxMemoryBytes"))?;
                charge(value, remaining)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn collect(
    expression: &str,
    inputs: &[Candidate],
    vars: &JqScope<'_>,
    bindings: &BTreeMap<String, Candidate>,
) -> Result<Vec<Candidate>, JqFault> {
    let mut output = Vec::new();
    let mut remaining = vars.max_value_bytes;
    let _ = evaluate(expression, inputs, vars, bindings, &mut |candidate| {
        charge(&candidate.value, &mut remaining)?;
        remaining = remaining
            .checked_sub(candidate.scalar_text.as_ref().map_or(0, |text| text.len()))
            .ok_or(JqFault::Limit("maxMemoryBytes"))?;
        output.push(candidate);
        Ok(ControlFlow::Continue(()))
    })?;
    Ok(output)
}

fn evaluate(
    expression: &str,
    inputs: &[Candidate],
    vars: &JqScope<'_>,
    bindings: &BTreeMap<String, Candidate>,
    emit: &mut Emit<'_>,
) -> Flow {
    vars.check_stack()?;
    vars.remaining_loop_iterations.set(
        vars.remaining_loop_iterations
            .get()
            .checked_sub(1)
            .ok_or(JqFault::Limit("maxSteps"))?,
    );
    let expression = expression.trim();
    // Mike yq's comma has lower precedence than its pipeline operator.
    if let Some(branches) = split_jq_top(expression, ',') {
        for branch in branches {
            if evaluate(&branch, inputs, vars, bindings, emit)?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(()));
    }
    if let Some(stages) = split_jq_top(expression, '|')
        // Path metadata still needs the expression before the pipe.
        && !(stages.len() == 2 && matches!(stages[1].as_str(), "anchor" | "alias" | "style"))
    {
        let mut current = inputs.to_vec();
        for (index, stage) in stages[..stages.len() - 1].iter().enumerate() {
            if let Some((source, target)) = super::split_jq_binary_right(stage, " as ")
                && let Some(name) = target.trim().strip_prefix('$')
                && !name.is_empty()
                && name.chars().all(|c| c == '_' || c.is_ascii_alphanumeric())
            {
                let body = stages[index + 1..].join(" | ");
                let together = current.iter().all(|candidate| candidate.root);
                let groups = if together {
                    vec![current.as_slice()]
                } else {
                    current.chunks(1).collect()
                };
                for group in groups {
                    for candidate in collect(&source, group, vars, bindings)? {
                        let mut scoped = bindings.clone();
                        let mut bound_vars = vars.clone();
                        bound_vars
                            .bindings
                            .insert(name.into(), (*candidate.value).clone());
                        scoped.insert(name.into(), candidate);
                        if evaluate(&body, group, &bound_vars, &scoped, emit)?.is_break() {
                            return Ok(ControlFlow::Break(()));
                        }
                    }
                }
                return Ok(ControlFlow::Continue(()));
            }
            current = collect(stage, &current, vars, bindings)?;
        }
        return evaluate(stages.last().unwrap(), &current, vars, bindings, emit);
    }
    if is_matching_outer_delim(expression, '(', ')') {
        return evaluate(
            &expression[1..expression.len() - 1],
            inputs,
            vars,
            bindings,
            emit,
        );
    }
    if is_matching_outer_delim(expression, '[', ']') {
        if inputs.is_empty() {
            return emit(Candidate {
                value: Rc::new(JVal::Array(Vec::new())),
                document: None,
                root: false,
                origin: 0,
                scalar_text: None,
            });
        }
        let body = expression[1..expression.len() - 1].trim();
        let together = inputs.iter().all(|candidate| candidate.root);
        let width = if together { inputs.len().max(1) } else { 1 };
        for group in inputs.chunks(width) {
            let mut items = Vec::new();
            let mut remaining = vars.max_value_bytes;
            if !body.is_empty() {
                for input in group {
                    let _ = evaluate(
                        body,
                        std::slice::from_ref(input),
                        vars,
                        bindings,
                        &mut |candidate| {
                            charge(&candidate.value, &mut remaining)?;
                            remaining = remaining
                                .checked_sub(
                                    candidate.scalar_text.as_ref().map_or(0, |text| text.len()),
                                )
                                .ok_or(JqFault::Limit("maxMemoryBytes"))?;
                            items.push(Rc::unwrap_or_clone(candidate.value));
                            Ok(ControlFlow::Continue(()))
                        },
                    )?;
                }
            }
            let candidate = Candidate {
                value: Rc::new(JVal::Array(items)),
                scalar_text: None,
                root: false,
                origin: if together { 0 } else { group[0].origin },
                ..group[0].clone()
            };
            if emit(candidate)?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(()));
    }
    if let Some(jq_parser::Binary::Pair(left, op, right)) = jq_parser::binary(expression)
        && matches!(
            op,
            "+" | "-"
                | "*"
                | "/"
                | "%"
                | "=="
                | "!="
                | "<"
                | "<="
                | ">"
                | ">="
                | "and"
                | "or"
                | "//"
        )
    {
        let width = if inputs.iter().all(|candidate| candidate.root) {
            inputs.len().max(1)
        } else {
            1
        };
        for group in inputs
            .chunks(width)
            .chain(inputs.is_empty().then_some(inputs))
        {
            let left = collect(left, group, vars, bindings)?;
            if group.is_empty() && left.is_empty() {
                continue;
            }
            if op == "//" {
                let matches: Vec<_> = left
                    .into_iter()
                    .filter(|candidate| candidate.value.is_truthy())
                    .collect();
                if matches.is_empty() {
                    if evaluate(right, group, vars, bindings, emit)?.is_break() {
                        return Ok(ControlFlow::Break(()));
                    }
                } else {
                    for candidate in matches {
                        if emit(candidate)?.is_break() {
                            return Ok(ControlFlow::Break(()));
                        }
                    }
                }
                continue;
            }
            if matches!(op, "and" | "or") {
                let mut emit_bool = |value| {
                    vars.remaining_loop_iterations.set(
                        vars.remaining_loop_iterations
                            .get()
                            .checked_sub(1)
                            .ok_or(JqFault::Limit("maxSteps"))?,
                    );
                    emit(Candidate {
                        value: Rc::new(JVal::Bool(value)),
                        document: None,
                        origin: 0,
                        scalar_text: None,
                        root: false,
                    })
                };
                for first in left.iter().map(Some).chain(left.is_empty().then_some(None)) {
                    let truthy = first.is_some_and(|candidate| candidate.value.is_truthy());
                    if if op == "and" { !truthy } else { truthy } {
                        if emit_bool(truthy)?.is_break() {
                            return Ok(ControlFlow::Break(()));
                        }
                        continue;
                    }
                    let right = collect(right, group, vars, bindings)?;
                    if right.is_empty() && emit_bool(false)?.is_break() {
                        return Ok(ControlFlow::Break(()));
                    }
                    for second in right {
                        if emit_bool(second.value.is_truthy())?.is_break() {
                            return Ok(ControlFlow::Break(()));
                        }
                    }
                }
                continue;
            }
            let right = collect(right, group, vars, bindings)?;
            if !group.is_empty() && op == "+" && (left.is_empty() || right.is_empty()) {
                for candidate in left.into_iter().chain(right) {
                    if emit(candidate)?.is_break() {
                        return Ok(ControlFlow::Break(()));
                    }
                }
                continue;
            }
            if matches!(op, "==" | "!=" | "<" | "<=" | ">" | ">=")
                && (left.is_empty() || right.is_empty())
            {
                let both_empty = left.is_empty() && right.is_empty();
                let candidates = if !left.is_empty() {
                    &left[..]
                } else if !right.is_empty() {
                    &right[..]
                } else {
                    &group[..1]
                };
                for candidate in candidates {
                    let equal = both_empty || matches!(&*candidate.value, JVal::Null);
                    let value = match op {
                        "==" => equal,
                        "!=" => !equal,
                        _ => both_empty && matches!(op, "<=" | ">="),
                    };
                    if emit(Candidate {
                        value: Rc::new(JVal::Bool(value)),
                        root: false,
                        document: if both_empty { None } else { candidate.document },
                        origin: if both_empty { 0 } else { candidate.origin },
                        scalar_text: None,
                    })?
                    .is_break()
                    {
                        return Ok(ControlFlow::Break(()));
                    }
                }
                continue;
            }
            for first in &left {
                for second in &right {
                    vars.remaining_loop_iterations.set(
                        vars.remaining_loop_iterations
                            .get()
                            .checked_sub(1)
                            .ok_or(JqFault::Limit("maxSteps"))?,
                    );
                    let (l, r) = (&*first.value, &*second.value);
                    let value = match op {
                        "==" | "!=" => {
                            let equal = match (l, r) {
                                (JVal::Str(a), JVal::Str(b)) => super::yq_glob_match(a, b),
                                _ => super::jval_eq(l, r),
                            };
                            JVal::Bool(equal == (op == "=="))
                        }
                        "<" | "<=" | ">" | ">=" => {
                            let order = super::compare_jval(l, r);
                            JVal::Bool(match op {
                                "<" => order.is_lt(),
                                "<=" => order.is_le(),
                                ">" => order.is_gt(),
                                _ => order.is_ge(),
                            })
                        }
                        _ => super::apply_jq_arith(l, r, op, vars.max_value_bytes)?,
                    };
                    if emit(Candidate {
                        value: Rc::new(value),
                        scalar_text: None,
                        root: false,
                        origin: first.origin,
                        ..first.clone()
                    })?
                    .is_break()
                    {
                        return Ok(ControlFlow::Break(()));
                    }
                }
            }
        }
        return Ok(ControlFlow::Continue(()));
    }
    if let Ok(mut value) = super::parse_single_json_strict(expression)
        && !matches!(value, JVal::Array(_) | JVal::Object(_))
    {
        if matches!(value, JVal::Number(_, _)) {
            value = number(expression).ok_or("invalid numeric literal")?;
        }
        for _ in 0..inputs.len().max(1) {
            if emit(Candidate {
                value: Rc::new(value.clone()),
                document: None,
                root: false,
                origin: 0,
                scalar_text: None,
            })?
            .is_break()
            {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(()));
    }
    let (name, argument) = expression
        .find('(')
        .filter(|&pos| is_matching_outer_delim(&expression[pos..], '(', ')'))
        .map_or((expression, None), |pos| {
            (
                expression[..pos].trim(),
                Some(expression[pos + 1..expression.len() - 1].trim()),
            )
        });
    if name == "error" {
        let Some(argument) = argument.filter(|argument| !argument.is_empty()) else {
            return Err("'error' expects 1 arg but received none".into());
        };
        let candidates = collect(argument, inputs, vars, bindings)?;
        let Some(candidate) = candidates.first() else {
            return Err("aborted".into());
        };
        let message = candidate
            .scalar_text
            .as_deref()
            .map(str::to_owned)
            .unwrap_or_else(|| match &*candidate.value {
                JVal::Array(_) | JVal::Object(_) => String::new(),
                value => value.to_raw_string(true, false),
            });
        return Err(JqFault::Error(1, JVal::Str(message)));
    }
    if let Some(variable) = expression.strip_prefix('$') {
        let end = variable
            .find(|c: char| c != '_' && !c.is_ascii_alphanumeric())
            .unwrap_or(variable.len());
        if let Some(candidate) = bindings.get(&variable[..end]) {
            let suffix = &variable[end..];
            if suffix.is_empty() {
                return emit(candidate.clone());
            }
            if suffix.starts_with(['.', '[']) {
                let path = if suffix.starts_with('[') {
                    format!(".{suffix}")
                } else {
                    suffix.into()
                };
                return evaluate(&path, std::slice::from_ref(candidate), vars, bindings, emit);
            }
        }
    }
    for input in inputs {
        let yq = vars.yq.unwrap();
        yq.next
            .set(input.document.map_or(yq.docs.len() + 1, |index| index + 1));
        let preserves_input = expression == "."
            || expression.starts_with("select(")
            || super::yq_references::keeps_root(expression);
        let default_origin = super::parse_single_json_strict(expression).is_ok()
            || matches!(
                expression,
                "documentIndex"
                    | "document_index"
                    | "di"
                    | "fileIndex"
                    | "file_index"
                    | "fi"
                    | "filename"
            );
        if visit_jq(expression, &input.value, vars, &mut |value| {
            emit(Candidate {
                value: Rc::new(value),
                document: input.document,
                root: input.root && preserves_input,
                origin: if default_origin { 0 } else { input.origin },
                scalar_text: if expression == "{}" {
                    Some(Rc::from("{}"))
                } else if preserves_input {
                    input.scalar_text.clone()
                } else {
                    None
                },
            })
        })?
        .is_break()
        {
            return Ok(ControlFlow::Break(()));
        }
    }
    Ok(ControlFlow::Continue(()))
}
