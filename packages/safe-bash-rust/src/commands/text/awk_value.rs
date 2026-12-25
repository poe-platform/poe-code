use super::format_awk_printf;
use safe_bash_command_awk::parse_number;
use std::cmp::Ordering;

#[derive(Clone, Debug, Default)]
pub(super) enum Scalar {
    #[default]
    Untyped,
    Unset,
    Number(f64),
    Text(String),
    NumericText(String, f64),
}

impl Scalar {
    pub(super) fn input(s: String) -> Self {
        if let (number, true) = parse_number(&s) {
            return Self::NumericText(s, number);
        }
        Self::Text(s)
    }

    pub(super) fn number(&self) -> f64 {
        match self {
            Self::Untyped | Self::Unset => 0.0,
            Self::Number(n) | Self::NumericText(_, n) => *n,
            Self::Text(s) => parse_number(s).0,
        }
    }

    pub(super) fn truth(&self) -> bool {
        match self {
            Self::Text(s) => !s.is_empty(),
            _ => self.number() != 0.0,
        }
    }

    pub(super) fn text(&self, fmt: Option<&str>) -> Result<String, (i32, &'static str)> {
        match self {
            Self::Untyped | Self::Unset => Ok(String::new()),
            Self::Text(s) | Self::NumericText(s, _) => Ok(s.clone()),
            Self::Number(n) if !n.is_finite() => {
                format_awk_printf("%g", std::slice::from_ref(self), None)
            }
            Self::Number(n) if fmt.is_none() || n.fract() == 0.0 => {
                if *n == 0.0 {
                    Ok("0".into())
                } else if n.abs() < 1e15 && n.fract() == 0.0 {
                    Ok((*n as i64).to_string())
                } else if n.fract() == 0.0 {
                    format_awk_printf("%d", std::slice::from_ref(self), None)
                } else {
                    Ok(mcp_protocol_rust::numbers::format(*n))
                }
            }
            Self::Number(_) => format_awk_printf(fmt.unwrap(), std::slice::from_ref(self), None),
        }
    }

    pub(super) fn compare(
        &self,
        other: &Self,
        fmt: &str,
        ignore_case: bool,
    ) -> Result<Option<Ordering>, (i32, &'static str)> {
        if matches!(self, Self::Text(_)) || matches!(other, Self::Text(_)) {
            let mut left = self.text(Some(fmt))?;
            let mut right = other.text(Some(fmt))?;
            if ignore_case {
                // C-locale folding reuses the comparison buffers and leaves stored values intact.
                left.make_ascii_lowercase();
                right.make_ascii_lowercase();
            }
            Ok(Some(left.cmp(&right)))
        } else {
            Ok(self.number().partial_cmp(&other.number()))
        }
    }
}
