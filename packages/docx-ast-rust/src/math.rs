//! Bounded TeX expressions rendered as editable Office Math.
use super::{xml, yield_now};

/// Write inline or display Office Math. Unsupported TeX fails without emitting
/// a misleading plain-text equation or incomplete package.
pub async fn write(source: &str, display: bool) -> Result<String, String> {
    let mut parser = Parser { rest: source };
    let body = parser.expression(false, 0).await?;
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
impl Parser<'_> {
    fn take(&mut self) -> Option<char> {
        let c = self.rest.chars().next()?;
        self.rest = &self.rest[c.len_utf8()..];
        Some(c)
    }
    async fn expression(&mut self, grouped: bool, depth: usize) -> Result<String, String> {
        if depth > 64 {
            return Err("Math nesting limit exceeded".into());
        }
        let mut out = String::new();
        loop {
            self.rest = self.rest.trim_start();
            if self.rest.is_empty() {
                return if grouped {
                    Err("Unclosed math group".into())
                } else {
                    Ok(out)
                };
            }
            if self.rest.starts_with('}') {
                if !grouped {
                    return Err("Unexpected math group end".into());
                }
                self.take();
                return Ok(out);
            }
            out.push_str(&self.term(depth).await?);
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
            let body = if self.rest.is_empty() || self.rest.starts_with('}') {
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
            '{' => return Box::pin(self.expression(true, depth + 1)).await,
            '}' | '^' | '_' => return Err("Missing math argument".into()),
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
