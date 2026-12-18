use crate::intl::Collator;
use std::collections::BTreeMap;

#[derive(Default)]
pub(super) struct PatternLocale {
    pub unicode: bool,
    pub collator: Option<Collator>,
    equivalences: Option<Collator>,
}

impl PatternLocale {
    pub fn from_env(env: &BTreeMap<String, String>) -> Self {
        let locale = |category| {
            ["LC_ALL", category, "LANG"]
                .into_iter()
                .find_map(|key| env.get(key).filter(|s| !s.is_empty()))
                .map_or("C", String::as_str)
        };
        let collation = locale("LC_COLLATE");
        let c_collation = matches!(collation, "C" | "POSIX" | "C.UTF-8" | "C.utf8");
        Self {
            unicode: !matches!(locale("LC_CTYPE"), "C" | "POSIX"),
            collator: if c_collation {
                None
            } else {
                Collator::open(
                    &collation.split('.').next().unwrap().replace('_', "-"),
                    false,
                    false,
                )
            },
            equivalences: if c_collation {
                None
            } else {
                Collator::open(
                    &collation.split('.').next().unwrap().replace('_', "-"),
                    false,
                    true,
                )
            },
        }
    }

    pub fn equal(&self, a: char, b: char, nocase: bool) -> bool {
        a == b
            || nocase
                && if self.unicode {
                    a.to_lowercase().eq(b.to_lowercase())
                } else {
                    a.eq_ignore_ascii_case(&b)
                }
    }

    pub fn range(&self, ch: char, lo: char, hi: char, nocase: bool) -> bool {
        let contains = |ch: char| {
            if let Some(collator) = &self.collator {
                // POSIX regex ranges keep the case of alphabetic endpoints.
                if lo.is_lowercase() && hi.is_lowercase() && ch.is_uppercase()
                    || lo.is_uppercase() && hi.is_uppercase() && ch.is_lowercase()
                {
                    return false;
                }
                let value = ch.to_string();
                collator
                    .compare(&lo.to_string(), &value)
                    .is_ok_and(|o| !o.is_gt())
                    && collator
                        .compare(&value, &hi.to_string())
                        .is_ok_and(|o| !o.is_gt())
            } else {
                lo <= ch && ch <= hi
            }
        };
        contains(ch)
            || nocase && (ch.to_lowercase().any(contains) || ch.to_uppercase().any(contains))
    }

    pub fn equivalent(&self, a: char, b: char, nocase: bool) -> bool {
        self.equivalences.as_ref().map_or_else(
            || self.equal(a, b, nocase),
            |collator| {
                collator
                    .compare(&a.to_string(), &b.to_string())
                    .is_ok_and(|order| order.is_eq())
            },
        )
    }

    pub fn class(&self, name: &str, ch: char, nocase: bool) -> Option<bool> {
        let alpha = if self.unicode {
            ch.is_alphabetic()
        } else {
            ch.is_ascii_alphabetic()
        };
        let space = if self.unicode {
            ch.is_whitespace()
        } else {
            ch.is_ascii_whitespace()
        };
        let control = if self.unicode {
            ch.is_control()
        } else {
            ch.is_ascii_control()
        };
        let printable = !control && (self.unicode || ch.is_ascii());
        Some(match name {
            "alnum" => alpha || ch.is_ascii_digit(),
            "alpha" => alpha,
            "blank" => ch == '\t' || space && !matches!(ch, '\n' | '\r' | '\u{b}' | '\u{c}'),
            "cntrl" => control,
            "digit" => ch.is_ascii_digit(),
            "graph" => printable && !space,
            "lower" => {
                (if self.unicode {
                    ch.is_lowercase()
                } else {
                    ch.is_ascii_lowercase()
                }) || nocase && alpha
            }
            "upper" => {
                (if self.unicode {
                    ch.is_uppercase()
                } else {
                    ch.is_ascii_uppercase()
                }) || nocase && alpha
            }
            "print" => printable,
            "punct" => printable && !space && !alpha && !ch.is_ascii_digit(),
            "space" => space,
            "xdigit" => ch.is_ascii_hexdigit(),
            _ => return None,
        })
    }
}
