use crate::commands::archive::pdf_reader::Tokens;
// PDFtk accepts FDF, XFDF, a field report, or simple name=value lines.
use super::{Cursor, Value, pdf_fields::text};
use std::{
    collections::{BTreeMap, BTreeSet},
    rc::Rc,
};

pub(super) enum Input {
    Text(String),
    RichText { value: String, rich: String },
    Values(Vec<String>),
    Check(bool),
}
impl Input {
    fn state(s: String) -> Self {
        match s.as_str() {
            "Yes" | "On" => Self::Check(true),
            "Off" => Self::Check(false),
            _ => Self::Text(s),
        }
    }
}
pub(super) fn parse(bytes: &[u8], limit: usize) -> Result<Vec<(String, Input)>, String> {
    if bytes.starts_with(&[0, 0]) || bytes.get(2..4) == Some(&[0, 0]) {
        return Err("Unsupported XFDF encoding: UTF-32".into());
    }
    let little = bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[b'<', 0]);
    let big = bytes.starts_with(&[0xfe, 0xff]) || bytes.starts_with(&[0, b'<']);
    let text = if little || big {
        let bytes = bytes
            .strip_prefix(&[0xff, 0xfe])
            .or_else(|| bytes.strip_prefix(&[0xfe, 0xff]))
            .unwrap_or(bytes);
        if bytes.len() % 2 != 0 {
            return Err("Invalid UTF-16 XFDF input".into());
        }
        let mut decoded = String::new();
        for ch in char::decode_utf16(bytes.as_chunks::<2>().0.iter().map(|pair| {
            if little {
                u16::from_le_bytes([pair[0], pair[1]])
            } else {
                u16::from_be_bytes([pair[0], pair[1]])
            }
        })) {
            decoded.push(ch.map_err(|_| "Invalid UTF-16 XFDF input")?);
        }
        std::borrow::Cow::Owned(decoded)
    } else {
        String::from_utf8_lossy(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes))
    };
    let mut order = BTreeMap::<String, usize>::new();
    let mut values = Vec::<(String, Input)>::new();
    let mut budget = limit;
    let mut put = |name: &str, v: Input, append: bool| -> Result<(), String> {
        budget = budget
            .checked_sub(name.len() + 1)
            .ok_or("PDF form data limit exceeded")?;
        if let Some(&i) = order.get(name) {
            if append
                && let (Input::Text(a), Input::Text(b)) = (&mut values[i].1, &v)
                && !a.is_empty()
            {
                a.push(',');
                a.push_str(b);
            } else if append && let (Input::Values(a), Input::Values(b)) = (&mut values[i].1, &v) {
                a.extend(b.iter().cloned());
            } else {
                values[i].1 = v;
            }
        } else {
            order.insert(name.into(), values.len());
            values.push((name.into(), v));
        }
        Ok(())
    };
    let start = text.trim_start();
    if start.starts_with("%FDF-") || text.contains("/FDF") && text.contains("/Fields") {
        fdf(bytes, &mut put)?;
    } else if start.starts_with("<?xml") || start.starts_with("<xfdf") || text.contains("<fields") {
        let mut rest = text.as_ref();
        let mut parents = Vec::new();
        let mut field = String::new();
        let mut has_value = false;
        let mut depth = 0usize;
        let mut value: Option<(usize, String)> = None;
        while let Some((chars, tag)) = rest.split_once('<') {
            if let Some((_, value)) = &mut value {
                value.push_str(&entities(chars)?);
            }
            let delimiter = if tag.starts_with("!--") {
                Some("-->")
            } else if tag.starts_with("![CDATA[") {
                Some("]]>")
            } else if tag.starts_with('?') {
                Some("?>")
            } else {
                None
            };
            if let Some(delimiter) = delimiter {
                let (content, tail) = tag.split_once(delimiter).ok_or(
                    "Failed to open form data file: incomplete XFDF document. No output created.",
                )?;
                if let Some(declaration) = content.strip_prefix("?xml")
                    && declaration.starts_with(char::is_whitespace)
                    && let Some((_, assignment)) = declaration.split_once("encoding")
                    && let Some(quoted) = assignment.trim_start().strip_prefix('=')
                {
                    let quoted = quoted.trim_start();
                    if let Some(quote) = quoted.chars().next()
                        && matches!(quote, '\'' | '"')
                        && let Some((encoding, _)) = quoted[1..].split_once(quote)
                        && !["utf-8", "utf-16", "utf-16le", "utf-16be"]
                            .iter()
                            .any(|s| encoding.eq_ignore_ascii_case(s))
                    {
                        return Err(format!("Unsupported XFDF encoding: {encoding}"));
                    }
                }
                if let Some(chars) = content.strip_prefix("![CDATA[")
                    && let Some((_, value)) = &mut value
                {
                    value.push_str(chars);
                }
                rest = tail;
                continue;
            }
            let mut quote = None;
            let end = tag
                .char_indices()
                .find_map(|(index, ch)| {
                    if let Some(delimiter) = quote {
                        if ch == delimiter {
                            quote = None;
                        }
                    } else if matches!(ch, '\'' | '"') {
                        quote = Some(ch);
                    } else if ch == '>' {
                        return Some(index);
                    }
                    None
                })
                .ok_or(
                    "Failed to open form data file: incomplete XFDF document. No output created.",
                )?;
            rest = &tag[end + 1..];
            let tag = tag[..end].trim();
            if tag.starts_with('!') {
                continue;
            }
            if let Some(end) = tag.strip_prefix('/') {
                if value.as_ref().is_some_and(|(start, _)| *start == depth) {
                    let (_, value) = value.take().unwrap();
                    if end.trim().eq_ignore_ascii_case("value") && !field.is_empty() {
                        put(
                            &field,
                            Input::Values(if value.is_empty() {
                                vec![]
                            } else {
                                vec![value]
                            }),
                            has_value,
                        )?;
                        has_value = true;
                    }
                }
                depth = depth.saturating_sub(1);
                if end.trim().eq_ignore_ascii_case("field")
                    && let Some((len, previous_has_value)) = parents.pop()
                {
                    field.truncate(len);
                    has_value = previous_has_value;
                }
                continue;
            }
            if tag.ends_with('/') {
                if tag
                    .trim_end_matches('/')
                    .trim()
                    .eq_ignore_ascii_case("value")
                    && !field.is_empty()
                {
                    put(&field, Input::Values(vec![]), has_value)?;
                    has_value = true;
                }
                continue;
            }
            // PDFtk tolerates mismatched tag names; require complete boundaries only.
            depth += 1;
            let kind = tag.split([' ', '\t', '\r', '\n']).next().unwrap();
            if kind.eq_ignore_ascii_case("field") {
                parents.push((field.len(), has_value));
                has_value = false;
                if let Some(name) = xfdf_field_name(&tag[kind.len()..])
                    && !name.is_empty()
                {
                    if !field.is_empty() {
                        field.push('.');
                    }
                    field.push_str(&entities(name)?);
                }
            } else if kind.eq_ignore_ascii_case("value") && !parents.is_empty() && value.is_none() {
                value = Some((depth, String::new()));
            }
        }
        if depth != 0 {
            return Err(
                "Failed to open form data file: incomplete XFDF document. No output created."
                    .into(),
            );
        }
    } else if text.contains("FieldName:") {
        let mut name = String::new();
        let mut kind = "";
        for line in text.lines().map(str::trim) {
            if line == "---" {
                name.clear();
                kind = "";
            } else if let Some(v) = line.strip_prefix("FieldType:") {
                kind = v.trim();
            } else if let Some(v) = line.strip_prefix("FieldName:") {
                name = entities(v.trim())?;
            } else if let Some(v) = line.strip_prefix("FieldValue:")
                && !name.is_empty()
            {
                let v = entities(v.trim())?;
                put(
                    &name,
                    if v == "false" || kind == "Button" && v.is_empty() {
                        Input::Check(false)
                    } else {
                        Input::state(v)
                    },
                    true,
                )?;
            }
        }
    } else {
        for line in text.lines().map(str::trim).filter(|s| !s.starts_with('#')) {
            if let Some((k, v)) = line.split_once('=').or_else(|| line.split_once(':'))
                && !k.is_empty()
            {
                let value = match v.trim() {
                    "true" => Input::Check(true),
                    "false" => Input::Check(false),
                    s => Input::state(s.into()),
                };
                put(k.trim(), value, false)?;
            }
        }
    }
    Ok(values)
}
fn xfdf_field_name(mut attributes: &str) -> Option<&str> {
    while !attributes.is_empty() {
        attributes = attributes.trim_start_matches([' ', '\t', '\r', '\n']);
        let end = attributes.find([' ', '\t', '\r', '\n', '='])?;
        let name = &attributes[..end];
        attributes = attributes[end..].trim_start_matches([' ', '\t', '\r', '\n']);
        attributes = attributes
            .strip_prefix('=')?
            .trim_start_matches([' ', '\t', '\r', '\n']);
        let quote = attributes.chars().next()?;
        if !matches!(quote, '\'' | '"') {
            return None;
        }
        let (value, tail) = attributes[1..].split_once(quote)?;
        if name == "name" {
            return Some(value);
        }
        attributes = tail;
    }
    None
}

fn entities(mut s: &str) -> Result<String, String> {
    let mut out = String::new();
    while let Some((before, after)) = s.split_once('&') {
        out.push_str(before);
        let end = after.find([';', '&']);
        if let Some(end) = end
            && after.as_bytes()[end] == b';'
        {
            let e = &after[..end];
            let ch = match e {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "apos" => Some('\''),
                "quot" => Some('"'),
                _ if e.starts_with('#') => {
                    let (n, radix) =
                        if let Some(s) = e.strip_prefix("#x").or_else(|| e.strip_prefix("#X")) {
                            (s, 16)
                        } else {
                            (&e[1..], 10)
                        };
                    let digits = n
                        .trim_start()
                        .trim_start_matches('+')
                        .split(|c: char| !c.is_digit(radix))
                        .next()
                        .unwrap();
                    if digits.is_empty() {
                        None
                    } else {
                        Some(
                            u32::from_str_radix(digits, radix)
                                .ok()
                                .and_then(char::from_u32)
                                .ok_or("invalid form data character")?,
                        )
                    }
                }
                _ => None,
            };
            if let Some(c) = ch {
                out.push(c);
                s = &after[end + 1..];
                continue;
            }
        }
        out.push('&');
        s = after;
    }
    out.push_str(s);
    Ok(out)
}
fn fdf(
    bytes: &[u8],
    put: &mut impl FnMut(&str, Input, bool) -> Result<(), String>,
) -> Result<(), String> {
    let mut cur = Cursor(bytes);
    let mut roots = Vec::new();
    let mut trailer = None;
    let mut after_trailer = false;
    let mut tokens = Tokens::new(bytes.len() + 1);
    loop {
        cur.skip();
        if cur.0.is_empty() {
            break;
        }
        let mut next = cur;
        let id = next.object_header();
        if id.is_some() {
            cur = next;
        }
        if let Some(v) = cur.value(0, &mut tokens, false) {
            if after_trailer && v.get(b"Root").is_some() {
                trailer = Some(roots.len());
            }
            after_trailer =
                id.is_none() && matches!(&v, Value::Word(w) if w.as_ref() == b"trailer");
            if id.is_some() || matches!(v, Value::Dict(_)) {
                roots.push((id, v));
            }
        } else if tokens.remaining == 0 {
            return Err("PDF form data limit exceeded".into());
        } else {
            return Err("Failed to open form data file: malformed FDF. No output created.".into());
        }
    }
    // References include their generation; indirect arrays are objects too.
    let objects: BTreeMap<_, _> = roots
        .iter()
        .filter_map(|(id, v)| id.map(|id| (id, v)))
        .collect();
    fn resolve<'a, 'b>(
        v: &'a Value<'b>,
        objects: &BTreeMap<(usize, usize), &'a Value<'b>>,
    ) -> Option<&'a Value<'b>> {
        match v {
            Value::Ref(id) => objects.get(id).copied(),
            _ => Some(v),
        }
    }
    let fields = if let Some(index) = trailer {
        // A declared root is authoritative even if missing, empty or unresolved.
        roots[index]
            .1
            .get(b"Root")
            .and_then(|v| resolve(v, &objects))
            .and_then(|v| v.get(b"FDF"))
            .and_then(|v| resolve(v, &objects))
            .and_then(|v| v.get(b"Fields"))
    } else {
        roots.iter().find_map(|(_, v)| {
            v.get(b"FDF")
                .and_then(|v| resolve(v, &objects))
                .and_then(|v| v.get(b"Fields"))
                .or_else(|| v.get(b"Fields"))
        })
    };
    let structured = trailer.is_some() || fields.is_some();
    let mut children = BTreeSet::new();
    fn mark(v: &Value, children: &mut BTreeSet<(usize, usize)>) {
        match v {
            Value::Dict(d) => {
                for (k, v) in d {
                    if k.as_ref() == b"Kids"
                        && let Value::Array(a) = v
                    {
                        children.extend(a.iter().filter_map(Value::reference));
                    }
                    mark(v, children)
                }
            }
            Value::Array(a) => {
                for v in a {
                    mark(v, children)
                }
            }
            _ => (),
        }
    }
    let mut stack = Vec::new();
    if structured {
        if let Some(v @ Value::Array(_)) = fields.and_then(|v| resolve(v, &objects)) {
            stack.push((v, Rc::new(String::new()), 0));
        }
    } else {
        // Preserve standalone dictionaries when no catalog selects a field graph.
        for (_, v) in &roots {
            mark(v, &mut children);
        }
        for (id, v) in roots.iter().rev() {
            if !id.is_some_and(|id| children.contains(&id)) {
                stack.push((v, Rc::new(String::new()), 0));
            }
        }
    }
    let mut seen = BTreeSet::new();
    while let Some((v, prefix, depth)) = stack.pop() {
        if depth > 64 {
            return Err("PDF form field depth limit exceeded".into());
        }
        match v {
            Value::Ref(id) => {
                if seen.insert(*id)
                    && let Some(v) = objects.get(id)
                {
                    stack.push((v, prefix, depth + 1));
                }
            }
            Value::Array(a) => {
                for child in a.iter().rev() {
                    stack.push((child, prefix.clone(), depth + 1));
                }
            }
            Value::Dict(d) => {
                let mut name = prefix;
                if let Some(part) = v
                    .get(b"T")
                    .and_then(|v| resolve(v, &objects))
                    .and_then(text)
                    .filter(|x| !x.is_empty())
                {
                    if !name.is_empty() {
                        Rc::make_mut(&mut name).push('.');
                    }
                    Rc::make_mut(&mut name).push_str(&part);
                }
                if !name.is_empty()
                    && let Some(value) = v.get(b"V").and_then(|v| resolve(v, &objects))
                {
                    let input = match value {
                        Value::Array(a) => Some(Input::Values(a.iter().filter_map(text).collect())),
                        Value::Word(w) if w.as_ref() == b"true" || w.as_ref() == b"false" => {
                            Some(Input::Check(w.as_ref() == b"true"))
                        }
                        Value::Word(_) if value.number().is_some() => {
                            Some(Input::Text(value.number().unwrap().to_string()))
                        }
                        Value::Word(_) => text(value).map(Input::state),
                        Value::String { .. } => text(value).map(|value| {
                            match v
                                .get(b"RV")
                                .and_then(|v| resolve(v, &objects))
                                .and_then(text)
                            {
                                Some(rich) => Input::RichText { value, rich },
                                None => Input::Values(vec![value]),
                            }
                        }),
                        _ => text(value).map(|s| Input::Values(vec![s])),
                    };
                    if let Some(input) = input {
                        put(&name, input, false)?;
                    }
                }
                for (k, child) in d.iter().rev() {
                    if k.as_ref() == b"Kids"
                        || !structured
                            && (matches!(k.as_ref(), b"FDF" | b"Fields")
                                || matches!(child, Value::Dict(_)))
                    {
                        stack.push((child, name.clone(), depth + 1));
                    }
                }
            }
            _ => (),
        }
    }
    Ok(())
}

#[cfg(test)]
mod encoding_tests {
    use super::*;
    #[test]
    fn duplicate_xfdf_entries() {
        for (first, second, expected) in [
            (
                "<value>FIRST</value>",
                "<value>SECOND</value>",
                vec!["SECOND"],
            ),
            (
                "<value>SECOND</value>",
                "<value>FIRST</value>",
                vec!["FIRST"],
            ),
            (
                "<value>OLD</value>",
                "<value>CA</value><value>A,B</value>",
                vec!["CA", "A,B"],
            ),
            ("<value>OLD</value>", "<value/>", vec![]),
            (
                "<value>OLD</value>",
                "<value></value><value>café &amp; é</value>",
                vec!["café & é"],
            ),
            ("<value>OLD</value>", "", vec!["OLD"]),
        ] {
            let xml = format!(
                "<xfdf><fields><field name=\"parent\"><field name=\"answer\">{first}</field><field name=\"answer\">{second}</field></field></fields></xfdf>"
            );
            let rows = parse(xml.as_bytes(), 4096).unwrap();
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].0, "parent.answer");
            assert!(
                matches!(&rows[0].1, Input::Values(v) if v == &expected),
                "{xml}"
            );
        }
    }
    #[test]
    fn utf16_xfdf() {
        for little in [false, true] {
            for bom in [false, true] {
                let xml = "<?xml version=\"1.0\" encoding=\"UTF-16\"?><xfdf><fields><field name=\"answer\"><value>NEW😀</value></field></fields></xfdf>";
                let mut bytes = Vec::new();
                if bom {
                    bytes.extend(if little { [0xff, 0xfe] } else { [0xfe, 0xff] });
                }
                for unit in xml.encode_utf16() {
                    bytes.extend(if little {
                        unit.to_le_bytes()
                    } else {
                        unit.to_be_bytes()
                    });
                }
                let rows = parse(&bytes, 4096).unwrap();
                assert_eq!(rows.len(), 1);
                assert_eq!(rows[0].0, "answer");
                assert!(matches!(&rows[0].1, Input::Values(v) if v == &["NEW😀"]));
            }
        }
    }
    #[test]
    fn unsupported_xfdf_encoding() {
        assert!(parse(b"<?xml encoding = 'ISO-8859-1'?><xfdf/>", 4096).is_err());
    }
}
