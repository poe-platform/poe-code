use crate::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use std::fmt::Write;

pub(super) fn select(value: &str) -> Option<&'static str> {
    let styles = [
        "literal",
        "shell",
        "shell-always",
        "shell-escape",
        "shell-escape-always",
        "c",
        "c-maybe",
        "escape",
        "locale",
        "clocale",
    ];
    if let Some(style) = styles.into_iter().find(|style| *style == value) {
        return Some(style);
    }
    let mut matches = styles
        .into_iter()
        .filter(|style| !value.is_empty() && style.starts_with(value));
    match (matches.next(), matches.next()) {
        (Some(style), None) => Some(style),
        _ => None,
    }
}

pub(super) fn units(mut bytes: &[u8], unicode: bool) -> impl Iterator<Item = (&[u8], Option<char>)> + Clone {
    std::iter::from_fn(move || {
        let first = *bytes.first()?;
        let length = match first {
            0xc2..=0xdf if unicode => 2,
            0xe0..=0xef if unicode => 3,
            0xf0..=0xf4 if unicode => 4,
            _ => 1,
        };
        let ch = bytes
            .get(..length)
            .and_then(|unit| std::str::from_utf8(unit).ok())
            .and_then(|s| s.chars().next());
        let (unit, rest) = bytes.split_at(if ch.is_some() { length } else { 1 });
        bytes = rest;
        Some((unit, ch))
    })
}

fn nonprinting(ch: Option<char>) -> bool {
    ch.is_none_or(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
}

fn escape(out: &mut String, bytes: &[u8]) {
    let short = match bytes {
        [7] => Some('a'),
        [8] => Some('b'),
        [9] => Some('t'),
        [10] => Some('n'),
        [11] => Some('v'),
        [12] => Some('f'),
        [13] => Some('r'),
        _ => None,
    };
    if let Some(ch) = short {
        out.push('\\');
        out.push(ch);
    } else {
        for byte in bytes {
            write!(out, "\\{byte:03o}").unwrap();
        }
    }
}

pub(super) fn render(name: &str, style: &str, unicode: bool, hide: bool) -> String {
    if style == "literal" && !hide {
        return name.to_owned();
    }
    let bytes = stream_string_to_bytes(name);
    let units = units(&bytes, unicode);
    let mut out = String::new();
    if style == "literal" {
        out.push_str(name);
    } else if style.starts_with("shell") {
        let escaped = style.starts_with("shell-escape");
        let special = units.clone().any(|(_, ch)| {
            ch.is_some_and(|c| " \t\n\r\"'`$&*;<>?[\\^|=()!".contains(c))
                || escaped && nonprinting(ch)
        });
        if !style.ends_with("always")
            && !bytes.is_empty()
            && !special
            && !matches!(bytes[0], b'#' | b'~')
            && !matches!(bytes.as_slice(), b"{" | b"}")
        {
            out.push_str(name);
        } else if bytes.contains(&b'\'')
            && units.clone().enumerate().all(|(i, (_, ch))| {
                !nonprinting(ch)
                    && ch.is_some_and(|c| {
                        !r#"!"$&()*;<=>?[^`|\{}"#.contains(c) && (i == 0 || !matches!(c, '#' | '~'))
                    })
            })
        {
            write!(out, "\"{name}\"").unwrap();
        } else {
            out.push('\'');
            let mut escaping = escaped
                && bytes.contains(&b'\'')
                && units.clone().last().is_some_and(|(_, ch)| nonprinting(ch));
            for (unit, ch) in units {
                let next = escaped && nonprinting(ch);
                if next != escaping {
                    out.push_str(if next {
                        "'$'"
                    } else if ch == Some('\'') {
                        ""
                    } else {
                        "''"
                    });
                    escaping = next;
                }
                if next {
                    escape(&mut out, unit);
                } else if ch == Some('\'') {
                    out.push_str("'\\''");
                } else {
                    out.push_str(&bytes_to_stream_string(unit));
                }
            }
            out.push('\'');
        }
    } else if style == "c-maybe"
        && !units
            .clone()
            .any(|(_, ch)| ch == Some('"') || nonprinting(ch))
    {
        out.push_str(name);
    } else {
        let (open, close) = match style {
            "escape" => ("", ""),
            "locale" | "clocale" if unicode => ("‘", "’"),
            "locale" => ("'", "'"),
            _ => ("\"", "\""),
        };
        out.push_str(open);
        for (unit, ch) in units {
            if ch == Some('\\')
                || ch.is_some_and(|c| close.starts_with(c))
                || style == "escape" && ch == Some(' ')
            {
                out.push('\\');
                out.push_str(&bytes_to_stream_string(unit));
            } else if nonprinting(ch) {
                escape(&mut out, unit);
            } else {
                out.push_str(&bytes_to_stream_string(unit));
            }
        }
        out.push_str(close);
    }
    if hide {
        let bytes = stream_string_to_bytes(&out);
        out.clear();
        for (unit, ch) in self::units(&bytes, unicode) {
            if nonprinting(ch) {
                out.push('?');
            } else {
                out.push_str(&bytes_to_stream_string(unit));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quoting_preserves_and_escapes_raw_filename_bytes() {
        // GNU 9.4 recorded bytes. MemoryVfs only accepts UTF-8 names, so
        // exercise arbitrary provider bytes directly at the native renderer.
        let name = bytes_to_stream_string(b"raw/\xff");
        for (style, expected) in [
            ("literal", b"raw/\xff".as_slice()),
            ("shell", b"raw/\xff"),
            ("shell-always", b"'raw/\xff'"),
            ("escape", b"raw/\\377"),
            ("c", b"\"raw/\\377\""),
            ("c-maybe", b"\"raw/\\377\""),
            ("shell-escape", b"'raw/'$'\\377'"),
            ("shell-escape-always", b"'raw/'$'\\377'"),
            ("locale", "‘raw/\\377’".as_bytes()),
            ("clocale", "‘raw/\\377’".as_bytes()),
        ] {
            assert_eq!(
                stream_string_to_bytes(&render(&name, style, true, false)),
                expected,
                "{style}"
            );
        }
        assert_eq!(render(&name, "literal", true, true), "raw/?");
    }
}
