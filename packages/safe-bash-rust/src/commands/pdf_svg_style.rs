//! Resolve SVG author styles before sharing the tree with paint and clip readers.
use super::*;
use crate::commands::structured::{CssComb, consume_css_identifier, parse_css_selector_list};
use std::collections::BTreeSet;

type Declarations = Vec<(String, String, bool)>;
struct Rule {
    selector: Vec<(CssComb, Vec<(char, String)>)>,
    specificity: [usize; 3],
    declarations: Declarations,
}

fn charge(work: &mut usize, count: usize) -> Result<(), String> {
    *work = work.checked_sub(count).ok_or("SVG styles exceed limit")?;
    Ok(())
}
// Comments and delimiters inside strings/functions are not declarations.
fn clean(source: &str) -> Result<String, String> {
    let mut out = String::new();
    let mut at = 0;
    let mut quote = None;
    while at < source.len() {
        let c = source[at..].chars().next().unwrap();
        if c == '\\' {
            out.push(c);
            at += 1;
            if let Some(next) = source[at..].chars().next() {
                out.push(next);
                at += next.len_utf8();
            }
            continue;
        }
        if quote == Some(c) {
            quote = None;
        } else if quote.is_none() && matches!(c, '\'' | '"') {
            quote = Some(c);
        } else if quote.is_none() && source[at..].starts_with("/*") {
            let end = source[at + 2..]
                .find("*/")
                .ok_or("Unclosed SVG CSS comment")?;
            out.push(' ');
            at += end + 4;
            continue;
        }
        out.push(c);
        at += c.len_utf8();
    }
    if quote.is_some() {
        return Err("Unclosed SVG CSS string".into());
    }
    Ok(out)
}
fn delimiter(source: &str, wanted: char) -> Result<Option<usize>, String> {
    let mut depth = 0usize;
    let mut quote = None;
    let mut escape = false;
    for (at, c) in source.char_indices() {
        if escape {
            escape = false;
            continue;
        }
        if c == '\\' {
            escape = true;
            continue;
        }
        if quote == Some(c) {
            quote = None;
            continue;
        }
        if quote.is_some() {
            continue;
        }
        if matches!(c, '\'' | '"') {
            quote = Some(c);
            continue;
        }
        if depth == 0 && c == wanted {
            return Ok(Some(at));
        }
        if matches!(c, '(' | '{') {
            depth += 1;
        }
        if matches!(c, ')' | '}') {
            depth = depth.checked_sub(1).ok_or("Unbalanced SVG CSS function")?;
        }
    }
    if depth != 0 || quote.is_some() {
        return Err("Unbalanced SVG CSS value".into());
    }
    Ok(None)
}
fn font_shorthand(value: &str) -> Result<Vec<(&'static str, String)>, String> {
    let mut result = vec![
        ("font-style", "normal".into()),
        ("font-weight", "normal".into()),
    ];
    let mut consumed = 0;
    for token in value.split_whitespace() {
        let start = value[consumed..].find(token).unwrap() + consumed;
        consumed = start + token.len();
        if token
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_digit() || c == '.')
            && (token.contains(['p', 'e', '%']) || token == "0")
        {
            let size = token.split('/').next().unwrap();
            result.push(("font-size", size.into()));
            let family = value[consumed..].trim();
            if family.is_empty() {
                break;
            }
            result.push(("font-family", family.into()));
            return Ok(result);
        }
        match token {
            "normal" => {}
            "italic" | "oblique" => result[0].1 = token.into(),
            "bold" | "100" | "200" | "300" | "400" | "500" | "600" | "700" | "800" | "900" => {
                result[1].1 = token.into()
            }
            _ => return Err("Unsupported SVG CSS font shorthand".into()),
        }
    }
    Err("Invalid SVG CSS font shorthand".into())
}
fn decoration_shorthand(value: &str) -> Result<Vec<(&'static str, String)>, String> {
    let mut lines = Vec::new();
    let mut style = "solid".to_owned();
    let mut color = "currentColor".to_owned();
    if matches!(value, "inherit" | "initial" | "unset") {
        return Ok([
            "text-decoration-line",
            "text-decoration-style",
            "text-decoration-color",
        ]
        .map(|key| (key, value.to_owned()))
        .to_vec());
    }
    let mut rest = value.trim();
    while !rest.is_empty() {
        let end = delimiter(rest, ' ')?.unwrap_or(rest.len());
        let token = &rest[..end];
        rest = rest.get(end + 1..).unwrap_or("").trim_start();
        match token {
            "none" | "underline" | "overline" | "line-through" => lines.push(token.to_owned()),
            "solid" | "double" | "dotted" | "dashed" | "wavy" => style = token.into(),
            _ if token.eq_ignore_ascii_case("currentColor") || parse_color(token).is_ok() => {
                color = token.into()
            }
            _ => return Err("Unsupported SVG text decoration shorthand".into()),
        }
    }
    Ok(vec![
        (
            "text-decoration-line",
            if lines.is_empty() {
                "none".into()
            } else {
                lines.join(" ")
            },
        ),
        ("text-decoration-style", style),
        ("text-decoration-color", color),
    ])
}
fn declarations(source: &str) -> Result<Declarations, String> {
    let source = clean(source)?;
    let mut remaining = source.as_str();
    let mut result = Vec::new();
    while !remaining.is_empty() {
        let end = delimiter(remaining, ';')?.unwrap_or(remaining.len());
        let declaration = remaining[..end].trim();
        remaining = remaining.get(end + 1..).unwrap_or("");
        if declaration.is_empty() {
            continue;
        }
        let at = delimiter(declaration, ':')?.ok_or("Invalid SVG CSS declaration")?;
        let name = declaration[..at].trim();
        let name = if name.starts_with("--") {
            name.to_owned()
        } else {
            name.to_ascii_lowercase()
        };
        let mut value = declaration[at + 1..].trim();
        let important = if let Some(at) = delimiter(value, '!')? {
            if !value[at + 1..].trim().eq_ignore_ascii_case("important") {
                return Err("Invalid SVG CSS priority".into());
            }
            value = value[..at].trim_end();
            true
        } else {
            false
        };
        if name == "font" {
            for (key, value) in font_shorthand(value)? {
                result.push((key.into(), value, important));
            }
        } else if name == "text-decoration" {
            for (key, value) in decoration_shorthand(value)? {
                result.push((key.into(), value, important));
            }
        } else if presentation(&name) || name.starts_with("--") {
            result.push((name, value.to_owned(), important));
        }
    }
    Ok(result)
}
// Export uses print media with the default light palette, independent of the host.
fn media(source: &str) -> Result<bool, String> {
    let mut matched = false;
    for query in source.split(',') {
        let query = query.trim().to_ascii_lowercase();
        let words: Vec<_> = query.split_whitespace().collect();
        matched |= match words.as_slice() {
            [] | ["all"] | ["print"] => true,
            ["screen"] | ["not", "all"] | ["not", "print"] => false,
            ["not", "screen"] => true,
            _ => {
                let (name, value) = query
                    .strip_prefix('(')
                    .and_then(|q| q.strip_suffix(')'))
                    .and_then(|q| q.split_once(':'))
                    .ok_or("Unsupported SVG stylesheet media")?;
                match (name.trim(), value.trim()) {
                    ("prefers-color-scheme", "light") => true,
                    ("prefers-color-scheme", "dark") => false,
                    _ => return Err("Unsupported SVG stylesheet media".into()),
                }
            }
        };
    }
    Ok(matched)
}
fn stylesheet(
    source: &str,
    out: &mut Vec<Rule>,
    work: &mut usize,
    depth: usize,
) -> Result<(), String> {
    if depth > 32 {
        return Err("SVG stylesheet nesting exceeds limit".into());
    }
    charge(work, source.len())?;
    let mut rest = source;
    while !rest.trim().is_empty() {
        rest = rest.trim_start();
        let start = delimiter(rest, '{')?.ok_or("Invalid SVG stylesheet")?;
        let end = delimiter(&rest[start + 1..], '}')?.ok_or("Unclosed SVG CSS rule")? + start + 1;
        let header = rest[..start].trim();
        if header.starts_with('@') {
            if !header
                .get(..6)
                .is_some_and(|name| name.eq_ignore_ascii_case("@media"))
                || !header[6..].starts_with(|c: char| c.is_ascii_whitespace() || c == '(')
            {
                return Err("Unsupported SVG CSS at-rule".into());
            }
            if media(header[6..].trim())? {
                stylesheet(&rest[start + 1..end], out, work, depth + 1)?;
            }
            rest = &rest[end + 1..];
            continue;
        }
        let decls = declarations(&rest[start + 1..end])?;
        for steps in parse_css_selector_list(&rest[..start]) {
            if steps.is_empty() {
                return Err("Invalid SVG CSS selector".into());
            }
            let mut selector = Vec::new();
            let mut specificity = [0; 3];
            for (comb, compound) in steps {
                if !matches!(comb, CssComb::Child | CssComb::Descendant) {
                    return Err("Unsupported SVG CSS selector combinator".into());
                }
                let mut parts = Vec::new();
                let mut at = 0;
                while at < compound.len() {
                    let c = compound[at..].chars().next().unwrap();
                    let kind = match c {
                        '.' | '#' => {
                            at += 1;
                            c
                        }
                        '*' if at == 0 => {
                            at += 1;
                            continue;
                        }
                        ':' | '[' => return Err("Unsupported SVG CSS selector".into()),
                        _ if at == 0 => 't',
                        _ => return Err("Invalid SVG CSS selector".into()),
                    };
                    let name = consume_css_identifier(&compound, &mut at);
                    if name.is_empty() || name.contains(['|', '*', '>', '+', '~']) {
                        return Err("Unsupported SVG CSS selector".into());
                    }
                    specificity[match kind {
                        '#' => 0,
                        '.' => 1,
                        _ => 2,
                    }] += 1;
                    parts.push((kind, name));
                }
                selector.push((comb, parts));
            }
            charge(work, 128 + rest[..start].len() + rest[start + 1..end].len())?;
            out.push(Rule {
                selector,
                specificity,
                declarations: decls.clone(),
            });
        }
        rest = &rest[end + 1..];
    }
    Ok(())
}
fn rules(node: &SvgEl, out: &mut Vec<Rule>, work: &mut usize) -> Result<(), String> {
    if node.name.rsplit(':').next() == Some("style") {
        if node.get_attr("type").is_some_and(|v| v != "text/css") {
            return Ok(());
        }
        if !media(node.get_attr("media").unwrap_or("all"))? {
            return Ok(());
        }
        let mut source = String::new();
        for child in &node.children {
            if let SvgChild::Text(s) = child {
                source.push_str(&xml_unescape_str(s));
            }
        }
        charge(work, source.len())?;
        let source = clean(&source)?;
        stylesheet(&source, out, work, 0)?;
    }
    for child in &node.children {
        if let SvgChild::El(child) = child {
            rules(child, out, work)?;
        }
    }
    Ok(())
}
fn matches(
    rule: &[(CssComb, Vec<(char, String)>)],
    path: &[(String, BTreeMap<String, String>)],
    work: &mut usize,
) -> Result<bool, String> {
    charge(work, 32)?;
    let Some((comb, parts)) = rule.last() else {
        return Ok(false);
    };
    let Some((tag, attrs)) = path.last() else {
        return Ok(false);
    };
    if !parts.iter().all(|(kind, name)| match kind {
        't' => tag == name,
        '#' => attrs.get("id") == Some(name),
        '.' => attrs
            .get("class")
            .is_some_and(|v| v.split_whitespace().any(|c| c == name)),
        _ => false,
    }) {
        return Ok(false);
    }
    if rule.len() == 1 {
        return Ok(true);
    }
    let previous = &rule[..rule.len() - 1];
    if *comb == CssComb::Child {
        matches(previous, &path[..path.len() - 1], work)
    } else {
        for end in (1..path.len()).rev() {
            if matches(previous, &path[..end], work)? {
                return Ok(true);
            }
        }
        Ok(false)
    }
}
// Visit all var() references, including fallbacks, when finding dependency cycles.
fn vars(source: &str) -> Result<Vec<(usize, usize, &str, Option<&str>)>, String> {
    let mut result = Vec::new();
    let mut at = 0;
    let mut quote = None;
    while at < source.len() {
        let c = source[at..].chars().next().unwrap();
        if c == '\\' {
            at += 1;
            if let Some(c) = source[at..].chars().next() {
                at += c.len_utf8();
            }
            continue;
        }
        if quote == Some(c) {
            quote = None;
        } else if quote.is_none() && matches!(c, '\'' | '"') {
            quote = Some(c);
        }
        if quote.is_none() && source[at..].starts_with("var(") {
            let start = at;
            let inside = at + 4;
            let end =
                delimiter(&source[inside..], ')')?.ok_or("Unclosed SVG CSS variable")? + inside;
            let body = &source[inside..end];
            let comma = delimiter(body, ',')?;
            let name = body[..comma.unwrap_or(body.len())].trim();
            if !name.starts_with("--") || name.len() == 2 {
                return Err("Invalid SVG CSS variable name".into());
            }
            result.push((start, end + 1, name, comma.map(|i| &body[i + 1..])));
            at = end + 1;
        } else {
            at += c.len_utf8();
        }
    }
    Ok(result)
}
fn cycle(
    name: &str,
    raw: &BTreeMap<String, String>,
    path: &mut Vec<String>,
    done: &mut BTreeSet<String>,
    invalid: &mut BTreeSet<String>,
    work: &mut usize,
) -> Result<(), String> {
    charge(work, 32 + name.len())?;
    if let Some(at) = path.iter().position(|v| v == name) {
        invalid.extend(path[at..].iter().cloned());
        return Ok(());
    }
    if done.contains(name) || !raw.contains_key(name) {
        return Ok(());
    }
    if path.len() > 64 {
        return Err("SVG CSS variable nesting exceeds limit".into());
    }
    path.push(name.into());
    let mut pending = vec![raw[name].as_str()];
    while let Some(value) = pending.pop() {
        charge(work, value.len())?;
        for (_, _, dep, fallback) in vars(value)? {
            cycle(dep, raw, path, done, invalid, work)?;
            if let Some(fallback) = fallback {
                pending.push(fallback);
            }
        }
    }
    path.pop();
    done.insert(name.into());
    Ok(())
}
fn substitute(
    source: &str,
    lookup: &mut impl FnMut(&str, &mut usize) -> Result<Option<String>, String>,
    work: &mut usize,
    depth: usize,
) -> Result<Option<String>, String> {
    if depth > 64 {
        return Err("SVG CSS variable nesting exceeds limit".into());
    }
    charge(work, source.len())?;
    let mut out = String::new();
    let mut at = 0;
    for (start, end, name, fallback) in vars(source)? {
        let value = if let Some(value) = lookup(name, work)? {
            Some(value)
        } else if let Some(fallback) = fallback {
            substitute(fallback, lookup, work, depth + 1)?
        } else {
            None
        };
        let Some(value) = value else {
            return Ok(None);
        };
        charge(work, value.len())?;
        out.push_str(&source[at..start]);
        out.push_str(&value);
        at = end;
    }
    out.push_str(&source[at..]);
    Ok(Some(out))
}
fn custom(
    name: &str,
    raw: &BTreeMap<String, String>,
    computed: &mut BTreeMap<String, Option<String>>,
    invalid: &BTreeSet<String>,
    work: &mut usize,
) -> Result<Option<String>, String> {
    if let Some(value) = computed.get(name) {
        return Ok(value.clone());
    }
    if invalid.contains(name) {
        computed.insert(name.into(), None);
        return Ok(None);
    }
    let Some(value) = raw.get(name) else {
        return Ok(None);
    };
    let value = substitute(
        value,
        &mut |key, work| custom(key, raw, computed, invalid, work),
        work,
        0,
    )?;
    computed.insert(name.into(), value.clone());
    Ok(value)
}
fn presentation(key: &str) -> bool {
    inherited(key)
        || matches!(
            key,
            "x" | "y"
                | "x1"
                | "x2"
                | "y1"
                | "y2"
                | "cx"
                | "cy"
                | "r"
                | "rx"
                | "ry"
                | "width"
                | "height"
                | "display"
                | "overflow"
                | "opacity"
                | "transform"
                | "clip-path"
                | "mask"
                | "filter"
                | "marker-start"
                | "marker-mid"
                | "marker-end"
                | "text-decoration"
                | "text-decoration-line"
                | "text-decoration-style"
                | "text-decoration-color"
                | "font-variant"
                | "font-stretch"
                | "white-space"
                | "color-scheme"
                | "mask-type"
                | "color-interpolation"
                | "color-interpolation-filters"
                | "flood-color"
                | "flood-opacity"
                | "stop-color"
                | "stop-opacity"
        )
}
pub(super) fn inherited(key: &str) -> bool {
    matches!(
        key,
        "color"
            | "color-interpolation"
            | "color-interpolation-filters"
            | "fill"
            | "stroke"
            | "stroke-width"
            | "fill-rule"
            | "clip-rule"
            | "visibility"
            | "font-size"
            | "font-family"
            | "font-weight"
            | "font-style"
            | "text-anchor"
            | "direction"
            | "unicode-bidi"
            | "stroke-dasharray"
            | "stroke-dashoffset"
            | "stroke-linecap"
            | "stroke-linejoin"
            | "stroke-miterlimit"
            | "fill-opacity"
            | "stroke-opacity"
            | "word-spacing"
            | "letter-spacing"
    )
}
fn initial(key: &str) -> Option<&'static str> {
    match key {
        "text-decoration" | "text-decoration-line" => Some("none"),
        "text-decoration-style" => Some("solid"),
        "text-decoration-color" => Some("currentColor"),
        "color" | "fill" | "stop-color" => Some("black"),
        "color-interpolation" => Some("sRGB"),
        "stroke" => Some("none"),
        "font-size" => Some("16"),
        "font-family" => Some("serif"),
        "font-weight" | "font-style" => Some("normal"),
        "visibility" => Some("visible"),
        "text-anchor" => Some("start"),
        "stroke-width" => Some("1"),
        "stroke-dasharray" => Some("none"),
        "stroke-dashoffset" => Some("0"),
        "stroke-linecap" => Some("butt"),
        "stroke-linejoin" => Some("miter"),
        "stroke-miterlimit" => Some("4"),
        "direction" => Some("ltr"),
        "unicode-bidi" | "word-spacing" | "letter-spacing" => Some("normal"),
        "fill-rule" | "clip-rule" => Some("nonzero"),
        "fill-opacity" | "stroke-opacity" | "stop-opacity" | "opacity" => Some("1"),
        _ => None,
    }
}
fn escape(source: &str) -> String {
    source
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub(super) fn apply(root: &mut SvgEl, work: &mut usize) -> Result<(), String> {
    let mut sheet = Vec::new();
    rules(root, &mut sheet, work)?;
    fn visit(
        node: &mut SvgEl,
        sheet: &[Rule],
        path: &mut Vec<(String, BTreeMap<String, String>)>,
        parent: &BTreeMap<String, String>,
        parent_vars: &BTreeMap<String, Option<String>>,
        outside_lines: &BTreeSet<String>,
        work: &mut usize,
    ) -> Result<(), String> {
        let own: BTreeMap<_, _> = node
            .attrs
            .iter()
            .map(|(k, v)| (k.clone(), xml_unescape_str(v)))
            .collect();
        charge(work, own.iter().map(|(k, v)| k.len() + v.len() + 64).sum())?;
        path.push((
            node.name.rsplit(':').next().unwrap_or(&node.name).into(),
            own.clone(),
        ));
        let mut specified: BTreeMap<String, (String, (bool, bool, [usize; 3], bool))> = own
            .iter()
            .filter(|(k, _)| k.as_str() != "style")
            .map(|(k, v)| (k.clone(), (v.clone(), (false, false, [0; 3], false))))
            .collect();
        if let Some(value) = own.get("text-decoration") {
            for (key, value) in decoration_shorthand(value)? {
                // SVG1 decorations default to fill/stroke, not CSS currentColor.
                if key != "text-decoration-color" || value != "currentColor" {
                    specified
                        .entry(key.into())
                        .or_insert((value, (false, false, [0; 3], false)));
                }
            }
        }
        specified.remove("text-decoration");
        let mut add = |decls: &Declarations, inline: bool, specificity: [usize; 3]| {
            for (key, value, important) in decls {
                let priority = (*important, inline, specificity, true);
                if specified.get(key).is_none_or(|(_, rank)| priority >= *rank) {
                    specified.insert(key.clone(), (value.clone(), priority));
                }
            }
        };
        for rule in sheet {
            charge(
                work,
                path.len()
                    .saturating_mul(rule.selector.len())
                    .saturating_mul(32),
            )?;
            if matches(&rule.selector, path, work)? {
                add(&rule.declarations, false, rule.specificity);
            }
        }
        if let Some(style) = own.get("style") {
            add(&declarations(style)?, true, [0; 3]);
        }
        let mut raw = BTreeMap::new();
        charge(
            work,
            parent_vars
                .iter()
                .map(|(k, v)| k.len() + v.as_ref().map_or(0, String::len) + 64)
                .sum(),
        )?;
        let mut computed_vars = parent_vars.clone();
        for (key, (value, _)) in &specified {
            if key.starts_with("--") {
                match value.as_str() {
                    "inherit" | "unset" => {}
                    "initial" => {
                        computed_vars.insert(key.clone(), None);
                    }
                    _ => {
                        computed_vars.remove(key);
                        raw.insert(key.clone(), value.clone());
                    }
                }
            }
        }
        let mut invalid = BTreeSet::new();
        let mut done = BTreeSet::new();
        for key in raw.keys() {
            cycle(key, &raw, &mut Vec::new(), &mut done, &mut invalid, work)?;
        }
        for key in raw.keys() {
            custom(key, &raw, &mut computed_vars, &invalid, work)?;
        }
        let mut computed: BTreeMap<_, _> = parent
            .iter()
            .filter(|(k, _)| inherited(k))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        for (key, (value, priority)) in specified {
            if key.starts_with("--") || matches!(key.as_str(), "style" | "font") {
                continue;
            }
            if !presentation(&key) {
                computed.insert(key, value);
                continue;
            }
            let css_value = priority.3 || value.contains("var(");
            let value = substitute(
                &value,
                &mut |name, _| Ok(computed_vars.get(name).cloned().flatten()),
                work,
                0,
            )?;
            // Substitution uses CSS length grammar, even in SVG presentation
            // attributes. Nonzero unitless values are not valid CSS lengths.
            let value = value.filter(|v| {
                !css_value
                    || !matches!(
                        key.as_str(),
                        "width"
                            | "height"
                            | "x"
                            | "y"
                            | "cx"
                            | "cy"
                            | "r"
                            | "rx"
                            | "ry"
                            | "font-size"
                            | "stroke-width"
                    )
                    || v.trim().parse::<f64>().map_or(true, |n| n == 0.)
            });
            let value = match value.as_deref() {
                Some("inherit") => parent
                    .get(&key)
                    .cloned()
                    .or_else(|| initial(&key).map(str::to_owned)),
                Some("initial") => initial(&key).map(str::to_owned),
                None | Some("unset") => {
                    if inherited(&key) {
                        parent
                            .get(&key)
                            .cloned()
                            .or_else(|| initial(&key).map(str::to_owned))
                    } else {
                        initial(&key).map(str::to_owned)
                    }
                }
                _ => value,
            };
            if let Some(value) = value {
                computed.insert(key, value);
            } else {
                computed.remove(&key);
            }
        }
        if computed
            .get("color")
            .is_some_and(|v| v.eq_ignore_ascii_case("currentcolor"))
        {
            computed.insert(
                "color".into(),
                parent.get("color").cloned().unwrap_or("black".into()),
            );
        }
        if let Some(size) = computed.get("font-size").cloned() {
            let parent_size = parent
                .get("font-size")
                .and_then(|s| s.parse::<f64>().ok())
                .unwrap_or(16.);
            let size = if let Some(v) = size.strip_suffix('%') {
                v.parse::<f64>().map_err(|_| "Invalid SVG CSS font size")? * parent_size / 100.
            } else if let Some(v) = size.strip_suffix("em") {
                v.parse::<f64>().map_err(|_| "Invalid SVG CSS font size")? * parent_size
            } else {
                parse_svg_length_px(Some(&size), 16.)?
            };
            computed.insert("font-size".into(), num(size));
        }
        // Relative spacing computes against the declaring element's font, then
        // inherits as an absolute length even if a child changes its font size.
        for key in ["letter-spacing", "word-spacing"] {
            if let Some(value) = computed.get(key).and_then(|v| v.strip_suffix("em")) {
                let size = computed
                    .get("font-size")
                    .and_then(|v| v.parse::<f64>().ok())
                    .unwrap_or(16.);
                let value = value
                    .parse::<f64>()
                    .map_err(|_| "Invalid SVG CSS text spacing")?
                    * size;
                if !value.is_finite() {
                    return Err("Invalid SVG CSS text spacing".into());
                }
                computed.insert(key.into(), num(value));
            }
        }
        let name = node.name.rsplit(':').next().unwrap_or(&node.name);
        let mut outside = outside_lines.clone();
        if let Some(lines) = computed.get("text-decoration-line") {
            outside.extend(
                lines
                    .split_whitespace()
                    .filter(|s| *s != "none")
                    .map(str::to_owned),
            );
        }
        if name == "text" {
            if !outside.is_empty() {
                computed.insert(
                    "text-decoration-line".into(),
                    outside.iter().cloned().collect::<Vec<_>>().join(" "),
                );
            }
            outside.clear();
        }
        // Preserve currentColor through inheritance, resolve it only for painting.
        node.attrs
            .retain(|(k, _)| k != "style" && !k.starts_with("--"));
        for (key, value) in &computed {
            let value = if matches!(key.as_str(), "fill" | "stroke" | "stop-color")
                && value.eq_ignore_ascii_case("currentcolor")
            {
                computed.get("color").map(String::as_str).unwrap_or("black")
            } else {
                value
            };
            charge(work, key.len() + value.len() + 32)?;
            node.set_attr(key, escape(value));
        }
        // Remove invalid authored values so readers use the property's default.
        node.attrs.retain(|(key, _)| computed.contains_key(key));
        node.children.retain(
            |child| !matches!(child,SvgChild::El(el) if el.name.rsplit(':').next()==Some("style")),
        );
        for child in &mut node.children {
            if let SvgChild::El(child) = child {
                visit(
                    child,
                    sheet,
                    path,
                    &computed,
                    &computed_vars,
                    &outside,
                    work,
                )?;
            }
        }
        path.pop();
        Ok(())
    }
    visit(
        root,
        &sheet,
        &mut Vec::new(),
        &BTreeMap::new(),
        &BTreeMap::new(),
        &BTreeSet::new(),
        work,
    )
}
