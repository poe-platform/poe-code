// LAMBDA call/reference semantics adapted from IronCalc logical/lambda.rs
// (f93662006b8fb1c401dc870bbda26c5d60ac6037, MIT, LICENSE.IronCalc).
// Bodies are shared ASTs; captured locals retain sparse references and formats.
use super::super::{case_fold::same_name, editor_tables::valid_table_name};
use super::let_bindings::{identifier, unprefixed};
use super::{Calculation, Coord, Expr, Format, Parser, Value};
use std::sync::Arc;

pub(super) struct Closure<'a> {
    pub(super) parameters: Vec<bool>,
    body: Arc<Expr>,
    builtin: bool,
    locals: Vec<Arc<(Value, Option<Format<'a>>)>>,
    origin: Option<Coord>,
}
impl Closure<'_> {
    pub(super) fn aggregation_name(&self) -> &str {
        if self.builtin && let Expr::Function(name) = self.body.as_ref() { name } else { "LAMBDA" }
    }
    pub(super) fn accepts(&self, count: usize, exact: bool) -> bool {
        if self.builtin && let Expr::Function(name) = self.body.as_ref() {
            return match name.as_str() {
                "PERCENTOF" => count == 2,
                "ARRAYTOTEXT" => (1..=2).contains(&count),
                _ => (1..=255).contains(&count),
            };
        }
        count <= self.parameters.len()
            && (if exact { count == self.parameters.len() }
                else { self.parameters[count..].iter().all(|optional| *optional) })
    }
}
impl<'a, S: Iterator<Item = &'a str> + Clone> Parser<'a, S> {
    pub(super) fn lambda_expression(&mut self, depth: usize) -> Option<Expr> {
        let frame = self.locals.len();
        if !self.odf && self.local_tokens.is_none() && self.name_tokens.is_none()
            && self.export_names.is_none() && self.flatten_edits.is_none()
            && let Some((name, length, compact)) = super::super::formula_arguments::regex_helper(self.source)
            && (!compact || !self.locals.iter().any(|local| same_name(local, name)))
        {
            let count = if name == "REGEXREPLACE.SHEETS" { 3 } else { 2 };
            self.nodes = self.nodes.checked_sub(count + 2).or_else(|| {
                self.limited = true;
                None
            })?;
            self.source = &self.source[length..];
            return Some(Expr::Lambda(vec![false; count], Arc::new(Expr::Call(
                name.into(), (frame..frame + count).map(Expr::Local).collect(),
            ))));
        }
        let result = (|| {
            let mut parameters = Vec::new();
            let separator = if self.odf { ";" } else { "," };
            if self.take(")") {
                self.error.get_or_insert("#ERROR!");
                return Some(Expr::Value(Value::Error("#ERROR!")));
            }
            loop {
                self.space();
                let bracket = self.source.starts_with('[');
                let raw = identifier(if bracket {
                    &self.source[1..]
                } else {
                    self.source
                });
                let length = raw.len() + usize::from(bracket) * 2;
                let declaration = !raw.is_empty()
                    && (!bracket
                        || self
                            .source
                            .get(raw.len() + 1..)
                            .is_some_and(|s| s.starts_with(']')))
                    && self
                        .source
                        .get(length..)
                        .is_some_and(|tail| tail.trim_ascii_start().starts_with(separator));
                if !declaration {
                    break;
                }
                let optional = bracket
                    || raw
                        .get(..6)
                        .is_some_and(|s| s.eq_ignore_ascii_case("_xlop."));
                let name = unprefixed(raw);
                let valid = (name.eq_ignore_ascii_case("r")
                    || name.eq_ignore_ascii_case("c")
                    || valid_table_name(name))
                    && !name.contains('.')
                    && !name.eq_ignore_ascii_case("TRUE")
                    && !name.eq_ignore_ascii_case("FALSE")
                    && !self.locals[frame..]
                        .iter()
                        .any(|other| same_name(other, name));
                self.nodes = self
                    .nodes
                    .checked_sub(length.div_ceil(std::mem::size_of::<Expr>()) * 2 + 1)
                    .or_else(|| {
                        self.limited = true;
                        None
                    })?;
                if !valid {
                    self.error.get_or_insert("#VALUE!");
                }
                if parameters.len() >= 253 {
                    self.error.get_or_insert("#VALUE!");
                    return None;
                }
                if let Some(tokens) = &mut self.local_tokens {
                    tokens.push((self.source.len(), length, optional));
                }
                self.locals.push(name.to_owned());
                parameters.push(optional);
                self.source = &self.source[length..];
                self.take(separator);
            }
            self.lambda_depth += 1;
            let body = self.expression(0, depth + 1, true);
            self.lambda_depth -= 1;
            let Some(body) = body else {
                self.error.get_or_insert("#ERROR!");
                return None;
            };
            if !self.take(")") {
                self.error.get_or_insert("#VALUE!");
                return None;
            }
            Some(Expr::Lambda(parameters, Arc::new(body)))
        })();
        self.locals.truncate(frame);
        result
    }
    pub(super) fn lambda_call_arguments(&mut self, depth: usize) -> Option<Vec<Expr>> {
        let mut args = Vec::new();
        let separator = if self.odf { ";" } else { "," };
        if self.take(")") {
            return Some(args);
        }
        loop {
            self.space();
            if args.len() >= 253 {
                self.error.get_or_insert("#VALUE!");
                return None;
            }
            let value = if self.source.starts_with(')') || self.source.starts_with(separator) {
                self.nodes = self.nodes.checked_sub(1).or_else(|| {
                    self.limited = true;
                    None
                })?;
                Expr::Value(Value::Omitted)
            } else {
                self.expression(0, depth + 1, true).or_else(|| {
                    self.error.get_or_insert("#ERROR!");
                    None
                })?
            };
            args.push(value);
            if self.take(")") {
                break;
            }
            if !self.take(separator) {
                self.error.get_or_insert("#VALUE!");
                return None;
            }
        }
        Some(args)
    }
}
impl<'a> Calculation<'a> {
    pub(super) fn lambda_value(&mut self, parameters: &[bool], body: &Arc<Expr>, builtin: bool) -> Option<Value> {
        self.work = self
            .work
            .checked_sub(std::mem::size_of::<Closure>() + parameters.len() + 64)?;
        self.work = self.work.checked_sub(
            self.locals
                .len()
                .checked_mul(std::mem::size_of::<Arc<(Value, Option<Format>)>>())?,
        )?;
        self.lambdas.push(Arc::new(Closure {
            parameters: parameters.to_vec(),
            body: body.clone(),
            builtin,
            locals: self.locals.clone(),
            origin: self.name_origin,
        }));
        Some(Value::Lambda(self.lambdas.len() - 1))
    }
    pub(super) fn invoke(
        &mut self,
        callee: &Expr,
        args: &[Expr],
        pos: Coord,
        depth: usize,
    ) -> Option<Value> {
        if depth > 96 {
            return Some(Value::Error("#NUM!"));
        }
        let value = self.eval(callee, pos, depth + 1, true)?;
        let Value::Lambda(index) = value else {
            return Some(match value {
                Value::Error(_) | Value::LiteralError(_) => value,
                _ => Value::Error("#VALUE!"),
            });
        };
        let closure = self.lambdas.get(index)?.clone();
        if !closure.accepts(args.len(), false) {
            return Some(Value::Error("#VALUE!"));
        }
        self.work = self.work.checked_sub(
            args.len()
                .checked_mul(std::mem::size_of::<(Value, Option<Format>)>())?,
        )?;
        let mut values = Vec::with_capacity(args.len());
        for arg in args {
            let value = self.eval(arg, pos, depth + 1, true)?;
            values.push((value, self.result_format.clone()));
        }
        self.invoke_values(index, values, pos, depth + 1)
    }

    // Both ordinary calls and array helpers execute the same shared body.
    // Captured bindings are immutable Arc entries, so a mapping iteration does
    // not copy every surrounding array even when the body never reads it.
    pub(super) fn invoke_values(
        &mut self,
        index: usize,
        values: Vec<(Value, Option<Format<'a>>)>,
        pos: Coord,
        depth: usize,
    ) -> Option<Value> {
        if depth > 96 {
            return Some(Value::Error("#NUM!"));
        }
        let closure = self.lambdas.get(index)?.clone();
        if !closure.accepts(values.len(), false) {
            return Some(Value::Error("#VALUE!"));
        }
        self.work = self.work.checked_sub(values.len().checked_mul(
            std::mem::size_of::<Expr>() + std::mem::size_of::<Arc<(Value, Option<Format>)>>()
        )?)?;
        self.work = self.work.checked_sub(
            closure
                .locals
                .len()
                .checked_mul(std::mem::size_of::<Arc<(Value, Option<Format>)>>())?
                .checked_add(
                    closure
                        .parameters
                        .len()
                        .checked_mul(std::mem::size_of::<(Value, Option<Format>)>() + 32)?,
                )?,
        )?;
        let mut locals = Vec::with_capacity(closure.locals.len() + closure.parameters.len());
        locals.extend(closure.locals.iter().cloned());
        let count = values.len();
        for value in values {
            locals.push(Arc::new(value));
        }
        for _ in count..closure.parameters.len() {
            locals.push(Arc::new((Value::Omitted, None)));
        }
        let previous = std::mem::replace(&mut self.locals, locals);
        let origin = std::mem::replace(&mut self.name_origin, closure.origin);
        let result = if closure.builtin && let Expr::Function(name) = closure.body.as_ref() {
            let arguments = (closure.locals.len()..closure.locals.len() + count)
                .map(Expr::Local).collect::<Vec<_>>();
            let name = match name.as_str() {
                "SUM" => "SUM.XLSX",
                "COUNT" => "COUNT.XLSX",
                "AVERAGE" => "AVERAGE.XLSX",
                "MIN" => "MIN.XLSX",
                "MAX" => "MAX.XLSX",
                "PRODUCT" => "PRODUCT.XLSX",
                _ => name,
            };
            self.call(name, &arguments, pos, depth + 1)
        } else {
            self.eval(&closure.body, pos, depth + 1, true)
        };
        self.name_origin = origin;
        self.locals = previous;
        result
    }
}
