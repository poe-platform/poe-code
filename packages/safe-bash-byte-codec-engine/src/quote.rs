use std::fmt::Write;

// Keep the command diagnostic profile independent of the host's Unicode version.
use super::printable::BOUNDARIES;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Style {
    Diagnostic,
    Shell,
    Filename,
}

fn units(mut bytes: &[u8], unicode: bool) -> impl Iterator<Item = (&[u8], Option<char>)> {
    std::iter::from_fn(move || {
        let &first = bytes.first()?;
        let width = match first {
            0xc2..=0xdf if unicode => 2,
            0xe0..=0xef if unicode => 3,
            0xf0..=0xf4 if unicode => 4,
            _ => 1,
        };
        let ch = bytes
            .get(..width)
            .and_then(|b| std::str::from_utf8(b).ok())
            .and_then(|s| s.chars().next());
        let (unit, rest) = bytes.split_at(if ch.is_some() { width } else { 1 });
        bytes = rest;
        Some((unit, ch))
    })
}

pub fn quote(bytes: &[u8], style: Style, unicode: bool) -> String {
    let printable = |ch: Option<char>| {
        ch.is_some_and(|c| {
            if c.is_ascii() {
                !c.is_ascii_control()
            } else {
                BOUNDARIES.partition_point(|&start| start <= c as u32) % 2 == 1
            }
        })
    };
    if style == Style::Filename
        && !bytes.is_empty()
        && !matches!(bytes, b"{" | b"}")
        && !matches!(bytes[0], b'#' | b'~')
        && units(bytes, unicode)
            .all(|(_, ch)| printable(ch) && !r#" !"'$&()*:;<=>?[\^`|"#.contains(ch.unwrap()))
    {
        return String::from_utf8(bytes.to_vec()).unwrap();
    }
    let shell = style != Style::Diagnostic;
    let apostrophe = shell && bytes.contains(&39);
    if apostrophe
        && units(bytes, unicode).enumerate().all(|(i, (_, c))| {
            printable(c)
                && !r#"!"$&()*;<=>?[^`|\{}"#.contains(c.unwrap())
                && (i == 0 || !matches!(c, Some('#' | '~')))
        })
    {
        return format!("\"{}\"", std::str::from_utf8(bytes).unwrap());
    }
    let (left, right) = if !shell && unicode {
        ('‘', '’')
    } else {
        ('\'', '\'')
    };
    let mut out = left.to_string();
    let mut escaping = apostrophe
        && units(bytes, unicode)
            .last()
            .is_some_and(|(_, c)| !printable(c));
    for (unit, c) in units(bytes, unicode) {
        if shell && c == Some('\'') {
            out.push_str("'\\''");
            escaping = false;
        } else if !printable(c) {
            if shell && !escaping {
                out.push_str("'$'");
            }
            escaping = true;
            let escape = match unit {
                [7] => "a",
                [8] => "b",
                [9] => "t",
                [10] => "n",
                [11] => "v",
                [12] => "f",
                [13] => "r",
                _ => "",
            };
            if escape.is_empty() {
                for b in unit {
                    write!(out, "\\{b:03o}").unwrap();
                }
            } else {
                out.push('\\');
                out.push_str(escape);
            }
        } else {
            if shell && escaping {
                out.push_str("''");
            }
            escaping = false;
            let c = c.unwrap();
            if !shell && (c == right || c == '\\') {
                out.push('\\');
            }
            out.push(c);
        }
    }
    out.push(right);
    out
}
