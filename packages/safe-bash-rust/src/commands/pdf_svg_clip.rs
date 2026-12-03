//! PDF paths retain geometry across q/Q, while clip state belongs to the
//! enclosing graphics state. This lets clip transforms leave painting intact.
use super::*;

pub(super) fn apply(
    source: &str,
    definitions: &BTreeMap<String, &SvgEl>,
    viewport: [f64; 2],
    ops: &mut Vec<String>,
    work: &mut usize,
) -> Result<(), String> {
    let target = source
        .trim()
        .strip_prefix("url(")
        .and_then(|v| v.strip_suffix(')'))
        .ok_or("Expected a local SVG clip-path URL")?
        .trim();
    let target = if target.starts_with(['\'', '"']) {
        let quote = target.chars().next().unwrap();
        target
            .strip_prefix(quote)
            .unwrap()
            .strip_suffix(quote)
            .ok_or("Invalid SVG clip-path URL")?
    } else {
        target
    };
    let id = target
        .strip_prefix('#')
        .ok_or("Expected a local SVG clip-path URL")?;
    let node = definitions.get(id).ok_or("Missing SVG clip path")?;
    if node.name.rsplit(':').next() != Some("clipPath") {
        return Err("Expected SVG clipPath definition".into());
    }
    let attributes = attributes(node);
    if attributes
        .get("clipPathUnits")
        .is_some_and(|value| value != "userSpaceOnUse")
    {
        return Err("Unsupported SVG clipPathUnits".into());
    }
    if attributes
        .get("clip-path")
        .is_some_and(|value| value != "none")
    {
        return Err("Unsupported nested SVG clip definition".into());
    }
    let mut path = vec!["q".into()];
    if let Some(transform) = attributes.get("transform") {
        transforms(transform, &mut path)?;
    }
    let mut inherited = BTreeMap::new();
    for key in ["visibility", "clip-rule"] {
        if let Some(value) = attributes.get(key) {
            inherited.insert(key.to_owned(), value.clone());
        }
    }
    let mut rule = None;
    for child in &node.children {
        if let SvgChild::El(child) = child {
            let mut part = Vec::new();
            if let Some(child_rule) = shape(
                child,
                definitions,
                viewport,
                &inherited,
                &mut part,
                &mut Vec::new(),
                work,
            )? {
                if rule.is_some() {
                    return Err("Unsupported compound SVG clip path".into());
                }
                rule = Some(child_rule);
                path.extend(part);
            }
        }
    }
    if rule.is_none() {
        path.push("0 0 0 0 re".into());
    }
    path.push("Q".into());
    path.push(
        if rule.as_deref() == Some("evenodd") {
            "W* n"
        } else {
            "W n"
        }
        .into(),
    );
    *work = work
        .checked_sub(path.iter().map(String::len).sum::<usize>())
        .ok_or("SVG clip paths exceed limit")?;
    ops.extend(path);
    Ok(())
}
fn shape(
    node: &SvgEl,
    definitions: &BTreeMap<String, &SvgEl>,
    viewport: [f64; 2],
    inherited: &BTreeMap<String, String>,
    ops: &mut Vec<String>,
    active: &mut Vec<String>,
    work: &mut usize,
) -> Result<Option<String>, String> {
    *work = work.checked_sub(256).ok_or("SVG clip paths exceed limit")?;
    let mut a = inherited.clone();
    a.extend(attributes(node));
    let local = node.name.rsplit(':').next().unwrap_or(&node.name);
    if matches!(local, "title" | "desc" | "metadata")
        || a.get("display").is_some_and(|v| v == "none")
        || a.get("visibility")
            .is_some_and(|v| v == "hidden" || v == "collapse")
    {
        return Ok(None);
    }
    if a.get("clip-path").is_some_and(|value| value != "none") {
        return Err("Unsupported nested SVG clip definition".into());
    }
    ops.push("q".into());
    if let Some(transform) = a.get("transform") {
        transforms(transform, ops)?;
    }
    let rule = if local == "use" {
        let id = a
            .get("href")
            .and_then(|v| v.strip_prefix('#'))
            .ok_or("Expected a local SVG clip use reference")?;
        if active.len() >= 64 || active.iter().any(|value| value == id) {
            return Err("Cyclic SVG clip use reference".into());
        }
        let target = definitions
            .get(id)
            .ok_or("Missing SVG clip use reference")?;
        ops.push(op(
            &[
                1.,
                0.,
                0.,
                1.,
                length(a.get("x"), 0., viewport[0])?,
                length(a.get("y"), 0., viewport[1])?,
            ],
            "cm",
        ));
        active.push(id.to_owned());
        let mut style = BTreeMap::new();
        for key in ["visibility", "clip-rule"] {
            if let Some(value) = a.get(key) {
                style.insert(key.to_owned(), value.clone());
            }
        }
        let result = shape(target, definitions, viewport, &style, ops, active, work)?;
        active.pop();
        result
    } else {
        let path = shape_path(local, &a, viewport, work)?
            .ok_or_else(|| format!("Unsupported SVG clip element {local}"))?;
        if path.is_empty() {
            None
        } else {
            let rule = a.get("clip-rule").map(String::as_str).unwrap_or("nonzero");
            if !matches!(rule, "nonzero" | "evenodd") {
                return Err("Invalid SVG clip rule".into());
            }
            ops.extend(path);
            Some(rule.to_owned())
        }
    };
    ops.push("Q".into());
    Ok(rule)
}
