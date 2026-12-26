//! Pull input only until the downstream filter stops requesting results.
use super::jq_index::{index_value, indices, path_slice};
use super::{
    JVal, JqScope, eval_jq_atom, is_matching_outer_delim, parse_single_json_strict, split_jq_binary,
    split_jq_binary_right, split_jq_def_semi, split_jq_top,
};
use std::ops::ControlFlow::{self, Break, Continue};

#[derive(Debug)]
pub(super) enum JqFault {
    Error(i32, JVal),
    Input(i32, JVal),
    Limit(&'static str),
    Halt(i32, String),
}
impl JqFault {
    pub(super) fn input((code, message): (i32, String)) -> Self {
        if code == 1 {
            // XML conversion fails before jq evaluates a value or its catch handler.
            return Self::Halt(code, format!("xq: {message}\n"));
        }
        Self::Input(code, JVal::Str(
            message.strip_prefix("parse error: ").unwrap_or(&message).into(),
        ))
    }
}

impl From<String> for JqFault {
    fn from(s: String) -> Self {
        Self::Error(5, JVal::Str(s))
    }
}
impl From<&str> for JqFault {
    fn from(s: &str) -> Self {
        Self::Error(5, JVal::Str(s.into()))
    }
}

pub(super) type Flow = Result<ControlFlow<()>, JqFault>;
type Emit<'a> = dyn FnMut(JVal) -> Flow + 'a;

pub(super) fn eval_jq(expr: &str, input: &JVal, vars: &JqScope<'_>) -> Result<Vec<JVal>, JqFault> {
    let mut out = Vec::new();
    let _ = visit_jq(expr, input, vars, &mut |value| {
        out.push(value);
        Ok(Continue(()))
    })?;
    Ok(out)
}

pub(super) fn visit_jq(expr: &str, input: &JVal, vars: &JqScope<'_>, emit: &mut Emit<'_>) -> Flow {
    let s = expr.trim();
    if s == "." || s.is_empty() {
        return emit(input.clone());
    }
    if (super::jq_parser::starts_number(s)
        || vars.yq.is_some()
            && s.strip_prefix('-')
                .is_some_and(super::jq_parser::starts_number))
        && let Some(value) = if vars.yq.is_some() {
            super::yq_sequence::number(s)
        } else {
            super::jq_number::literal(s)
        }
    {
        return emit(value);
    }
    // Keep simple arithmetic and predicates out of the large filter frame when
    // their consumer calls a user function recursively.
    if vars.yq.is_none()
        && s.starts_with('.')
        && let Some(super::jq_parser::Binary::Pair(left, op, right)) = super::jq_parser::binary(s, false)
        && left.trim() == "."
        && matches!(
            op,
            "+" | "-" | "*" | "/" | "%" | "==" | "!=" | "<" | "<=" | ">" | ">="
        )
        && super::jq_parser::starts_number(right.trim())
        && let Some(right) = super::jq_number::literal(right.trim())
    {
        vars.check_stack()?;
        let value = binary_value(input, &right, op, vars)?;
        drop(right);
        return emit(value);
    }
    // These consumers can call a user function recursively; keep them outside
    // the general filter frame, just like scalar arithmetic above.
    if s.starts_with("if") && super::is_jq_if_expr(s) {
        vars.check_stack()?;
        let (clauses, fallback) = super::jq_if_clauses(s);
        if clauses.len() > 128 {
            return Err(JqFault::Limit("maxAstDepth"));
        }
        let mut remaining = crate::ShellLimits::default().max_loop_iterations;
        return conditional(
            &clauses,
            fallback.as_deref().unwrap_or("."),
            input,
            vars,
            &mut remaining,
            emit,
        );
    }
    if let Some(rest) = s
        .strip_prefix("label")
        .and_then(|s| s.trim_start().strip_prefix('$'))
        && let Some((name, body)) = rest.split_once('|')
    {
        vars.check_stack()?;
        let target = vars.next_label.get();
        vars.next_label.set(target + 1);
        let mut bound = vars.clone();
        bound.labels.insert(name.trim().into(), target);
        return protected(body, input, &bound, emit, |fault, _| {
            if matches!(&fault, JqFault::Error(_, e) if *e == JVal::Object(vec![("__jq".into(), JVal::Number(target as f64, None))]))
            {
                Ok(Continue(()))
            } else {
                Err(fault)
            }
        });
    }
    // Register a leading definition before splitting its continuation's pipeline.
    if !s.starts_with("def ")
        && s.contains('|')
        && let Some(pipes) = split_jq_top(s, '|')
    {
        vars.check_stack()?;
        if pipes.len() == 2
            && vars.yq.is_some()
            && matches!(pipes[1].as_str(), "anchor" | "alias" | "style")
            && pipes[0].starts_with('.')
        {
            return emit(JVal::Str(vars.yq_path_meta(&pipes[1], &pipes[0])));
        }
        if pipes.len() > 128 {
            return Err(JqFault::Limit("maxAstDepth"));
        }
        return pipeline(&pipes, input, vars, emit);
    }
    visit_filter(s, input, vars, emit)
}

// Finish scalar computation before invoking a consumer that may recurse.
#[inline(never)]
fn binary_value(l: &JVal, r: &JVal, op: &str, vars: &JqScope<'_>) -> Result<JVal, JqFault> {
    Ok(match op {
        "==" | "!=" => {
            let equal = match (l, r) {
                (JVal::Str(a), JVal::Str(b)) if vars.yq.is_some() && b.contains(['*', '?']) => {
                    super::yq_glob_match(a, b)
                }
                _ if vars.yq.is_some() && (matches!(l, JVal::Number(_, Some(text)) if matches!(text.as_ref(), super::NumberText::YqHex { .. } | super::NumberText::YqOctal { .. }))
                    || matches!(r, JVal::Number(_, Some(text)) if matches!(text.as_ref(), super::NumberText::YqHex { .. } | super::NumberText::YqOctal { .. }))) => {
                    !matches!(l, JVal::Null | JVal::Array(_) | JVal::Object(_))
                        && !matches!(r, JVal::Null | JVal::Array(_) | JVal::Object(_))
                        && super::yq_glob_match(&l.to_raw_string(true, false), &r.to_raw_string(true, false))
                }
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
        _ if vars.yq.is_some() => super::yq_sequence::arithmetic(l, r, op, vars.max_value_bytes, ("", ""), (None, None))?,
        _ => super::apply_jq_arith(l, r, op, vars.max_value_bytes)?,
    })
}

fn visit_filter(s: &str, input: &JVal, vars: &JqScope<'_>, emit: &mut Emit<'_>) -> Flow {
    vars.check_stack()?;
    if let Some(def_rest) = s.strip_prefix("def ")
        && let Some((sig_and_body, after_semi)) = split_jq_def_semi(def_rest)
        && let Some((sig, body)) = sig_and_body.split_once(':')
    {
        let sig = sig.trim();
        let (fname, param) = if let Some(open) = sig.find('(')
            && sig.ends_with(')')
        {
            (sig[..open].trim(), sig[open + 1..sig.len() - 1].trim())
        } else {
            (sig, "")
        };
        let mut next_vars = vars.clone();
        let params = param
            .split(';')
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .map(str::to_owned)
            .collect();
        next_vars.define(fname, params, body.trim(), vars.clone(), true);
        return visit_jq(after_semi.trim(), input, &next_vars, emit);
    }

    if s.contains(',')
        && let Some(parts) = split_jq_top(s, ',')
    {
        for part in parts {
            if visit_jq(&part, input, vars, emit)?.is_break() {
                return Ok(Break(()));
            }
        }
        return Ok(Continue(()));
    }
    if s.starts_with('(') && s.ends_with(')') && is_matching_outer_delim(s, '(', ')') {
        return visit_jq(&s[1..s.len() - 1], input, vars, emit);
    }
    if s.starts_with('{') && s.ends_with('}') && is_matching_outer_delim(s, '{', '}') {
        let body = s[1..s.len() - 1].trim();
        if body.is_empty() {
            return emit(JVal::Object(Vec::new()));
        }
        let fields = split_jq_top(body, ',').unwrap_or_else(|| vec![body.to_owned()]);
        let fields: Vec<_> = fields
            .into_iter()
            .map(|f| split_jq_binary(&f, ":").map_or_else(|| (f, None), |(k, v)| (k, Some(v))))
            .collect();
        let mut remaining = crate::ShellLimits::default().max_loop_iterations;
        return object(&fields, Vec::new(), input, vars, 0, &mut remaining, emit);
    }
    if let Some(binary) = super::jq_parser::binary(s, vars.yq.is_some()) {
        use super::jq_parser::Binary;
        let (left, op, right) = match binary {
            Binary::Pair(left, op, right) => (left, op, right),
            Binary::LiteralChain { left, suffix } => {
                // Do not retain an identity callback while the consumer recurses.
                if left.trim() == "." {
                    return emit(super::jq_parser::apply_literal_chain(input.clone(), suffix, vars.max_value_bytes, vars.yq.is_some())?);
                }
                let mut remaining = crate::ShellLimits::default().max_loop_iterations;
                return visit_jq(left, input, vars, &mut |v| {
                    remaining = remaining.checked_sub(1).ok_or(JqFault::Limit("maxSteps"))?;
                    emit(super::jq_parser::apply_literal_chain(
                        v,
                        suffix,
                        vars.max_value_bytes,
                        vars.yq.is_some(),
                    )?)
                });
            }
        };
        if op == "//" {
            let mut found = false;
            let flow = visit_jq(left, input, vars, &mut |v| {
                if v.is_truthy() {
                    found = true;
                    emit(v)
                } else {
                    Ok(Continue(()))
                }
            })?;
            return if found {
                Ok(flow)
            } else {
                visit_jq(right, input, vars, emit)
            };
        }
        if matches!(op, "and" | "or") {
            return visit_jq(left, input, vars, &mut |v| {
                if v.is_truthy() == (op == "or") {
                    emit(JVal::Bool(v.is_truthy()))
                } else {
                    visit_jq(right, input, vars, &mut |r| emit(JVal::Bool(r.is_truthy())))
                }
            });
        }
        if op == "|=" {
            let mut updated = input.clone();
            let mut deletions = Vec::new();
            for path in super::resolve_jq_lhs_paths(left, input, vars)? {
                let old = super::get_jq_jval_path(&updated, &path);
                let mut first = None;
                let _ = visit_jq(right, &old, vars, &mut |v| {
                    first = Some(v);
                    Ok(Break(()))
                })?;
                if let Some(new) = first {
                    super::set_jq_jval_path(&mut updated, &path, new)?;
                } else if vars.yq.is_some() {
                    super::set_jq_jval_path(&mut updated, &path, old)?;
                } else {
                    deletions.push(path);
                }
            }
            super::delete_jq_paths_sorted(&mut updated, deletions);
            return emit(updated);
        }
        if matches!(op, "=" | "+=" | "-=" | "*=" | "/=" | "%=" | "//=") {
            let mut matched = false;
            let flow = visit_jq(right, input, vars, &mut |rhs| {
                matched = true;
                let mut updated = input.clone();
                for path in super::resolve_jq_lhs_paths(left, input, vars)? {
                    let value = if op == "=" {
                        rhs.clone()
                    } else {
                        let old = super::get_jq_jval_path(&updated, &path);
                        if op == "//=" {
                            if old.is_truthy() {
                                continue;
                            }
                            rhs.clone()
                        } else if vars.yq.is_some() {
                            super::yq_sequence::arithmetic(&old, &rhs, &op[..1], vars.max_value_bytes, ("", ""), (None, None))?
                        } else {
                            super::apply_jq_arith(&old, &rhs, &op[..1], vars.max_value_bytes)?
                        }
                    };
                    super::set_jq_jval_path(&mut updated, &path, value)?;
                }
                emit(updated)
            })?;
            return if !matched && vars.yq.is_some() {
                let mut updated = input.clone();
                for path in super::resolve_jq_lhs_paths(left, input, vars)? {
                    let old = super::get_jq_jval_path(&updated, &path);
                    super::set_jq_jval_path(&mut updated, &path, old)?;
                }
                emit(updated)
            } else {
                Ok(flow)
            };
        }
        let mut remaining = crate::ShellLimits::default().max_loop_iterations;
        let mut emit_pair = |l: &JVal, r: &JVal| {
            remaining = remaining.checked_sub(1).ok_or(JqFault::Limit("maxSteps"))?;
            emit(binary_value(l, r, op, vars)?)
        };
        return visit_jq(right, input, vars, &mut |r| {
            visit_jq(left, input, vars, &mut |l| emit_pair(&l, &r))
        });
    }
    // try/catch binds more tightly than binary operators, including fallback.
    if let Some(rest) = s
        .strip_prefix("try")
        .filter(|rest| rest.starts_with(|c: char| !c.is_ascii_alphanumeric() && c != '_'))
    {
        let pair = split_jq_binary(rest, " catch ");
        let body = pair.as_ref().map_or(rest, |(body, _)| body);
        return protected(body, input, vars, emit, |fault, emit| {
            let e = match fault {
                JqFault::Error(_, e) | JqFault::Input(_, e) => e,
                _ => unreachable!("protected catches evaluation errors"),
            };
            if let Some((_, handler)) = &pair {
                visit_jq(handler, &e, vars, emit)
            } else {
                Ok(Continue(()))
            }
        });
    }
    if let Some(inner) = s.strip_prefix('-') {
        return visit_jq(inner, input, vars, &mut |v| match v {
            JVal::Number(n, text) => {
                let mut value = -n;
                let text = if let Some(super::NumberText::Literal(text)) = text.as_deref() {
                    let zero = text.split(['e', 'E']).next().unwrap().bytes()
                        .all(|byte| matches!(byte, b'-' | b'0' | b'.'));
                    if zero {
                        value = 0.0;
                    }
                    let unsigned = text.strip_prefix('-').or(zero.then_some(text.as_ref()));
                    let length = unsigned.map_or(text.len() + 1, str::len);
                    if length > vars.max_value_bytes {
                        return Err(JqFault::Limit("maxValueBytes"));
                    }
                    let text = unsigned.map_or_else(|| format!("-{text}"), str::to_owned);
                    Some(std::sync::Arc::new(super::NumberText::Literal(text.into_boxed_str())))
                } else {
                    None
                };
                emit(JVal::Number(value, text))
            }
            _ => Err(format!("{} cannot be negated", describe(&v)).into()),
        });
    }
    let operand = s.strip_suffix('?').unwrap_or(s).trim_end();
    use super::jq_parser::Subscript;
    if operand != s {
        return protected(operand, input, vars, emit, |_, _| Ok(Continue(())));
    }
    if let Some((base, op)) = super::jq_parser::subscript(s)? {
        let bases = |each: &mut dyn FnMut(&JVal) -> Flow| {
            if base == "." {
                each(input)
            } else {
                visit_jq(base, input, vars, &mut |v| each(&v))
            }
        };
        return match op {
            Subscript::Field(key) => {
                let key = JVal::Str(key.into());
                bases(&mut |v| {
                    if vars.yq.is_some()
                        && matches!(v, JVal::Bool(_) | JVal::Number(_, _) | JVal::Str(_))
                    {
                        return Ok(Continue(()));
                    }
                    let key = if vars.yq.is_some() {
                        super::yq_sequence::index_key(v, &key)?
                    } else {
                        std::borrow::Cow::Borrowed(&key)
                    };
                    emit(index_value(v, &key)?.clone())
                })
            }
            Subscript::Iterate => bases(&mut |v| {
                if vars.yq.is_some() && !matches!(v, JVal::Array(_) | JVal::Object(_)) {
                    return Ok(Continue(()));
                }
                iterate(v, emit)
            }),
            Subscript::Index(filter) => visit_jq(filter, input, vars, &mut |key| {
                bases(&mut |v| {
                    if vars.yq.is_some()
                        && matches!(v, JVal::Bool(_) | JVal::Number(_, _) | JVal::Str(_))
                    {
                        return Ok(Continue(()));
                    }
                    if (matches!(key, JVal::Object(_))
                        && matches!(v, JVal::Null | JVal::Str(_) | JVal::Array(_)))
                        || (matches!(key, JVal::Array(_)) && matches!(v, JVal::Array(_)))
                    {
                        emit(indices(v, &key)?)
                    } else {
                        let key = if vars.yq.is_some() {
                            super::yq_sequence::index_key(v, &key)?
                        } else {
                            std::borrow::Cow::Borrowed(&key)
                        };
                        emit(index_value(v, &key)?.clone())
                    }
                })
            }),
            Subscript::Slice(start, end) => {
                let start = if start.is_empty() { "null" } else { start };
                let end = if end.is_empty() { "null" } else { end };
                visit_jq(start, input, vars, &mut |lo| {
                    visit_jq(end, input, vars, &mut |hi| {
                        bases(&mut |v| emit(super::jq_index::slice_value(v, &lo, &hi)?))
                    })
                })
            }
        };
    }
    if (s.starts_with("reduce") || s.starts_with("foreach"))
        && let Some((source, pattern, body)) = super::jq_parser::fold(s)
        && let Some(stages) = split_jq_top(body, ';')
        && stages.len() >= 2
    {
        let reduce = s.starts_with("reduce");
        let mut source_input = input;
        let mut remaining = crate::ShellLimits::default().max_loop_iterations;
        return visit_jq(&stages[0], input, vars, &mut |initial| {
            let mut acc = initial;
            // Updates and extraction borrow this scope; only the item binding changes.
            let mut bound = vars.clone();
            let flow = visit_jq(source, source_input, vars, &mut |item| {
                remaining = remaining.checked_sub(1).ok_or(JqFault::Limit("maxSteps"))?;
                let mut update = |bound: &mut JqScope<'_>| {
                    let previous = std::mem::replace(&mut acc, JVal::Null);
                    visit_jq(&stages[1], &previous, bound, &mut |value| {
                        acc = value;
                        if reduce {
                            Ok(Continue(()))
                        } else if let Some(extract) = stages.get(2) {
                            visit_jq(extract, &acc, bound, emit)
                        } else {
                            emit(acc.clone())
                        }
                    })
                };
                if let Some(variable) = pattern.strip_prefix('$') {
                    bound.bindings.insert(variable.trim().to_owned(), item);
                    update(&mut bound)
                } else {
                    super::jq_binding::bind(pattern, &item, vars, &mut bound, &mut update)
                }
            })?;
            if !reduce || flow.is_break() {
                return Ok(flow);
            }
            source_input = &JVal::Null;
            emit(acc)
        });
    }
    if !vars.functions.is_empty()
        || s.ends_with(')')
        || matches!(
            s,
            "error" | "halt" | "halt_error" | ".." | "recurse" | "tostream"
        )
    {
        let (name, args) = s
            .find('(')
            .filter(|&pos| s.ends_with(')') && is_matching_outer_delim(&s[pos..], '(', ')'))
            .map_or((s, None), |pos| {
                (s[..pos].trim(), Some(&s[pos + 1..s.len() - 1]))
            });
        if let Some(flow) = invoke(name, args, input, vars, &mut |body, bound| {
            visit_jq(body, input, bound, emit)
        }) {
            return flow;
        }
        if let ("pow", Some(args)) = (name, args)
            && let Some((base, exponent)) = split_jq_binary(args, ";")
        {
            // jq evaluates the last argument first, but reports type errors
            // in parameter order after both argument filters have yielded.
            return visit_jq(&exponent, input, vars, &mut |exponent| {
                visit_jq(&base, input, vars, &mut |base| {
                    let JVal::Number(base, _) = base else {
                        return Err(format!("{} number required", describe(&base)).into());
                    };
                    let JVal::Number(exponent, _) = &exponent else {
                        return Err(format!("{} number required", describe(&exponent)).into());
                    };
                    emit(JVal::Number(base.powf(*exponent), None))
                })
            });
        }
        if let ("repeat", Some(filter)) = (name, args) {
            loop {
                vars.budget
                    .check_cancelled()
                    .map_err(|error| JqFault::Halt(5, error))?;
                let remaining = vars
                    .remaining_loop_iterations
                    .get()
                    .checked_sub(1)
                    .ok_or(JqFault::Limit("maxLoopIterations"))?;
                vars.remaining_loop_iterations.set(remaining);
                if visit_jq(filter, input, vars, emit)?.is_break() {
                    return Ok(Break(()));
                }
            }
        }
        if let Some(args) = args
            && matches!(name, "while" | "until")
            && let Some((condition, step)) = split_jq_binary(args, ";")
        {
            let mut pending = vec![input.clone()];
            while let Some(current) = pending.pop() {
                let condition = eval_jq(condition.trim(), &current, vars)?
                    .first()
                    .is_some_and(JVal::is_truthy);
                if name == "while" {
                    if !condition {
                        continue;
                    }
                    if emit(current.clone())?.is_break() {
                        return Ok(Break(()));
                    }
                } else if condition {
                    if emit(current)?.is_break() {
                        return Ok(Break(()));
                    }
                    continue;
                }
                let remaining = vars
                    .remaining_loop_iterations
                    .get()
                    .checked_sub(1)
                    .ok_or(JqFault::Limit("maxLoopIterations"))?;
                vars.remaining_loop_iterations.set(remaining);
                pending.extend(eval_jq(step.trim(), &current, vars)?.into_iter().rev());
            }
            return Ok(Continue(()));
        }
        if let Some(filter) = args
            && matches!(
                name,
                "startswith" | "endswith" | "ltrimstr" | "rtrimstr" | "trimstr"
            )
        {
            return visit_jq(filter, input, vars, &mut |value| {
                let (JVal::Str(text), JVal::Str(pattern)) = (input, &value) else {
                    let predicate = match name {
                        "endswith" | "rtrimstr" => "endswith",
                        _ => "startswith",
                    };
                    return Err(format!("{predicate}() requires string inputs").into());
                };
                emit(match name {
                    "startswith" => JVal::Bool(text.starts_with(pattern)),
                    "endswith" => JVal::Bool(text.ends_with(pattern)),
                    "ltrimstr" => JVal::Str(text.strip_prefix(pattern).unwrap_or(text).to_owned()),
                    "trimstr" => {
                        vars.budget
                            .check_cancelled()
                            .map_err(|error| JqFault::Halt(5, error))?;
                        let remaining = vars
                            .remaining_loop_iterations
                            .get()
                            .checked_sub(1)
                            .ok_or(JqFault::Limit("maxLoopIterations"))?;
                        vars.remaining_loop_iterations.set(remaining);
                        let text = text.strip_prefix(pattern).unwrap_or(text);
                        JVal::Str(text.strip_suffix(pattern).unwrap_or(text).to_owned())
                    }
                    _ => JVal::Str(text.strip_suffix(pattern).unwrap_or(text).to_owned()),
                })
            });
        }
        if let Some(filter) = args
            && matches!(name, "has" | "in")
        {
            return visit_jq(filter, input, vars, &mut |value| {
                let (container, key) = if name == "has" {
                    (input, &value)
                } else {
                    (&value, input)
                };
                let found = match (container, key) {
                    (JVal::Null, _) => false,
                    (JVal::Object(keys), JVal::Str(k)) => keys.iter().any(|(name, _)| name == k),
                    (JVal::Array(items), JVal::Number(n, _)) => {
                        let index = n.trunc();
                        index >= 0.0 && index < items.len() as f64
                    }
                    _ => {
                        return Err(format!(
                            "Cannot check whether {} has a {} key",
                            container.type_name(),
                            key.type_name()
                        )
                        .into());
                    }
                };
                emit(JVal::Bool(found))
            });
        }
        if let Some(filter) = args
            && matches!(name, "contains" | "inside")
        {
            return visit_jq(filter, input, vars, &mut |value| {
                let (container, needle) = if name == "contains" {
                    (input, &value)
                } else {
                    (&value, input)
                };
                if container.type_name() != needle.type_name()
                    || matches!((container, needle), (JVal::Bool(a), JVal::Bool(b)) if a != b)
                {
                    return Err(format!(
                        "{} and {} cannot have their containment checked",
                        describe(container),
                        describe(needle)
                    )
                    .into());
                }
                emit(JVal::Bool(super::jval_contains(container, needle)))
            });
        }
        if let ("bsearch", Some(filter)) = (name, args) {
            return visit_jq(filter, input, vars, &mut |target| {
                if !matches!(input, JVal::Array(_)) {
                    return Err(format!("{} cannot be searched from", describe(input)).into());
                }
                let mut low = 0.0;
                let mut high = super::jq_length(input)?;
                while low != high {
                    let middle = ((low + high - 1.0) / 2.0).floor();
                    let index = JVal::Number(middle, None);
                    let item = index_value(input, &index)?;
                    match super::compare_jval(item, &target) {
                        std::cmp::Ordering::Equal => return emit(index),
                        std::cmp::Ordering::Less => low = middle + 1.0,
                        std::cmp::Ordering::Greater => high = middle,
                    }
                }
                emit(JVal::Number(-low - 1.0, None))
            });
        }
        if let Some(args) = args
            && matches!(name, "scan" | "capture" | "match" | "test")
        {
            let pair = split_jq_binary(args, ";");
            if let Some((source, flags)) = &pair
                && name != "scan"
            {
                return visit_jq(flags, input, vars, &mut |f| {
                    visit_jq(source, input, vars, &mut |pat| {
                        regex_results(name, input, &pat, &f, emit)
                    })
                });
            }
            let source = pair.as_ref().map_or(args, |(p, _)| p.as_str());
            return visit_jq(source, input, vars, &mut |pat| {
                if let Some((_, flags)) = &pair {
                    visit_jq(flags, input, vars, &mut |f| {
                        regex_results(name, input, &pat, &f, emit)
                    })
                } else if name != "scan"
                    && let JVal::Array(parts) = &pat
                    && !(name == "capture" && parts.is_empty())
                {
                    regex_results(
                        name,
                        input,
                        parts.first().unwrap_or(&JVal::Null),
                        parts.get(1).unwrap_or(&JVal::Null),
                        emit,
                    )
                } else if name == "capture" && !matches!(pat, JVal::Str(_)) {
                    Err(format!("{} not a string or array", pat.type_name()).into())
                } else {
                    regex_results(name, input, &pat, &JVal::Null, emit)
                }
            });
        }
        if let Some(filter) = args
            && matches!(name, "indices" | "index" | "rindex" | "_strindices")
        {
            return visit_jq(filter, input, vars, &mut |needle| {
                if name == "_strindices" {
                    if !matches!(input, JVal::Str(_)) {
                        return Err(format!(
                            "{} cannot be searched, as it is not a string",
                            describe(input)
                        )
                        .into());
                    }
                    if !matches!(needle, JVal::Str(_)) {
                        return Err(format!("{} is not a string", describe(&needle)).into());
                    }
                }
                let found = indices(input, &needle)?;
                if matches!(name, "indices" | "_strindices") {
                    emit(found)
                } else {
                    let offset = if name == "index" { 0.0 } else { -1.0 };
                    emit(index_value(&found, &JVal::Number(offset, None))?.clone())
                }
            });
        }
        match (name, args.filter(|arg| !arg.trim().is_empty())) {
            (".." | "recurse", None) => return descendants(input, emit),
            ("tostream", None) => return tostream(input, emit),
            ("error", None) => return Err(JqFault::Error(5, input.clone())),
            ("error", Some(filter)) => {
                return visit_jq(filter, input, vars, &mut |v| Err(JqFault::Error(5, v)));
            }
            ("halt", None) => return Err(JqFault::Halt(0, String::new())),
            ("halt_error", None) => return halt_error(input, JVal::Number(5.0, None)),
            ("halt_error", Some(filter)) => {
                return visit_jq(filter, input, vars, &mut |code| halt_error(input, code));
            }
            _ => {}
        }
        if let ("JOIN", Some(args)) = (name, args)
            && let Some((dictionary, key)) = split_jq_binary(args, ";")
        {
            // JOIN($idx; idx_expr) is [.[] | [., $idx[idx_expr]]].
            // Each dictionary yields one array; all keys stay in their item's row.
            return visit_jq(&dictionary, input, vars, &mut |dictionary| {
                vars.budget
                    .check_cancelled()
                    .map_err(|error| JqFault::Halt(5, error))?;
                let mut rows = Vec::new();
                let _ = iterate(input, &mut |item| {
                    vars.budget
                        .check_cancelled()
                        .map_err(|error| JqFault::Halt(5, error))?;
                    let mut row = vec![item.clone()];
                    let _ = visit_jq(&key, &item, vars, &mut |key| {
                        vars.budget
                            .check_cancelled()
                            .map_err(|error| JqFault::Halt(5, error))?;
                        row.push(index_value(&dictionary, &key)?.clone());
                        Ok(Continue(()))
                    })?;
                    rows.push(JVal::Array(row));
                    Ok(Continue(()))
                })?;
                emit(JVal::Array(rows))
            });
        }
        if let ("strftime" | "strflocaltime", Some(filter)) = (name, args) {
            return visit_jq(filter, input, vars, &mut |format| {
                vars.budget
                    .check_cancelled()
                    .map_err(|error| JqFault::Halt(5, error))?;
                let JVal::Str(format) = format else {
                    return Err(format!("{name}/1 requires a string format").into());
                };
                emit(JVal::Str(super::jq_strftime(input, &format, name)?))
            });
        }
        if let ("join", Some(filter)) = (name, args)
            && let JVal::Array(items) = input
        {
            return visit_jq(filter, input, vars, &mut |separator| {
                let separator = separator.to_raw_string(true, false);
                let mut result = String::new();
                for (index, value) in items.iter().enumerate() {
                    vars.budget
                        .check_cancelled()
                        .map_err(|error| JqFault::Halt(5, error))?;
                    if index != 0 {
                        if result.len().saturating_add(separator.len()) > vars.max_value_bytes {
                            return Err(JqFault::Limit("maxValueBytes"));
                        }
                        result.push_str(&separator);
                    }
                    let part = match value {
                        JVal::Null => continue,
                        JVal::Array(_) | JVal::Object(_) => {
                            return Err(format!(
                                "{} and {} cannot be added",
                                describe(&JVal::Str(result)),
                                describe(value)
                            )
                            .into());
                        }
                        _ => value.to_raw_string(true, false),
                    };
                    if result.len().saturating_add(part.len()) > vars.max_value_bytes {
                        return Err(JqFault::Limit("maxValueBytes"));
                    }
                    result.push_str(&part);
                }
                emit(JVal::Str(result))
            });
        }
        if let ("flatten", Some(filter)) = (name, args) {
            let items = match input {
                JVal::Array(items) => Some(items.clone()),
                JVal::Object(entries) => Some(entries.iter().map(|(_, v)| v.clone()).collect()),
                _ => None,
            };
            if let Some(items) = items {
                return visit_jq(filter, input, vars, &mut |depth| {
                    let JVal::Number(depth, _) = depth else {
                        return Err("flatten depth must be a number".into());
                    };
                    if depth.is_nan() || depth < 0.0 {
                        return Err("flatten depth must not be negative".into());
                    }
                    let depth = if depth.is_infinite() || depth.fract() != 0.0 {
                        usize::MAX
                    } else {
                        depth as usize
                    };
                    let mut out = Vec::new();
                    super::flatten_jval(&items, depth, &mut out);
                    emit(JVal::Array(out))
                });
            }
        }
        if let ("split", Some(filter)) = (name, args)
            && split_jq_top(filter, ';').is_none()
        {
            return visit_jq(filter, input, vars, &mut |sep| {
                let (JVal::Str(text), JVal::Str(separator)) = (input, sep) else {
                    return Err("split input and separator must be strings".into());
                };
                emit(super::split_jq_string(
                    text,
                    &separator,
                    vars.max_value_bytes,
                )?)
            });
        }
        if let ("truncate_stream", Some(filter)) = (name, args) {
            // jq evaluates the event filter on null, retaining the input as the depth.
            return visit_jq(filter, &JVal::Null, vars, &mut |mut event| {
                let index = JVal::Number(0.0, None);
                let path = index_value(&event, &index)?;
                let length = JVal::Number(super::jq_length(path)?, None);
                if !super::compare_jval(&length, input).is_gt() {
                    return Ok(Continue(()));
                }
                let path = super::jq_index::slice_value(path, input, &JVal::Null)?;
                super::set_jq_jval_path(&mut event, &[index], path)?;
                emit(event)
            });
        }
        if let ("fromstream", Some(filter)) = (name, args) {
            let mut result = JVal::Null;
            return visit_jq(filter, input, vars, &mut |event| {
                let JVal::Array(event) = event else {
                    return Ok(Continue(()));
                };
                let Some(JVal::Array(path)) = event.first() else {
                    return if event.len() == 2 {
                        Err("Path must be specified as an array".into())
                    } else {
                        Ok(Continue(()))
                    };
                };
                if event.len() == 2 {
                    super::set_jq_jval_path(&mut result, path, event[1].clone())?;
                }
                // Root leaves and final top-level endings complete a document.
                if (event.len() == 2 && path.is_empty())
                    || (event.len() == 1 && path.len() == 1)
                {
                    emit(std::mem::replace(&mut result, JVal::Null))
                } else {
                    Ok(Continue(()))
                }
            });
        }
        if let ("getpath", Some(filter)) = (name, args) {
            return visit_jq(filter, input, vars, &mut |candidate| {
                let JVal::Array(path) = candidate else {
                    return Err("Path must be specified as an array".into());
                };
                if path.len() > 10000 {
                    return Err("Path too deep".into());
                }
                let mut value = input;
                let mut slice;
                for key in &path {
                    if let JVal::Object(bounds) = key {
                        if matches!(value, JVal::Null) {
                            continue;
                        }
                        if matches!(value, JVal::Str(_) | JVal::Array(_)) {
                            slice = path_slice(value, bounds, false)?;
                            value = &slice;
                            continue;
                        }
                    }
                    value = index_value(value, key)?;
                }
                emit(value.clone())
            });
        }
        if let ("setpath", Some(args)) = (name, args)
            && let Some((path, replacement)) = split_jq_binary(args, ";")
        {
            return visit_jq(&replacement, input, vars, &mut |new| {
                visit_jq(&path, input, vars, &mut |candidate| {
                    let JVal::Array(path) = candidate else {
                        return Err("Path must be specified as an array".into());
                    };
                    let mut base = input;
                    for key in &path {
                        if matches!((base, key), (JVal::Array(_), JVal::Array(_))) {
                            return Err("Cannot update field at array index of array".into());
                        }
                        let old = index_value(base, key)?;
                        if let JVal::Number(n, _) = key {
                            let len = if let JVal::Array(items) = base {
                                items.len()
                            } else {
                                0
                            };
                            if n.trunc() < -(len as f64) {
                                return Err("Out of bounds negative array index".into());
                            }
                        }
                        base = old;
                    }
                    let mut result = input.clone();
                    super::set_jq_jval_path(&mut result, &path, new.clone())?;
                    emit(result)
                })
            });
        }
        if let ("add", Some(filter)) = (name, args) {
            let mut result = JVal::Null;
            let _ = visit_jq(filter, input, vars, &mut |value| {
                vars.budget
                    .check_cancelled()
                    .map_err(|error| JqFault::Halt(5, error))?;
                let iterations = vars
                    .remaining_loop_iterations
                    .get()
                    .checked_sub(1)
                    .ok_or(JqFault::Limit("maxLoopIterations"))?;
                vars.remaining_loop_iterations.set(iterations);
                result = super::apply_jq_arith(&result, &value, "+", vars.max_value_bytes)?;
                Ok(Continue(()))
            })?;
            return emit(result);
        }
        if let ("select", Some(predicate)) = (name, args) {
            return visit_jq(predicate, input, vars, &mut |v| {
                if v.is_truthy() {
                    emit(input.clone())
                } else {
                    Ok(Continue(()))
                }
            });
        }
        if let Some(args) = args
            && matches!(
                name,
                "range" | "limit" | "skip" | "first" | "last" | "isempty" | "nth" | "recurse"
            )
        {
            let parts = split_jq_top(args, ';').unwrap_or_else(|| vec![args.to_owned()]);
            if name == "recurse" && (1..=2).contains(&parts.len()) {
                let mut remaining = crate::ShellLimits::default().max_loop_iterations;
                return recurse(
                    input,
                    &parts[0],
                    parts.get(1).map(String::as_str),
                    vars,
                    &mut remaining,
                    emit,
                );
            }
            if let [filter] = parts.as_slice()
                && matches!(name, "first" | "last" | "isempty")
            {
                let mut selected = None;
                let _ = visit_jq(filter, input, vars, &mut |value| {
                    selected = Some(value);
                    Ok(if name == "last" {
                        Continue(())
                    } else {
                        Break(())
                    })
                })?;
                return match name {
                    "isempty" => emit(JVal::Bool(selected.is_none())),
                    _ => selected.map_or(Ok(Continue(())), emit),
                };
            }
            if name == "nth" && (1..=2).contains(&parts.len()) {
                return visit_jq(&parts[0], input, vars, &mut |index| {
                    if let Some(filter) = parts.get(1) {
                        let JVal::Number(n, _) = index else {
                            return Err("nth doesn't support negative indices".into());
                        };
                        if n < 0.0 {
                            return Err("nth doesn't support negative indices".into());
                        }
                        let mut n = n.ceil();
                        let mut selected = None;
                        let _ = visit_jq(filter, input, vars, &mut |v| {
                            if n == 0.0 {
                                selected = Some(v);
                                Ok(Break(()))
                            } else {
                                n -= 1.0;
                                Ok(Continue(()))
                            }
                        })?;
                        selected.map_or(Ok(Continue(())), &mut *emit)
                    } else {
                        emit(index_value(input, &index)?.clone())
                    }
                });
            }
            if name == "range" && (1..=3).contains(&parts.len()) {
                let (start, end) = if parts.len() == 1 {
                    ("0", &parts[0])
                } else {
                    (parts[0].as_str(), &parts[1])
                };
                let step = parts.get(2).map_or("1", String::as_str);
                let mut remaining = crate::ShellLimits::default().max_loop_iterations;
                return visit_jq(start, input, vars, &mut |a| {
                    visit_jq(end, input, vars, &mut |b| {
                        visit_jq(step, input, vars, &mut |increment| {
                            let (
                                JVal::Number(start, _),
                                JVal::Number(stop, _),
                                JVal::Number(step, _),
                            ) = (&a, &b, increment)
                            else {
                                return Err("range requires numbers".into());
                            };
                            let mut value = *start;
                            while (step > 0.0 && value < *stop) || (step < 0.0 && value > *stop) {
                                remaining =
                                    remaining.checked_sub(1).ok_or(JqFault::Limit("maxSteps"))?;
                                if emit(if value == *start {
                                    a.clone()
                                } else {
                                    JVal::Number(value, None)
                                })?
                                .is_break()
                                {
                                    return Ok(Break(()));
                                }
                                let next = value + step;
                                if !next.is_finite() {
                                    return Err("nonfinite range increment".into());
                                }
                                if next == value {
                                    return Err("range increment makes no progress".into());
                                }
                                value = next;
                            }
                            Ok(Continue(()))
                        })
                    })
                });
            }
            if name == "skip"
                && let [count, filter] = parts.as_slice()
            {
                return visit_jq(count, input, vars, &mut |mut remaining| {
                    let zero = JVal::Number(0.0, None);
                    if binary_value(&remaining, &zero, ">", vars)?.is_truthy() {
                        visit_jq(filter, input, vars, &mut |value| {
                            let iterations = vars
                                .remaining_loop_iterations
                                .get()
                                .checked_sub(1)
                                .ok_or(JqFault::Limit("maxLoopIterations"))?;
                            vars.remaining_loop_iterations.set(iterations);
                            remaining =
                                binary_value(&remaining, &JVal::Number(1.0, None), "-", vars)?;
                            if binary_value(&remaining, &zero, "<", vars)?.is_truthy() {
                                emit(value)
                            } else {
                                Ok(Continue(()))
                            }
                        })
                    } else if super::jval_eq(&remaining, &zero) {
                        visit_jq(filter, input, vars, emit)
                    } else {
                        Err("skip doesn't support negative count".into())
                    }
                });
            }
            if name == "limit"
                && let [count, filter] = parts.as_slice()
            {
                return visit_jq(count, input, vars, &mut |n| {
                    let JVal::Number(n, _) = n else {
                        return Err("limit requires a nonnegative integer".into());
                    };
                    if n < 0.0 {
                        return Err("limit doesn't support negative count".into());
                    }
                    if !(0.0..=9_007_199_254_740_991.0).contains(&n) || n.fract() != 0.0 {
                        return Err("limit requires a nonnegative integer".into());
                    }
                    if n == 0.0 {
                        return Ok(Continue(()));
                    }
                    let mut remaining = n as u64;
                    let mut downstream = Continue(());
                    let _ = visit_jq(filter, input, vars, &mut |value| {
                        downstream = emit(value)?;
                        remaining -= 1;
                        Ok(if remaining == 0 {
                            Break(())
                        } else {
                            downstream
                        })
                    })?;
                    Ok(downstream)
                });
            }
        }
    }
    if let Some(name) = s
        .strip_prefix("break")
        .and_then(|s| s.trim_start().strip_prefix('$'))
        && let Some(id) = vars.labels.get(name.trim())
    {
        return Err(JqFault::Error(
            5,
            JVal::Object(vec![("__jq".into(), JVal::Number(*id as f64, None))]),
        ));
    }
    if s == "inputs" {
        while let Some(value) = vars
            .pop_input()
            .map_err(JqFault::input)?
        {
            if emit(value)?.is_break() {
                return Ok(Break(()));
            }
        }
    } else {
        for value in eval_jq_atom(s, input, vars)? {
            if emit(value)?.is_break() {
                return Ok(Break(()));
            }
        }
    }
    Ok(Continue(()))
}

fn descendants(root: &JVal, emit: &mut Emit<'_>) -> Flow {
    if emit(root.clone())?.is_break() {
        return Ok(Break(()));
    }
    let mut path = vec![(root, 0)];
    while let Some((node, index)) = path.last_mut() {
        let child = match node {
            JVal::Array(items) => items.get(*index),
            JVal::Object(fields) => fields.get(*index).map(|(_, v)| v),
            _ => None,
        };
        if let Some(child) = child {
            if emit(child.clone())?.is_break() {
                return Ok(Break(()));
            }
            *index += 1;
            path.push((child, 0));
        } else {
            path.pop();
        }
    }
    Ok(Continue(()))
}

fn tostream(root: &JVal, emit: &mut Emit<'_>) -> Flow {
    let mut pending = vec![(root, 0)];
    let mut path = Vec::new();
    while let Some((node, index)) = pending.last_mut() {
        let child = match node {
            JVal::Array(items) => items
                .get(*index)
                .map(|value| (JVal::Number(*index as f64, None), value)),
            JVal::Object(fields) => fields
                .get(*index)
                .map(|(key, value)| (JVal::Str(key.clone()), value)),
            _ => None,
        };
        if let Some((key, child)) = child {
            if *index > 0 {
                path.pop();
            }
            path.push(key);
            *index += 1;
            pending.push((child, 0));
        } else {
            // Keep the last child's path until its container-end event is emitted.
            let mut event = vec![JVal::Array(path.clone())];
            if *index == 0 {
                event.push((*node).clone());
            }
            if emit(JVal::Array(event))?.is_break() {
                return Ok(Break(()));
            }
            if *index > 0 {
                path.pop();
            }
            pending.pop();
        }
    }
    Ok(Continue(()))
}

fn recurse(
    value: &JVal,
    update: &str,
    condition: Option<&str>,
    vars: &JqScope<'_>,
    remaining: &mut usize,
    emit: &mut Emit<'_>,
) -> Flow {
    vars.check_stack()?;
    *remaining = remaining.checked_sub(1).ok_or(JqFault::Limit("maxSteps"))?;
    if emit(value.clone())?.is_break() {
        return Ok(Break(()));
    }
    visit_jq(update, value, vars, &mut |child| {
        if let Some(test) = condition {
            visit_jq(test, &child, vars, &mut |result| {
                if result.is_truthy() {
                    recurse(&child, update, condition, vars, remaining, emit)
                } else {
                    Ok(Continue(()))
                }
            })
        } else {
            recurse(&child, update, None, vars, remaining, emit)
        }
    })
}


fn regex_results(
    name: &str,
    input: &JVal,
    pattern: &JVal,
    modifiers: &JVal,
    emit: &mut Emit<'_>,
) -> Flow {
    let flags = match modifiers {
        JVal::Str(s) => s.as_str(),
        JVal::Null => "",
        other if name == "scan" => {
            return Err(format!("string (\"g\") and {} cannot be added", describe(other)).into());
        }
        other => return Err(format!("{} is not a string", describe(other)).into()),
    };
    if !flags.chars().all(|c| "gilmnpsx".contains(c)) {
        return Err(format!("{flags} is not a valid modifier string").into());
    }
    let JVal::Str(text) = input else {
        return Err(format!(
            "{} cannot be matched, as it is not a string",
            describe(input)
        )
        .into());
    };
    let JVal::Str(pat) = pattern else {
        return Err(format!("{} is not a string", describe(pattern)).into());
    };
    if name == "scan" && pat.is_empty() && !flags.contains('n') {
        for _ in 0..=text.len() {
            if emit(JVal::Str(String::new()))?.is_break() {
                return Ok(Break(()));
            }
        }
        return Ok(Continue(()));
    }
    let rx = super::ZeroRegex::jq(pat, flags, name)?;
    if name == "test" {
        return emit(JVal::Bool(rx.is_match(text)));
    }
    let mut flow = Ok(Continue(()));
    let (mut byte, mut offset) = (0, 0);
    rx.scan(text.as_bytes(), true, |s, e, caps| {
        // jq visits interior UTF-8 byte positions for global empty matches.
        let copies = if pat.is_empty() && flags.contains('g') {
            text[..s].chars().next_back().map_or(1, char::len_utf8)
        } else {
            1
        };
        let value = match name {
            "scan" if caps.is_empty() => JVal::Str(text[s..e].to_owned()),
            "scan" => JVal::Array(
                caps.iter()
                    .map(|span| {
                        span.map_or(JVal::Null, |(lo, hi)| JVal::Str(text[lo..hi].to_owned()))
                    })
                    .collect(),
            ),
            "capture" => super::jq_capture_object(text, &rx, caps),
            _ => {
                offset += text[byte..s].chars().count();
                let length = text[s..e].chars().count();
                let value = {
                    let mut names = rx.capture_names.iter().peekable();
                    let captures = caps
                        .iter()
                        .enumerate()
                        .map(|(i, cap)| {
                            let name = names
                                .next_if(|(_, slot)| *slot == i)
                                .map_or(JVal::Null, |(name, _)| JVal::Str(name.clone()));
                            let (pos, len, value) =
                                cap.map_or((-1.0, 0, JVal::Null), |(lo, hi)| {
                                    (
                                        (if lo < s {
                                            offset - text[lo..s].chars().count()
                                        } else {
                                            offset + text[s..lo].chars().count()
                                        }) as f64,
                                        text[lo..hi].chars().count(),
                                        JVal::Str(text[lo..hi].to_owned()),
                                    )
                                });
                            JVal::Object(vec![
                                ("offset".into(), JVal::Number(pos, None)),
                                ("length".into(), JVal::Number(len as f64, None)),
                                ("string".into(), value),
                                ("name".into(), name),
                            ])
                        })
                        .collect();
                    JVal::Object(vec![
                        ("offset".into(), JVal::Number(offset as f64, None)),
                        ("length".into(), JVal::Number(length as f64, None)),
                        ("string".into(), JVal::Str(text[s..e].to_owned())),
                        ("captures".into(), JVal::Array(captures)),
                    ])
                };
                byte = e;
                offset += length;
                value
            }
        };
        for v in std::iter::repeat_n(value, copies) {
            flow = emit(v);
            if !matches!(flow, Ok(Continue(()))) {
                return false;
            }
        }
        name == "scan" || flags.contains('g')
    });
    flow
}

fn iterate(value: &JVal, emit: &mut Emit<'_>) -> Flow {
    match value {
        JVal::Array(items) => {
            for item in items {
                if emit(item.clone())?.is_break() {
                    return Ok(Break(()));
                }
            }
        }
        JVal::Object(fields) => {
            for (_, item) in fields {
                if emit(item.clone())?.is_break() {
                    return Ok(Break(()));
                }
            }
        }
        scalar => return Err(format!("Cannot iterate over {}", describe(scalar)).into()),
    }
    Ok(Continue(()))
}

pub(super) fn describe(scalar: &JVal) -> String {
    // Retain only jq's 30-byte diagnostic buffer, even for large containers.
    struct Prefix {
        bytes: [u8; 30],
        length: usize,
    }
    impl std::fmt::Write for Prefix {
        fn write_str(&mut self, text: &str) -> std::fmt::Result {
            let retained = text.len().min(self.bytes.len() - self.length);
            self.bytes[self.length..self.length + retained]
                .copy_from_slice(&text.as_bytes()[..retained]);
            self.length += retained;
            if self.length == self.bytes.len() { Err(std::fmt::Error) } else { Ok(()) }
        }
    }
    let prefix;
    let printable = if let JVal::Str(s) = scalar {
        prefix = JVal::Str(s.chars().take(30).collect());
        &prefix
    } else {
        scalar
    };
    let mut out = Prefix { bytes: [0; 30], length: 0 };
    let _ = super::JsonFormat {
        indent: "",
        strings: super::JsonStrings::Jq,
        color: false,
        sort_keys: false,
    }
    .write(printable, 0, &mut out);
    let text = if out.length < out.bytes.len() {
        std::str::from_utf8(&out.bytes[..out.length]).unwrap().to_owned()
    } else {
        let delimiter = match out.bytes[0] { b'"' => "\"", b'[' => "]", b'{' => "}", _ => "" };
        let mut end = out.bytes.len() - if delimiter.is_empty() { 4 } else { 5 };
        while out.bytes[end] & 0xc0 == 0x80 { end -= 1; }
        format!("{}...{delimiter}", std::str::from_utf8(&out.bytes[..end]).unwrap())
    };
    format!("{} ({text})", scalar.type_name())
}

fn halt_error(input: &JVal, code: JVal) -> Flow {
    let JVal::Number(n, _) = code else {
        return Err(format!("{} halt_error/1: number required", describe(input)).into());
    };
    let message = match input {
        JVal::Null => String::new(),
        JVal::Str(s) => s.clone(),
        v => {
            let mut out = String::new();
            super::JsonFormat {
                indent: "",
                strings: super::JsonStrings::Jq,
                color: false,
                sort_keys: false,
            }
            .write(v, 0, &mut out)
            .unwrap();
            out.push('\n');
            out
        }
    };
    Err(JqFault::Halt((n.trunc().max(0.0) % 256.0) as i32, message))
}

pub(super) fn invoke<'a>(
    name: &str,
    args: Option<&str>,
    input: &JVal,
    caller: &JqScope<'a>,
    run: &mut dyn FnMut(&str, &JqScope<'a>) -> Flow,
) -> Option<Flow> {
    let overloads = caller.functions.get(name)?;
    let args = args
        .filter(|s| !s.trim().is_empty())
        .map_or_else(Vec::new, |s| {
            split_jq_top(s, ';').unwrap_or_else(|| vec![s.to_owned()])
        });
    let filter = overloads.get(&args.len())?;
    if caller.call_depth >= 256 {
        return Some(Err(JqFault::Limit("maxDepth")));
    }
    let mut bound = filter.scope.clone();
    bound.call_depth = caller.call_depth + 1;
    if let Some(original) = &filter.recursive_name {
        bound
            .functions
            .entry(original.clone())
            .or_default()
            .insert(args.len(), filter.clone());
    }
    let mut values = Vec::new();
    for (param, arg) in filter.params.iter().zip(args) {
        if let Some(variable) = param.strip_prefix('$') {
            values.push((variable, arg));
        } else {
            bound.define(param, Vec::new(), &arg, caller.clone(), false);
        }
    }
    if values.len() > 128 {
        return Some(Err(JqFault::Limit("maxAstDepth")));
    }
    fn bind<'a>(
        values: &[(&str, String)],
        input: &JVal,
        caller: &JqScope<'a>,
        bound: &mut JqScope<'a>,
        run: &mut dyn FnMut(&JqScope<'a>) -> Flow,
    ) -> Flow {
        let Some(((variable, arg), rest)) = values.split_first() else {
            return run(bound);
        };
        visit_jq(arg, input, caller, &mut |v| {
            bound.bindings.insert((*variable).into(), v);
            bind(rest, input, caller, bound, run)
        })
    }
    Some(bind(&values, input, caller, &mut bound, &mut |scope| {
        run(&filter.body, scope)
    }))
}

// Catch failures in this filter. A failure raised by its consumer belongs outside the handler.
fn protected(
    body: &str,
    input: &JVal,
    vars: &JqScope<'_>,
    emit: &mut Emit<'_>,
    handle: impl FnOnce(JqFault, &mut Emit<'_>) -> Flow,
) -> Flow {
    let mut downstream = None;
    let result = visit_jq(body, input, vars, &mut |v| match emit(v) {
        Err(e) => {
            downstream = Some(e);
            Ok(Break(()))
        }
        other => other,
    });
    if let Some(e) = downstream {
        return Err(e);
    }
    match result {
        Err(fault @ (JqFault::Error(..) | JqFault::Input(..)))
            if vars.inputs.borrow().file_error.is_none()
                && (vars.yq.is_none() || !matches!(fault, JqFault::Error(1, _))) =>
        {
            handle(fault, emit)
        }
        other => other,
    }
}

fn object(
    mut fields: &[(String, Option<String>)],
    mut entries: Vec<(String, JVal)>,
    input: &JVal,
    vars: &JqScope<'_>,
    depth: usize,
    remaining: &mut usize,
    emit: &mut Emit<'_>,
) -> Flow {
    fn put(entries: &mut Vec<(String, JVal)>, key: String, value: JVal) {
        if let Some((_, old)) = entries.iter_mut().find(|(k, _)| k == &key) {
            *old = value;
        } else {
            entries.push((key, value));
        }
    }
    while let Some(((raw, expr), tail)) = fields.split_first() {
        let key = raw.trim();
        let shorthand = key.starts_with('$') && expr.is_none();
        let literal = if shorthand {
            key.strip_prefix('$').map(str::to_owned)
        } else if key.starts_with('"') {
            match parse_single_json_strict(key) {
                Ok(JVal::Str(s)) => Some(s),
                _ => None,
            }
        } else if key.starts_with(['(', '$']) {
            None
        } else {
            Some(key.trim_start_matches('.').into())
        };
        let filter = expr.as_deref().map(str::trim).or(shorthand.then_some(key));
        // Common single-valued fields need no suspended generator or object copy.
        if let Some(ref name) = literal {
            let value = match filter {
                None => Some(index_value(input, &JVal::Str(name.clone()))?.clone()),
                Some(".") => Some(input.clone()),
                Some(f)
                    if f.starts_with(['.', '$'])
                        && f[1..]
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'_') =>
                {
                    eval_jq(f, input, vars)?.pop()
                }
                Some(f)
                    if vars.yq.is_none() && ((f.starts_with('"')
                        || f.as_bytes().first().is_some_and(u8::is_ascii_digit))
                        || matches!(f, "true" | "false" | "null")) =>
                {
                    parse_single_json_strict(f).ok()
                }
                _ => None,
            };
            if let Some(value) = value {
                put(&mut entries, name.clone(), value);
                fields = tail;
                continue;
            }
        }
        if depth >= 128 {
            return Err(JqFault::Limit("maxAstDepth"));
        }
        let mut field = |key| {
            let JVal::Str(name) = key else {
                return Err("object keys must be strings".into());
            };
            let mut extend = |value| {
                *remaining = remaining.checked_sub(1).ok_or(JqFault::Limit("maxSteps"))?;
                let mut next = entries.clone();
                put(&mut next, name.clone(), value);
                object(tail, next, input, vars, depth + 1, remaining, emit)
            };
            if let Some(f) = filter {
                visit_jq(f, input, vars, &mut extend)
            } else {
                extend(index_value(input, &JVal::Str(name.clone()))?.clone())
            }
        };
        return if let Some(name) = literal {
            field(JVal::Str(name))
        } else {
            visit_jq(key, input, vars, &mut field)
        };
    }
    emit(JVal::Object(entries))
}

fn conditional(
    clauses: &[(String, String)],
    fallback: &str,
    input: &JVal,
    vars: &JqScope<'_>,
    remaining: &mut usize,
    emit: &mut Emit<'_>,
) -> Flow {
    let Some(((condition, yes), tail)) = clauses.split_first() else {
        return visit_jq(fallback, input, vars, emit);
    };
    visit_jq(condition, input, vars, &mut |value| {
        *remaining = remaining.checked_sub(1).ok_or(JqFault::Limit("maxSteps"))?;
        if value.is_truthy() {
            visit_jq(yes, input, vars, emit)
        } else {
            conditional(tail, fallback, input, vars, remaining, emit)
        }
    })
}

fn pipeline(stages: &[String], input: &JVal, vars: &JqScope<'_>, emit: &mut Emit<'_>) -> Flow {
    let Some((stage, tail)) = stages.split_first() else {
        return emit(input.clone());
    };
    if tail.is_empty() {
        return visit_jq(stage, input, vars, emit);
    }
    if stage.starts_with("def ") {
        return visit_jq(&stages.join(" | "), input, vars, emit);
    }
    if let Some((expr, pattern)) = split_jq_binary_right(stage, " as ") {
        let pattern = pattern.trim();
        if pattern.starts_with(['$', '[', '{']) {
            let mut unbound = vars.clone();
            let mut names = Vec::new();
            let mut alternatives = Vec::new();
            let mut rest = pattern.to_owned();
            while let Some((alternative, tail)) = split_jq_binary(&rest, "?//") {
                alternatives.push(alternative);
                rest = tail;
            }
            alternatives.push(rest);
            for alternative in &alternatives {
                super::jq_binding::collect_vars(alternative, &mut names);
            }
            for name in names {
                unbound.bindings.insert(name, JVal::Null);
            }
            return visit_jq(&expr, input, vars, &mut |value| {
                let mut last_error = None;
                for alternative in &alternatives {
                    let mut bound = unbound.clone();
                    match super::jq_binding::bind(
                        alternative,
                        &value,
                        vars,
                        &mut bound,
                        &mut |bound| pipeline(tail, input, bound, emit),
                    ) {
                        Err(fault @ (JqFault::Error(..) | JqFault::Input(..)))
                            if vars.inputs.borrow().file_error.is_none()
                                && (vars.yq.is_none()
                                    || !matches!(fault, JqFault::Error(1, _))) =>
                        {
                            last_error = Some(fault);
                        }
                        result => return result,
                    }
                }
                match last_error {
                    Some(fault) => Err(fault),
                    None => pipeline(tail, input, &unbound, emit),
                }
            });
        }
    }
    visit_jq(stage, input, vars, &mut |value| {
        pipeline(tail, &value, vars, emit)
    })
}
