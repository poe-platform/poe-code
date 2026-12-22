//! Bounded TeX expressions rendered as editable Office Math.
use super::{xml, yield_now};

/// Write inline or display Office Math. Unsupported TeX fails without emitting
/// a misleading plain-text equation or incomplete package.
pub async fn write(source: &str, display: bool) -> Result<String, String> {
    let mut parser = Parser { rest: source };
    let body = parser.expression(End::Input, 0).await?;
    let math = format!("<m:oMath>{body}</m:oMath>");
    Ok(if display {
        format!("<m:oMathPara>{math}</m:oMathPara>")
    } else {
        math
    })
}

struct Parser<'a> {
    rest: &'a str,
}
#[derive(Clone, Copy, PartialEq)]
enum End {
    Input,
    Group,
    Delimiter,
    Cell,
}
impl Parser<'_> {
    fn take(&mut self) -> Option<char> {
        let c = self.rest.chars().next()?;
        self.rest = &self.rest[c.len_utf8()..];
        Some(c)
    }
    async fn expression(&mut self, end: End, depth: usize) -> Result<String, String> {
        if depth > 64 {
            return Err("Math nesting limit exceeded".into());
        }
        let mut out = String::new();
        loop {
            self.rest = self.rest.trim_start();
            if self.rest.is_empty() {
                return if end == End::Input {
                    Ok(out)
                } else {
                    Err("Unclosed math expression".into())
                };
            }
            if self.rest.starts_with('}') {
                if end != End::Group {
                    return Err("Unexpected math group end".into());
                }
                self.take();
                return Ok(out);
            }
            if end == End::Cell
                && (self.rest.starts_with('&')
                    || self.rest.starts_with("\\\\")
                    || self.command("end"))
                || end == End::Delimiter && self.command("right")
            {
                return Ok(out);
            }
            out.push_str(&self.term(depth).await?);
        }
    }
    fn command(&self, name: &str) -> bool {
        self.rest
            .strip_prefix('\\')
            .and_then(|rest| rest.strip_prefix(name))
            .is_some_and(|rest| !rest.starts_with(|c: char| c.is_ascii_alphabetic()))
    }
    fn delimiter(&mut self) -> Result<String, String> {
        self.rest = self.rest.trim_start();
        let c = self.take().ok_or("Missing math delimiter")?;
        match c {
            '.' => Ok(String::new()),
            '(' | ')' | '[' | ']' | '|' | '‖' | '⟨' | '⟩' | '⌊' | '⌋' | '⌈' | '⌉' => {
                Ok(c.to_string())
            }
            '\\' => {
                for (name, value) in [
                    ("{", "{"),
                    ("}", "}"),
                    ("Vert", "‖"),
                    ("langle", "⟨"),
                    ("rangle", "⟩"),
                    ("lfloor", "⌊"),
                    ("rfloor", "⌋"),
                    ("lceil", "⌈"),
                    ("rceil", "⌉"),
                ] {
                    if let Some(rest) = self.rest.strip_prefix(name)
                        && (!name.starts_with(|c: char| c.is_ascii_alphabetic())
                            || !rest.starts_with(|c: char| c.is_ascii_alphabetic()))
                    {
                        self.rest = rest;
                        return Ok(value.into());
                    }
                }
                Err("Unsupported math delimiter".into())
            }
            _ => Err("Unsupported math delimiter".into()),
        }
    }
    async fn matrix(&mut self, depth: usize) -> Result<String, String> {
        self.rest = self.rest.trim_start();
        self.rest = self
            .rest
            .strip_prefix("{matrix}")
            .ok_or("Unsupported math environment")?;
        let mut out = String::from("<m:m><m:mr>");
        let mut columns = None;
        let mut cells = 0;
        loop {
            yield_now().await;
            let body = Box::pin(self.expression(End::Cell, depth + 1)).await?;
            out.push_str(&format!("<m:e>{body}</m:e>"));
            cells += 1;
            if self.rest.starts_with('&') {
                self.take();
                continue;
            }
            if columns.is_some_and(|columns| columns != cells) {
                return Err("Inconsistent math matrix columns".into());
            }
            columns = Some(cells);
            cells = 0;
            out.push_str("</m:mr>");
            if let Some(rest) = self.rest.strip_prefix("\\\\") {
                self.rest = rest;
                out.push_str("<m:mr>");
            } else {
                self.rest = self
                    .rest
                    .strip_prefix("\\end")
                    .ok_or("Missing math matrix end")?
                    .trim_start();
                self.rest = self
                    .rest
                    .strip_prefix("{matrix}")
                    .ok_or("Mismatched math matrix end")?;
                out.push_str("</m:m>");
                return Ok(out);
            }
        }
    }
    async fn term(&mut self, depth: usize) -> Result<String, String> {
        yield_now().await;
        if depth > 64 {
            return Err("Math nesting limit exceeded".into());
        }
        self.rest = self.rest.trim_start();
        let nary = [("\\sum", "∑"), ("\\prod", "∏"), ("\\int", "∫")]
            .into_iter()
            .find(|(name, _)| {
                self.rest
                    .strip_prefix(name)
                    .is_some_and(|rest| !rest.starts_with(|c: char| c.is_ascii_alphabetic()))
            });
        let base = if let Some((name, _)) = nary {
            self.rest = &self.rest[name.len()..];
            String::new()
        } else {
            self.atom(depth).await?
        };
        let mut sub = None;
        let mut sup = None;
        loop {
            self.rest = self.rest.trim_start();
            let slot = if self.rest.starts_with('_') {
                &mut sub
            } else if self.rest.starts_with('^') {
                &mut sup
            } else {
                break;
            };
            if slot.is_some() {
                return Err("Duplicate math script".into());
            }
            self.take();
            *slot = Some(self.atom(depth + 1).await?);
        }
        if let Some((_, symbol)) = nary {
            let body = if self.rest.is_empty()
                || self.rest.starts_with('}')
                || self.rest.starts_with('&')
                || self.rest.starts_with("\\\\")
                || self.command("end")
                || self.command("right")
            {
                String::new()
            } else {
                Box::pin(self.term(depth + 1)).await?
            };
            let hide_sub = if sub.is_none() {
                "<m:subHide m:val=\"1\"/>"
            } else {
                ""
            };
            let hide_sup = if sup.is_none() {
                "<m:supHide m:val=\"1\"/>"
            } else {
                ""
            };
            return Ok(format!(
                "<m:nary><m:naryPr><m:chr m:val=\"{symbol}\"/>{hide_sub}{hide_sup}</m:naryPr><m:sub>{}</m:sub><m:sup>{}</m:sup><m:e>{body}</m:e></m:nary>",
                sub.unwrap_or_default(),
                sup.unwrap_or_default()
            ));
        }
        Ok(match (sub, sup) {
            (None, None) => base,
            (Some(sub), None) => format!("<m:sSub><m:e>{base}</m:e><m:sub>{sub}</m:sub></m:sSub>"),
            (None, Some(sup)) => format!("<m:sSup><m:e>{base}</m:e><m:sup>{sup}</m:sup></m:sSup>"),
            (Some(sub), Some(sup)) => format!(
                "<m:sSubSup><m:e>{base}</m:e><m:sub>{sub}</m:sub><m:sup>{sup}</m:sup></m:sSubSup>"
            ),
        })
    }
    async fn atom(&mut self, depth: usize) -> Result<String, String> {
        if depth > 64 {
            return Err("Math nesting limit exceeded".into());
        }
        self.rest = self.rest.trim_start();
        let c = self.take().ok_or("Missing math argument")?;
        let text = match c {
            '{' => return Box::pin(self.expression(End::Group, depth + 1)).await,
            '}' | '^' | '_' | '&' => return Err("Missing math argument".into()),
            '\\' => {
                let end = self
                    .rest
                    .find(|c: char| !c.is_ascii_alphabetic())
                    .unwrap_or(self.rest.len());
                if end == 0 {
                    match self.take().ok_or("Missing math command")? {
                        c @ ('{' | '}' | '$' | '%' | '&' | '_' | '#') => c.to_string(),
                        ',' | ';' | ' ' | '!' => return Ok(String::new()),
                        c => return Err(format!("Unsupported math command: \\{c}")),
                    }
                } else {
                    let command = &self.rest[..end];
                    self.rest = &self.rest[end..];
                    match command {
                        "begin" => return self.matrix(depth).await,
                        "left" => {
                            let open = self.delimiter()?;
                            let body = Box::pin(self.expression(End::Delimiter, depth + 1)).await?;
                            self.rest = self.rest.strip_prefix("\\right").ok_or("Missing right math delimiter")?;
                            let close = self.delimiter()?;
                            return Ok(format!("<m:d><m:dPr><m:begChr m:val=\"{}\"/><m:endChr m:val=\"{}\"/></m:dPr><m:e>{body}</m:e></m:d>", xml(&open).await, xml(&close).await));
                        }
                        "frac" => {
                            let num = Box::pin(self.atom(depth + 1)).await?;
                            let den = Box::pin(self.atom(depth + 1)).await?;
                            return Ok(format!("<m:f><m:num>{num}</m:num><m:den>{den}</m:den></m:f>"));
                        }
                        "sqrt" => {
                            let body = Box::pin(self.atom(depth + 1)).await?;
                            return Ok(format!("<m:rad><m:radPr><m:degHide m:val=\"1\"/></m:radPr><m:deg/><m:e>{body}</m:e></m:rad>"));
                        }
                        "alpha" => "α", "beta" => "β", "gamma" => "γ", "delta" => "δ",
                        "theta" => "θ", "lambda" => "λ", "mu" => "μ", "pi" => "π", "sigma" => "σ",
                        "phi" => "φ", "omega" => "ω", "infty" => "∞", "times" => "×", "cdot" => "⋅",
                        "pm" => "±", "le" | "leq" => "≤", "ge" | "geq" => "≥", "ne" | "neq" => "≠",
                        _ => return Err(format!("Unsupported math command: \\{command}")),
                    }.into()
                }
            }
            _ => c.to_string(),
        };
        Ok(format!("<m:r><m:t>{}</m:t></m:r>", xml(&text).await))
    }
}
