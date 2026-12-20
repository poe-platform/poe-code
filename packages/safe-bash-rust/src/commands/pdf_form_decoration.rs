// Paint replacement text-widget appearances without changing text layout.
use super::*;
use std::fmt::Write;

impl<'a> Fill<'_, 'a> {
    pub(super) fn decoration(
        &mut self,
        mk: Option<&Value<'a>>,
        bs: Option<&Value<'a>>,
        w: f64,
        h: f64,
        border: f64,
    ) -> Result<String, String> {
        let mut out = String::new();
        for (key, stroke) in [(b"BG", false), (b"BC", true)] {
            let Some(value) = mk.and_then(|mk| mk.get(key)) else {
                continue;
            };
            let Some((_, Value::Array(values))) = self.resolve(value) else {
                return Err("Invalid form decoration color".into());
            };
            if values.is_empty() || stroke && border == 0. {
                continue;
            }
            let operator = match (values.len(), stroke) {
                (1, false) => "g",
                (3, false) => "rg",
                (4, false) => "k",
                (1, true) => "G",
                (3, true) => "RG",
                (4, true) => "K",
                _ => return Err("Invalid form decoration color".into()),
            };
            let style = bs.and_then(|bs| bs.get(b"S")).and_then(|v| self.resolve(v));
            let style = style.as_ref().and_then(|(_, v)| v.word()).unwrap_or(b"/S");
            if stroke && !matches!(style, b"/S" | b"/D" | b"/U") {
                continue;
            }
            self.objects
                .tokens
                .reserve(4096)
                .ok_or(super::super::WORKING_MEMORY_LIMIT)?;
            out.push_str("q\n");
            for value in &values {
                let number = self
                    .resolve(value)
                    .and_then(|(_, v)| v.number())
                    .filter(|n| n.is_finite())
                    .ok_or("Invalid form decoration color")?;
                write!(out, "{number} ").map_err(|_| LIMIT)?;
            }
            writeln!(out, "{operator}").map_err(|_| LIMIT)?;
            if !stroke {
                writeln!(out, "0 0 {w} {h} re f").map_err(|_| LIMIT)?;
            } else {
                writeln!(out, "{border} w").map_err(|_| LIMIT)?;
                if style == b"/D" {
                    let dash = bs.and_then(|bs| bs.get(b"D")).and_then(|v| self.resolve(v));
                    match dash {
                        None => out.push_str("[3] 0 d\n"),
                        Some((_, Value::Array(values))) => {
                            self.objects
                                .tokens
                                .reserve(values.len().saturating_mul(1024))
                                .ok_or(super::super::WORKING_MEMORY_LIMIT)?;
                            out.push('[');
                            let mut positive = values.is_empty();
                            for (i, value) in values.iter().enumerate() {
                                let number = self
                                    .resolve(value)
                                    .and_then(|(_, v)| v.number())
                                    .filter(|n| n.is_finite() && *n >= 0.)
                                    .ok_or("Invalid form border dash")?;
                                positive |= number > 0.;
                                if i != 0 {
                                    out.push(' ');
                                }
                                write!(out, "{number}").map_err(|_| LIMIT)?;
                                if out.len() > self.remaining {
                                    return Err(LIMIT.into());
                                }
                            }
                            if !positive {
                                return Err("Invalid form border dash".into());
                            }
                            out.push_str("] 0 d\n");
                        }
                        _ => return Err("Invalid form border dash".into()),
                    }
                }
                let half = border / 2.;
                if style == b"/U" {
                    writeln!(out, "0 {half} m {w} {half} l S").map_err(|_| LIMIT)?;
                } else {
                    writeln!(
                        out,
                        "{half} {half} {} {} re S",
                        (w - border).max(0.),
                        (h - border).max(0.)
                    )
                    .map_err(|_| LIMIT)?;
                }
            }
            out.push_str("Q\n");
            if out.len() > self.remaining {
                return Err(LIMIT.into());
            }
        }
        Ok(out)
    }
}
