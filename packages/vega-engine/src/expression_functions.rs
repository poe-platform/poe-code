use super::{Budget, E, Result, date, int32, member, strict};
use std::{cmp::Ordering, rc::Rc};
fn arg(args: &[E], i: usize) -> &E {
    args.get(i).unwrap_or(&E::Undefined)
}
fn array(value: &E) -> Result<std::cell::Ref<'_, [E]>> {
    value.as_array().ok_or_else(|| "Expected an array".into())
}
fn index(value: f64, len: usize) -> usize {
    let value = if value.is_nan() { 0. } else { value.trunc() };
    if value < 0. {
        (len as f64 + value).max(0.) as usize
    } else {
        value.min(len as f64) as usize
    }
}
fn compare(a: &E, b: &E) -> Ordering {
    match (a, b) {
        (E::String(a), E::String(b)) => a.cmp(b),
        _ => a
            .number()
            .partial_cmp(&b.number())
            .unwrap_or(Ordering::Equal),
    }
}
fn charge_values(args: &[E], budget: &mut Budget) -> Result<()> {
    for a in args {
        budget.charge(match a {
            E::Array(v) => v.borrow().values.len(),
            E::Object(v) => v.borrow().len(),
            E::String(v) => v.len(),
            _ => 1,
        })?
    }
    Ok(())
}
pub(crate) fn call(name: &str, args: &[E], budget: &mut Budget) -> Result<E> {
    charge_values(args, budget)?;
    let a = arg(args, 0);
    let b = arg(args, 1);
    let c = arg(args, 2);
    let x = a.number();
    let y = b.number();
    let num = |v| Ok(E::Number(v));
    let boolean = |v| Ok(E::Bool(v));
    match name {
        "rgb" | "hsl" | "lab" | "hcl" | "luminance" | "contrast" => super::color::call(name, args),
        "format" => super::format::format(a, &b.text(), &super::Value::Null, budget),
        "abs" => num(x.abs()),
        "acos" => num(x.acos()),
        "asin" => num(x.asin()),
        "atan" => num(x.atan()),
        "atan2" => num(x.atan2(y)),
        "ceil" => num(x.ceil()),
        "cos" => num(x.cos()),
        "exp" => num(x.exp()),
        "floor" => num(x.floor()),
        "log" => num(x.ln()),
        "pow" => num(x.powf(y)),
        "round" => {
            let floor = x.floor();
            num((if x - floor < 0.5 { floor } else { floor + 1. }).copysign(x))
        }
        "sin" => num(x.sin()),
        "sqrt" => num(x.sqrt()),
        "tan" => num(x.tan()),
        "hypot" => num(args.iter().fold(0f64, |v, a| v.hypot(a.number()))),
        "min" | "max" => {
            let mut n = if name == "min" {
                f64::INFINITY
            } else {
                f64::NEG_INFINITY
            };
            for a in args {
                let v = a.number();
                if v.is_nan() {
                    return num(v);
                }
                n = if name == "min" { n.min(v) } else { n.max(v) }
            }
            num(n)
        }
        "clamp" => {
            if args.len() != 3 {
                return Err("clamp expects three arguments".into());
            }
            let z = c.number();
            num(if x.is_nan() || y.is_nan() || z.is_nan() {
                f64::NAN
            } else {
                x.min(z).max(y)
            })
        }
        "isNaN" => boolean(matches!(a,E::Number(v) if v.is_nan())),
        "isFinite" => boolean(matches!(a,E::Number(v) if v.is_finite())),
        "isArray" => boolean(matches!(a, E::Array(_))),
        "isBoolean" => boolean(matches!(a, E::Bool(_))),
        "isDate" => boolean(matches!(a, E::Date(_))),
        "isDefined" => boolean(!matches!(a, E::Undefined)),
        "isNumber" => boolean(matches!(a, E::Number(_))),
        "isObject" => boolean(matches!(
            a,
            E::Array(_) | E::Object(_) | E::Date(_) | E::Regex(..) | E::Color(_) | E::Set(_)
        )),
        "isRegExp" => boolean(matches!(a, E::Regex(..))),
        "isString" => boolean(matches!(a, E::String(_))),
        "isTuple" => boolean(
            budget
                .graph
                .as_ref()
                .is_some_and(|graph| graph.borrow().tuple_id(a).is_some()),
        ),
        "isValid" => {
            boolean(!matches!(a, E::Null | E::Undefined) && !matches!(a,E::Number(v) if v.is_nan()))
        }
        "toBoolean" => Ok(
            if matches!(a, E::Null | E::Undefined) || matches!(a,E::String(s) if s.is_empty()) {
                E::Null
            } else {
                E::Bool(
                    !matches!(a,E::String(s) if s==&"false".encode_utf16().collect::<Vec<_>>()||s==&vec![48])
                        && a.truthy(),
                )
            },
        ),
        "toNumber" => Ok(
            if matches!(a, E::Null | E::Undefined) || matches!(a,E::String(s) if s.is_empty()) {
                E::Null
            } else {
                E::Number(x)
            },
        ),
        "toString" => Ok(if matches!(a, E::Null | E::Undefined) {
            E::Null
        } else {
            E::String(a.units())
        }),
        "toDate" => Ok(
            if matches!(a, E::Null | E::Undefined) || matches!(a,E::String(s) if s.is_empty()) {
                E::Null
            } else {
                E::Number(date::timestamp(a))
            },
        ),
        "parseInt" => num(parse_int(
            &a.text(),
            if args.len() > 1 { int32(y) } else { 0 },
        )),
        "parseFloat" => num(parse_float(&a.text())),
        "length" => num(match a {
            E::String(v) => v.len() as f64,
            E::Array(v) => v.borrow().values.len() as f64,
            _ => f64::NAN,
        }),
        "upper" => Ok(E::string(a.text().to_uppercase())),
        "lower" => Ok(E::string(a.text().to_lowercase())),
        "trim" => Ok(E::string(a.text().trim())),
        "substring" => {
            let s = a.units();
            let start = if y.is_nan() {
                0
            } else {
                y.max(0.).min(s.len() as f64) as usize
            };
            let end = if args.len() < 3 {
                s.len()
            } else {
                c.number().max(0.).min(s.len() as f64) as usize
            };
            Ok(E::String(s[start.min(end)..start.max(end)].to_vec()))
        }
        "slice" => match a {
            E::String(s) => {
                let start = index(y, s.len());
                let end = if args.len() < 3 {
                    s.len()
                } else {
                    index(c.number(), s.len())
                };
                Ok(E::String(s[start..end.max(start)].to_vec()))
            }
            E::Array(v) => {
                let v = v.borrow();
                let start = index(y, v.values.len());
                let end = if args.len() < 3 {
                    v.values.len()
                } else {
                    index(c.number(), v.values.len())
                };
                let end = end.max(start);
                Ok(E::Array(Rc::new(std::cell::RefCell::new(
                    super::RuntimeArray {
                        values: v.values[start..end].to_vec(),
                        holes: v.holes.range(start..end).map(|i| i - start).collect(),
                        fields: vec![],
                    },
                ))))
            }
            _ => Err("slice expects an array or string".into()),
        },
        "join" => {
            let values = array(a)?;
            let separator = if args.len() < 2 {
                ",".encode_utf16().collect()
            } else {
                b.units()
            };
            let mut out = Vec::new();
            for (i, v) in values.iter().enumerate() {
                if i > 0 {
                    budget.charge(separator.len())?;
                    out.extend_from_slice(&separator)
                }
                if !matches!(v, E::Null | E::Undefined) {
                    let text = v.units();
                    budget.charge(text.len())?;
                    out.extend(text)
                }
            }
            Ok(E::String(out))
        }
        "reverse" | "sort" => {
            let E::Array(input) = a else {
                return Err("Expected an array".into());
            };
            let input = input.borrow();
            let mut values = input.values.clone();
            let holes;
            if name == "reverse" {
                values.reverse();
                holes = input.holes.iter().map(|i| values.len() - 1 - i).collect();
            } else {
                budget.charge(
                    values
                        .len()
                        .saturating_mul((values.len() + 1).ilog2() as usize + 1),
                )?;
                values = values
                    .into_iter()
                    .enumerate()
                    .filter(|(i, _)| !input.holes.contains(i))
                    .map(|(_, v)| v)
                    .collect();
                values.sort_by(|a, b| match (a, b) {
                    (E::Undefined, E::Undefined) => Ordering::Equal,
                    (E::Undefined, _) => Ordering::Greater,
                    (_, E::Undefined) => Ordering::Less,
                    _ => compare(a, b),
                });
                holes = (values.len()..input.values.len()).collect();
                values.resize(input.values.len(), E::Undefined);
            }
            Ok(E::Array(Rc::new(std::cell::RefCell::new(
                super::RuntimeArray {
                    values,
                    fields: vec![],
                    holes,
                },
            ))))
        }
        "indexof" | "lastindexof" => {
            let last = name == "lastindexof";
            match a {
                E::String(s) => {
                    let needle = b.units();
                    let pos = if args.len() < 3 {
                        if last { s.len() } else { 0 }
                    } else {
                        c.number().max(0.).min(s.len() as f64) as usize
                    };
                    budget.charge(s.len().saturating_mul(needle.len().max(1)))?;
                    let found = if last {
                        (0..=pos).rev().find(|&i| {
                            s.get(i..i.saturating_add(needle.len())) == Some(needle.as_slice())
                        })
                    } else {
                        (pos..=s.len()).find(|&i| {
                            s.get(i..i.saturating_add(needle.len())) == Some(needle.as_slice())
                        })
                    };
                    num(found.map_or(-1., |v| v as f64))
                }
                E::Array(v) => {
                    let v = v.borrow();
                    if last && args.len() >= 3 && c.number() < -(v.values.len() as f64) {
                        return num(-1.);
                    }
                    let pos = if args.len() < 3 {
                        if last {
                            v.values.len().saturating_sub(1)
                        } else {
                            0
                        }
                    } else {
                        index(c.number(), v.values.len())
                    };
                    let found = if last {
                        v.values
                            .iter()
                            .enumerate()
                            .rev()
                            .find(|(i, e)| *i <= pos && !v.holes.contains(i) && strict(e, b))
                            .map(|(i, _)| i)
                    } else {
                        v.values
                            .iter()
                            .enumerate()
                            .skip(pos)
                            .find(|(i, e)| !v.holes.contains(i) && strict(e, b))
                            .map(|(i, _)| i)
                    };
                    num(found.map_or(-1., |v| v as f64))
                }
                _ => Err("indexof expects an array or string".into()),
            }
        }
        "split" => {
            let text = a.units();
            let limit = if args.len() < 3 {
                usize::MAX
            } else {
                int32(c.number()) as u32 as usize
            };
            let mut out = Vec::new();
            if limit == 0 {
                return Ok(E::array(out));
            }
            if matches!(b, E::Undefined) {
                out.push(E::String(text))
            } else if matches!(b, E::Regex(..)) {
                let pattern = super::regex::from_value(b, budget)?;
                let mut start = 0;
                let mut scan = 0;
                while scan < text.len() && out.len() < limit {
                    let Some(m) = pattern.find(&text, scan, budget)? else {
                        break;
                    };
                    if m.end == start {
                        scan = m.end + 1;
                        continue;
                    }
                    out.push(E::String(text[start..m.start].to_vec()));
                    for capture in m.captures.iter().skip(1) {
                        if out.len() >= limit {
                            break;
                        }
                        out.push(
                            capture
                                .map_or(E::Undefined, |(lo, hi)| E::String(text[lo..hi].to_vec())),
                        )
                    }
                    budget.items(out.len())?;
                    start = m.end;
                    scan = m.end;
                }
                if out.len() < limit {
                    out.push(E::String(text[start..].to_vec()))
                }
                return Ok(E::array(out));
            } else {
                let sep = b.units();
                budget.charge(text.len().saturating_mul(sep.len().max(1)))?;
                if sep.is_empty() {
                    for ch in text.into_iter().take(limit) {
                        out.push(E::String(vec![ch]));
                        budget.items(out.len())?
                    }
                } else {
                    let mut start = 0;
                    let mut pos = 0;
                    while pos + sep.len() <= text.len() && out.len() < limit {
                        if text[pos..pos + sep.len()] == sep {
                            out.push(E::String(text[start..pos].to_vec()));
                            budget.items(out.len())?;
                            pos += sep.len();
                            start = pos
                        } else {
                            pos += 1
                        }
                    }
                    if out.len() < limit {
                        out.push(E::String(text[start..].to_vec()))
                    }
                }
            }
            budget.items(out.len())?;
            Ok(E::array(out))
        }
        "replace" => {
            if matches!(b, E::Regex(..)) {
                let text = a.units();
                let pattern = super::regex::from_value(b, budget)?;
                let replacement = c.units();
                let mut out = Vec::new();
                let mut start = 0;
                let mut scan = 0;
                while scan <= text.len() {
                    let Some(m) = pattern.find(&text, scan, budget)? else {
                        break;
                    };
                    budget.charge(m.start - start)?;
                    out.extend_from_slice(&text[start..m.start]);
                    out.extend(super::regex::replacement(&replacement, &text, &m, budget)?);
                    start = m.end;
                    scan = m.end + usize::from(m.end == m.start);
                    if !pattern.global {
                        break;
                    }
                }
                budget.charge(text.len() - start)?;
                out.extend_from_slice(&text[start..]);
                return Ok(E::String(out));
            }
            let text = a.units();
            let pattern = b.units();
            let replacement = c.units();
            budget.charge(text.len().saturating_mul(pattern.len().max(1)))?;
            let found = (0..=text.len()).find(|&i| {
                text.get(i..i.saturating_add(pattern.len())) == Some(pattern.as_slice())
            });
            if let Some(start) = found {
                let end = start + pattern.len();
                let mut out = text[..start].to_vec();
                let mut i = 0;
                while i < replacement.len() {
                    let next = replacement.get(i + 1).copied();
                    if replacement[i] == 36 {
                        match next {
                            Some(36) => {
                                out.push(36);
                                i += 2;
                                continue;
                            }
                            Some(38) => {
                                out.extend_from_slice(&text[start..end]);
                                i += 2;
                                continue;
                            }
                            Some(96) => {
                                budget.charge(start)?;
                                out.extend_from_slice(&text[..start]);
                                i += 2;
                                continue;
                            }
                            Some(39) => {
                                budget.charge(text.len() - end)?;
                                out.extend_from_slice(&text[end..]);
                                i += 2;
                                continue;
                            }
                            _ => {}
                        }
                    }
                    out.push(replacement[i]);
                    i += 1
                }
                out.extend_from_slice(&text[end..]);
                budget.charge(out.len())?;
                Ok(E::String(out))
            } else {
                Ok(E::String(text))
            }
        }
        "pad" => {
            let text = a.units();
            let size = y.max(0.) as usize;
            if size <= text.len() {
                return Ok(E::String(text));
            }
            budget.charge(size)?;
            let chars = if args.len() < 3 { vec![32] } else { c.units() };
            let chars = if chars.is_empty() { vec![32] } else { chars };
            budget.charge(size.saturating_mul(chars.len()))?;
            let align = arg(args, 3).text();
            let n = size - text.len();
            let left = if align == "left" {
                n
            } else if align == "center" {
                n / 2
            } else {
                0
            };
            let mut out = chars.repeat(left);
            out.extend(text);
            out.extend(chars.repeat(n - left));
            Ok(E::String(out))
        }
        "truncate" => {
            let text = a.units();
            let size = y.max(0.) as usize;
            if text.len() <= size {
                return Ok(E::String(text));
            }
            let ellipsis = if args.len() < 4 {
                vec![0x2026]
            } else {
                arg(args, 3).units()
            };
            let keep = size.saturating_sub(ellipsis.len());
            let align = c.text();
            let mut out = if align == "left" {
                let mut out = ellipsis;
                out.extend_from_slice(&text[text.len() - keep..]);
                out
            } else if align == "center" {
                let left = keep.div_ceil(2);
                let mut out = text[..left].to_vec();
                out.extend(ellipsis);
                out.extend_from_slice(&text[text.len() - (keep - left)..]);
                out
            } else {
                let mut out = text[..keep].to_vec();
                out.extend(ellipsis);
                out
            };
            budget.charge(out.len())?;
            Ok(E::String(std::mem::take(&mut out)))
        }
        "peek" => match a {
            E::Array(v) => Ok(v.borrow().values.last().cloned().unwrap_or(E::Undefined)),
            E::String(v) => Ok(v
                .last()
                .map(|v| E::String(vec![*v]))
                .unwrap_or(E::Undefined)),
            _ => Ok(E::Undefined),
        },
        "sequence" => {
            let (start, stop, step) = if args.len() == 1 {
                (0., x, 1.)
            } else {
                (x, y, if args.len() < 3 { 1. } else { c.number() })
            };
            let n = if step == 0. {
                0.
            } else {
                ((stop - start) / step).ceil().max(0.)
            };
            if !n.is_finite() || n > usize::MAX as f64 {
                return Err("Invalid sequence length".into());
            }
            let n = n as usize;
            budget.items(n)?;
            budget.charge(n)?;
            Ok(E::array(
                (0..n).map(|i| E::Number(start + i as f64 * step)).collect(),
            ))
        }
        "span" => {
            budget.charge(
                3 * match a {
                    E::Object(v) => v.borrow().len(),
                    E::Array(v) => v.borrow().fields.len(),
                    E::Accessor(v) => v.fields.borrow().len(),
                    E::Set(v) => v.borrow().fields.len(),
                    _ => 1,
                },
            )?;
            let length = a.get("length").unwrap_or(E::Undefined);
            length.coercion_work(budget)?;
            let first = a.get("0").unwrap_or(E::Undefined);
            let last = a
                .get(&(length.number() - 1.).to_string())
                .unwrap_or(E::Undefined);
            first.coercion_work(budget)?;
            last.coercion_work(budget)?;
            let span = last.number() - first.number();
            num(if span.is_nan() { 0. } else { span })
        }
        "extent" => {
            let values = array(a)?;
            let mut lo = E::Undefined;
            let mut hi = E::Undefined;
            for v in values.iter() {
                if matches!(v, E::Null | E::Undefined) || matches!(v,E::Number(x) if x.is_nan()) {
                    continue;
                }
                if matches!(lo, E::Undefined) || compare(v, &lo).is_lt() {
                    lo = v.clone()
                }
                if matches!(hi, E::Undefined) || compare(v, &hi).is_gt() {
                    hi = v.clone()
                }
            }
            Ok(E::array(vec![lo, hi]))
        }
        "lerp" => {
            let v = array(a)?;
            let first = v.first().map_or(f64::NAN, E::number);
            num(first + (v.last().map_or(f64::NAN, E::number) - first) * y)
        }
        "interpolateLinear" => {
            let Ok(v) = array(a) else {
                return Ok(E::Undefined);
            };
            if v.is_empty() {
                return Ok(E::Undefined);
            }
            if v.len() == 1 || y.partial_cmp(&0.) != Some(std::cmp::Ordering::Greater) {
                return Ok(v[0].clone());
            }
            if y >= 1. {
                return Ok(v.last().unwrap().clone());
            }
            let pos = y * (v.len() - 1) as f64;
            let i = pos.floor() as usize;
            num(v[i].number() + (pos - i as f64) * (v[i + 1].number() - v[i].number()))
        }
        "inrange" => {
            let v = array(b)?;
            let lo = v.first().map_or(f64::NAN, E::number);
            let hi = v.last().map_or(f64::NAN, E::number);
            boolean(
                (if args.len() < 3 || c.truthy() {
                    x >= lo.min(hi)
                } else {
                    x > lo.min(hi)
                }) && (if args.len() < 4 || arg(args, 3).truthy() {
                    x <= lo.max(hi)
                } else {
                    x < lo.max(hi)
                }),
            )
        }
        "clampRange" => {
            let v = array(a)?;
            let lo = v.first().map_or(f64::NAN, E::number);
            let hi = v.last().map_or(f64::NAN, E::number);
            let (lo, hi) = (lo.min(hi), lo.max(hi));
            let width = hi - lo;
            let max = c.number();
            let low = if width >= max - y {
                y
            } else {
                lo.max(y).min(max - width)
            };
            Ok(E::array(vec![
                E::Number(low),
                E::Number((low + width).min(max)),
            ]))
        }
        "pluck" => {
            let values = array(a)?;
            let key = b.text();
            let mut out = Vec::new();
            for v in values.iter() {
                let mut value = v.clone();
                for key in key.split('.') {
                    value = member(value, E::string(key), budget)?;
                }
                out.push(value)
            }
            Ok(E::array(out))
        }
        "merge" => {
            let mut out: Vec<(Vec<u16>, E)> = Vec::new();
            for arg in args {
                for (k, v) in &arg.enumerable_fields(budget)? {
                    super::check_property(&String::from_utf16_lossy(k))?;
                    budget.charge(out.len() + 1)?;
                    if let Some((_, target)) = out.iter_mut().find(|(key, _)| key == k) {
                        *target = v.clone()
                    } else {
                        out.push((k.clone(), v.clone()));
                        budget.items(out.len())?
                    }
                }
            }
            Ok(E::Object(Rc::new(std::cell::RefCell::new(out))))
        }
        "btoa" => {
            let units = a.units();
            if units.iter().any(|c| *c > 255) {
                return Err("btoa expects a binary string".into());
            }
            const C: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
            let mut out = String::new();
            for part in units.chunks(3) {
                let n = ((part[0] as u32) << 16)
                    | ((part.get(1).copied().unwrap_or(0) as u32) << 8)
                    | part.get(2).copied().unwrap_or(0) as u32;
                out.push(C[(n >> 18) as usize] as char);
                out.push(C[((n >> 12) & 63) as usize] as char);
                out.push(if part.len() > 1 {
                    C[((n >> 6) & 63) as usize] as char
                } else {
                    '='
                });
                out.push(if part.len() > 2 {
                    C[(n & 63) as usize] as char
                } else {
                    '='
                })
            }
            budget.charge(out.len())?;
            Ok(E::string(out))
        }
        "atob" => {
            let text = a.text();
            let text = text
                .chars()
                .filter(|c| !matches!(c, ' ' | '\t' | '\n' | '\r' | '\u{c}'))
                .collect::<String>();
            let text = if text.len() % 4 == 0 {
                text.trim_end_matches('=')
            } else {
                &text
            };
            if text.len() % 4 == 1 {
                return Err("Invalid base64 string".into());
            }
            let mut out = Vec::new();
            let mut bits = 0u32;
            let mut count = 0;
            for c in text.bytes() {
                let n = match c {
                    b'A'..=b'Z' => c - b'A',
                    b'a'..=b'z' => c - b'a' + 26,
                    b'0'..=b'9' => c - b'0' + 52,
                    b'+' => 62,
                    b'/' => 63,
                    _ => return Err("Invalid base64 string".into()),
                };
                bits = (bits << 6) | n as u32;
                count += 6;
                if count >= 8 {
                    count -= 8;
                    out.push(((bits >> count) & 255) as u16)
                }
            }
            Ok(E::String(out))
        }
        "encodeURIComponent" => {
            let text = String::from_utf16(&a.units()).map_err(|_| "Malformed URI string")?;
            let mut out = String::new();
            for byte in text.bytes() {
                if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
                    out.push(byte as char)
                } else {
                    use std::fmt::Write;
                    write!(out, "%{byte:02X}").unwrap()
                }
            }
            budget.charge(out.len())?;
            Ok(E::string(out))
        }
        "regexp" => {
            if !matches!(a, E::String(_) | E::Regex(_)) {
                return Err("Please pass a string or RegExp argument to regexp.".into());
            }
            if !matches!(b, E::Undefined | E::String(_)) {
                return Err("Please pass a string flags argument to regexp.".into());
            }
            let (p, f) = match a {
                E::Regex(p) => (
                    p.source.clone(),
                    if matches!(b, E::Undefined) {
                        p.flags.clone()
                    } else {
                        b.text()
                    },
                ),
                _ => (
                    a.text(),
                    if matches!(b, E::Undefined) {
                        String::new()
                    } else {
                        b.text()
                    },
                ),
            };
            Ok(E::Regex(Rc::new(super::regex::Pattern::compile(
                &p, &f, budget,
            )?)))
        }
        "test" => {
            let pattern = super::regex::from_value(a, budget)?;
            boolean(pattern.test(&b.units(), budget)?)
        }
        "bandspace" => {
            let inner = if args.len() < 2 { 0. } else { y };
            let outer = if args.len() < 3 { inner } else { c.number() };
            num(if x == 0. {
                0.
            } else {
                (x - inner + 2. * outer).max(1.)
            })
        }
        "flush" => {
            let range = array(a)?;
            let lo = range.first().map_or(f64::NAN, E::number);
            let hi = range.last().map_or(f64::NAN, E::number);
            let threshold = c.number();
            let left = (y - lo.min(hi)).abs();
            let right = (y - lo.max(hi)).abs();
            Ok(if left < right && left <= threshold {
                arg(args, 3).clone()
            } else if right <= threshold {
                arg(args, 4).clone()
            } else {
                arg(args, 5).clone()
            })
        }
        "panLinear" | "panLog" | "panPow" | "panSymlog" | "zoomLinear" | "zoomLog" | "zoomPow"
        | "zoomSymlog" => pan_zoom(name, args),
        "densityNormal"
        | "cumulativeNormal"
        | "quantileNormal"
        | "densityLogNormal"
        | "cumulativeLogNormal"
        | "quantileLogNormal"
        | "densityUniform"
        | "cumulativeUniform"
        | "quantileUniform" => distribution(name, args),
        _ if name.starts_with("ease") => ease(name, x),
        _ if date::supports(name) => date::call(name, args, &super::Value::Null, budget),
        _ => Err(format!("Unsupported expression function: {name}")),
    }
}
fn parse_int(source: &str, radix: i32) -> f64 {
    let mut s = source.trim_start();
    let mut sign = 1.;
    if let Some(rest) = s.strip_prefix('-') {
        sign = -1.;
        s = rest
    } else if let Some(rest) = s.strip_prefix('+') {
        s = rest
    }
    let mut radix = radix;
    if radix != 0 && !(2..=36).contains(&radix) {
        return f64::NAN;
    }
    if (radix == 0 || radix == 16) && (s.starts_with("0x") || s.starts_with("0X")) {
        radix = 16;
        s = &s[2..]
    }
    if radix == 0 {
        radix = 10
    }
    let mut result = 0.;
    let mut count = 0;
    for c in s.chars() {
        let Some(d) = c.to_digit(radix as u32) else {
            break;
        };
        result = result * radix as f64 + d as f64;
        count += 1
    }
    if count == 0 { f64::NAN } else { sign * result }
}
fn parse_float(source: &str) -> f64 {
    let s = source.trim_start();
    for (p, n) in [
        ("Infinity", f64::INFINITY),
        ("+Infinity", f64::INFINITY),
        ("-Infinity", f64::NEG_INFINITY),
    ] {
        if s.starts_with(p) {
            return n;
        }
    }
    let bytes = s.as_bytes();
    let mut i = usize::from(matches!(bytes.first(), Some(b'+' | b'-')));
    let start = i;
    while bytes.get(i).is_some_and(u8::is_ascii_digit) {
        i += 1
    }
    let mut digits = i - start;
    if bytes.get(i) == Some(&b'.') {
        i += 1;
        let start = i;
        while bytes.get(i).is_some_and(u8::is_ascii_digit) {
            i += 1
        }
        digits += i - start
    }
    if digits == 0 {
        return f64::NAN;
    }
    if matches!(bytes.get(i), Some(b'e' | b'E')) {
        let before = i;
        i += 1;
        if matches!(bytes.get(i), Some(b'+' | b'-')) {
            i += 1
        }
        let start = i;
        while bytes.get(i).is_some_and(u8::is_ascii_digit) {
            i += 1
        }
        if i == start {
            i = before
        }
    }
    s[..i].parse().unwrap_or(f64::NAN)
}
fn pan_zoom(name: &str, args: &[E]) -> Result<E> {
    let values = array(arg(args, 0))?;
    if values.len() != 2 {
        return Err("Pan and zoom require a two-element domain".into());
    }
    let p = arg(args, if name.starts_with("pan") { 2 } else { 3 }).number();
    let p = if p.is_nan() { 1. } else { p };
    let transform = |x: f64| {
        if name.ends_with("Log") {
            x.abs().ln()
        } else if name.ends_with("Pow") {
            x.signum() * x.abs().powf(p)
        } else if name.ends_with("Symlog") {
            x.signum() * (x.abs() / p).ln_1p()
        } else {
            x
        }
    };
    let sign = values[0].number().signum();
    let inverse = |x: f64| {
        if name.ends_with("Log") {
            sign * x.exp()
        } else if name.ends_with("Pow") {
            x.signum() * x.abs().powf(1. / p)
        } else if name.ends_with("Symlog") {
            x.signum() * x.abs().exp_m1() * p
        } else {
            x
        }
    };
    let lo = transform(values[0].number());
    let hi = transform(values[1].number());
    let (lo, hi) = if name.starts_with("pan") {
        let shift = (hi - lo) * arg(args, 1).number();
        (lo - shift, hi - shift)
    } else {
        let anchor = if matches!(arg(args, 1), E::Null | E::Undefined) {
            (lo + hi) / 2.
        } else {
            transform(arg(args, 1).number())
        };
        let scale = arg(args, 2).number();
        (
            anchor + (lo - anchor) * scale,
            anchor + (hi - anchor) * scale,
        )
    };
    Ok(E::array(vec![
        E::Number(inverse(lo)),
        E::Number(inverse(hi)),
    ]))
}
fn distribution(name: &str, args: &[E]) -> Result<E> {
    let x = arg(args, 0).number();
    let a = if args.len() < 2 {
        0.
    } else {
        arg(args, 1).number()
    };
    let b = if args.len() < 3 {
        1.
    } else {
        arg(args, 2).number()
    };
    let result = if name.ends_with("Uniform") {
        if name.starts_with("density") {
            if x < a || x > b { 0. } else { 1. / (b - a) }
        } else if name.starts_with("cumulative") {
            ((x - a) / (b - a)).clamp(0., 1.)
        } else {
            if !(0. ..=1.).contains(&x) {
                f64::NAN
            } else {
                a + x * (b - a)
            }
        }
    } else if name.starts_with("quantile") {
        let q = normal_quantile(x) * b + a;
        if name.ends_with("LogNormal") {
            q.exp()
        } else {
            q
        }
    } else {
        let log = name.ends_with("LogNormal");
        let z = if log { x.ln() } else { x };
        if name.starts_with("density") {
            (-(z - a).powi(2) / (2. * b * b)).exp()
                / (b * (2. * std::f64::consts::PI).sqrt())
                / if log { x } else { 1. }
        } else {
            normal_cdf((z - a) / b)
        }
    };
    Ok(E::Number(result))
}
pub(crate) fn normal_cdf(x: f64) -> f64 {
    if x.is_nan() {
        return x;
    }
    if x > 8. {
        return 1.;
    }
    if x < -8. {
        return 0.;
    }
    let mut sum = x;
    let mut term = x;
    for n in 1..200 {
        term *= x * x / (2 * n + 1) as f64;
        let next = sum + term;
        if next == sum {
            break;
        }
        sum = next
    }
    0.5 + sum * (-x * x / 2.).exp() / (2. * std::f64::consts::PI).sqrt()
}
fn normal_quantile(p: f64) -> f64 {
    if p == 0.5 {
        return 0.;
    }
    if !(0. ..=1.).contains(&p) {
        return f64::NAN;
    }
    if p == 0. {
        return f64::NEG_INFINITY;
    }
    if p == 1. {
        return f64::INFINITY;
    }
    let (mut lo, mut hi) = (-40., 40.);
    for _ in 0..80 {
        let mid = (lo + hi) / 2.;
        if normal_cdf(mid) < p {
            lo = mid
        } else {
            hi = mid
        }
    }
    (lo + hi) / 2.
}
fn ease(name: &str, t: f64) -> Result<E> {
    let s = name.strip_prefix("ease").unwrap();
    let (family, mode) = if let Some(s) = s.strip_suffix("InOut") {
        (s, 2)
    } else if let Some(s) = s.strip_suffix("Out") {
        (s, 1)
    } else if let Some(s) = s.strip_suffix("In") {
        (s, 0)
    } else {
        (
            s,
            if s == "Linear" {
                0
            } else if s == "Bounce" || s == "Elastic" {
                1
            } else {
                2
            },
        )
    };
    let incoming = |t: f64| -> Result<f64> {
        Ok(match family {
            "Linear" => t,
            "Quad" => t * t,
            "Cubic" | "Poly" => t * t * t,
            "Sin" => 1. - (t * std::f64::consts::FRAC_PI_2).cos(),
            "Exp" => {
                if t <= 0. {
                    0.
                } else {
                    (2f64.powf(10. * t - 10.) - 1. / 1024.) * (1024. / 1023.)
                }
            }
            "Circle" => 1. - (1. - t * t).sqrt(),
            "Back" => t * t * (2.70158 * t - 1.70158),
            "Bounce" => 1. - bounce(1. - t),
            "Elastic" => {
                if t == 0. || t == 1. {
                    t
                } else {
                    -(2f64.powf(10. * t - 10.) - 1. / 1024.)
                        * (1024. / 1023.)
                        * ((t * 10. - 10.75) * std::f64::consts::TAU / 3.).sin()
                }
            }
            _ => return Err(format!("Unsupported easing function: {name}")),
        })
    };
    Ok(E::Number(match mode {
        1 => 1. - incoming(1. - t)?,
        2 => {
            if t < 0.5 {
                incoming(2. * t)? / 2.
            } else {
                1. - incoming(2. - 2. * t)? / 2.
            }
        }
        _ => incoming(t)?,
    }))
}
fn bounce(mut t: f64) -> f64 {
    if t < 1. / 2.75 {
        7.5625 * t * t
    } else if t < 2. / 2.75 {
        t -= 1.5 / 2.75;
        7.5625 * t * t + 0.75
    } else if t < 2.5 / 2.75 {
        t -= 2.25 / 2.75;
        7.5625 * t * t + 0.9375
    } else {
        t -= 2.625 / 2.75;
        7.5625 * t * t + 0.984375
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_matches_recorded_half_boundaries_large_integers_and_signed_zero() {
        let fixture = mcp_protocol_rust::json::parse(
            include_bytes!("../test/round-reference.json"),
            Default::default(),
        )
        .unwrap();
        let crate::value::Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let source = crate::value::text(case.get("expression").unwrap());
            let expected = crate::value::text(case.get("expected").unwrap())
                .parse::<f64>()
                .unwrap();
            let crate::value::Value::Number(actual) = crate::expression::evaluate(
                &source,
                &std::collections::BTreeMap::new(),
                &mut Budget::new(10000, 1000),
            )
            .unwrap() else {
                panic!("{source} did not return a number")
            };
            if !(actual.is_nan() && expected.is_nan()) && actual.to_bits() != expected.to_bits() {
                failures.push(format!("{source}: {actual:?} != {expected:?}"));
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }
}
