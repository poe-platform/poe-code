//! Mike yq eval-all runs operators over candidates from every input document.
use super::{JVal, JqFault, JqScope, is_matching_outer_delim, jq_parser, split_jq_top, visit_jq};
use std::{ops::ControlFlow, rc::Rc};

#[derive(Clone)]
struct Candidate {
    value: Rc<JVal>,
    document: usize,
    root: bool,
    origin: usize,
}

type Flow = Result<ControlFlow<()>, JqFault>;
type Emit<'a> = dyn FnMut(Candidate) -> Flow + 'a;

pub(super) fn visit(
    expression: &str,
    input: &JVal,
    vars: &JqScope<'_>,
    emit: &mut dyn FnMut(JVal) -> Flow,
) -> Flow {
    let JVal::Array(documents) = input else {
        return Err("expected slurped yq documents".into());
    };
    let yq = vars.yq.expect("yq sequence context");
    let mut remaining = vars.max_value_bytes;
    let mut candidates = Vec::new();
    for (document, value) in documents.iter().enumerate() {
        charge(value, &mut remaining)?;
        candidates.push(Candidate {
            value: Rc::new(value.clone()),
            document,
            root: true,
            origin: document,
        });
    }
    evaluate(expression, &candidates, vars, &mut |candidate| {
        yq.output_origins.borrow_mut().push(candidate.origin);
        emit(Rc::unwrap_or_clone(candidate.value))
    })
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
) -> Result<Vec<Candidate>, JqFault> {
    let mut output = Vec::new();
    let mut remaining = vars.max_value_bytes;
    let _ = evaluate(expression, inputs, vars, &mut |candidate| {
        charge(&candidate.value, &mut remaining)?;
        output.push(candidate);
        Ok(ControlFlow::Continue(()))
    })?;
    Ok(output)
}

fn evaluate(
    expression: &str,
    inputs: &[Candidate],
    vars: &JqScope<'_>,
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
            if evaluate(&branch, inputs, vars, emit)?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(()));
    }
    if let Some(stages) = split_jq_top(expression, '|')
        // Scoped bindings and path metadata still need the scalar evaluator's
        // complete pipeline, including the expression before the pipe.
        && !stages.iter().any(|stage| super::split_jq_binary(stage, " as ").is_some())
        && !(stages.len() == 2 && matches!(stages[1].as_str(), "anchor" | "alias" | "style"))
    {
        let mut current = inputs.to_vec();
        for stage in &stages[..stages.len() - 1] {
            current = collect(stage, &current, vars)?;
        }
        return evaluate(stages.last().unwrap(), &current, vars, emit);
    }
    if is_matching_outer_delim(expression, '(', ')') {
        return evaluate(&expression[1..expression.len() - 1], inputs, vars, emit);
    }
    if is_matching_outer_delim(expression, '[', ']') {
        let body = expression[1..expression.len() - 1].trim();
        let together = inputs.iter().all(|candidate| candidate.root);
        let width = if together { inputs.len().max(1) } else { 1 };
        for group in inputs.chunks(width) {
            let mut items = Vec::new();
            let mut remaining = vars.max_value_bytes;
            if !body.is_empty() {
                for input in group {
                    let _ = evaluate(body, std::slice::from_ref(input), vars, &mut |candidate| {
                        charge(&candidate.value, &mut remaining)?;
                        items.push(Rc::unwrap_or_clone(candidate.value));
                        Ok(ControlFlow::Continue(()))
                    })?;
                }
            }
            let candidate = Candidate {
                value: Rc::new(JVal::Array(items)),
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
        for group in inputs.chunks(width) {
            let left = collect(left, group, vars)?;
            if op == "//" {
                let matches: Vec<_> = left
                    .into_iter()
                    .filter(|candidate| candidate.value.is_truthy())
                    .collect();
                if matches.is_empty() {
                    if evaluate(right, group, vars, emit)?.is_break() {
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
            let right = collect(right, group, vars)?;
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
                        "and" => JVal::Bool(l.is_truthy() && r.is_truthy()),
                        "or" => JVal::Bool(l.is_truthy() || r.is_truthy()),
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
    for input in inputs {
        vars.yq.unwrap().next.set(input.document + 1);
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
            })
        })?
        .is_break()
        {
            return Ok(ControlFlow::Break(()));
        }
    }
    Ok(ControlFlow::Continue(()))
}
