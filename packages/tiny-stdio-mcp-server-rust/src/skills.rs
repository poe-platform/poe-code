//! Skills extension contracts, shared by the Rust client and server.
use mcp_protocol_rust::{formats::is_valid_uri, json::Value, metadata::is_valid_metadata_key};
use std::collections::BTreeSet;

pub const EXTENSION: &str = "io.modelcontextprotocol/skills";
pub fn method(name: &str) -> bool {
    matches!(
        name,
        "skills/list" | "skills/get" | "resources/directory/read"
    )
}
fn text(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(value)) => String::from_utf16(value).ok(),
        _ => None,
    }
}
fn metadata(value: Option<&Value>) -> bool {
    match value {
        None => true,
        Some(Value::Object(fields)) => fields.iter().all(|(key, _)| is_valid_metadata_key(key)),
        _ => false,
    }
}
fn decode_component(component: &str) -> Option<String> {
    let mut decoded = Vec::new();
    let bytes = component.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let a = char::from(*bytes.get(index + 1)?).to_digit(16)?;
            let b = char::from(*bytes.get(index + 2)?).to_digit(16)?;
            decoded.push((a * 16 + b) as u8);
            index += 3;
        } else {
            decoded.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(decoded).ok()
}
fn file_uri(value: Option<&Value>) -> Option<String> {
    let Some(Value::String(units)) = value else {
        return None;
    };
    if !is_valid_uri(units) {
        return None;
    }
    let uri = String::from_utf16(units).ok()?;
    if uri.contains(['?', '#']) {
        return None;
    }
    let (_, rest) = uri.split_once(':')?;
    let rest = rest
        .strip_prefix("//")
        .or_else(|| rest.strip_prefix('/'))
        .unwrap_or(rest);
    for (index, component) in rest.split('/').enumerate() {
        if index == 0 && component.is_empty() && rest.contains('/') {
            continue;
        }
        let part = decode_component(component)?;
        if part.is_empty() || part == "." || part == ".." || part.contains(['/', '\\', '\0']) {
            return None;
        }
    }
    Some(uri)
}
pub fn valid_skill(value: &Value) -> bool {
    let Some(uri) = file_uri(value.get("uri")) else {
        return false;
    };
    let Some(root) = uri.strip_suffix("/SKILL.md") else {
        return false;
    };
    let Some(frontmatter) = value.get("frontmatter") else {
        return false;
    };
    let Some(name) = root
        .split_once(':')
        .and_then(|(_, path)| path.rsplit('/').next())
        .and_then(decode_component)
    else {
        return false;
    };
    if name.is_empty()
        || text(frontmatter.get("name")) != Some(name)
        || !matches!(frontmatter.get("description"), Some(Value::String(_)))
        || !metadata(value.get("_meta"))
    {
        return false;
    }
    if text(value.get("resources")).as_deref() == Some("dynamic") {
        return true;
    }
    let Some(Value::Array(files)) = value.get("resources") else {
        return false;
    };
    let mut seen = BTreeSet::new();
    for file in files {
        let Some(file_uri) = file_uri(file.get("uri")) else {
            return false;
        };
        let Some(digest) = text(file.get("digest")) else {
            return false;
        };
        if !file_uri.starts_with(&format!("{root}/"))
            || !seen.insert(file_uri)
            || !matches!(file.get("size"), Some(Value::Number(size)) if size.is_finite() && size.fract() == 0.0 && (0.0..=9_007_199_254_740_991.0).contains(size))
            || !digest.starts_with("sha256:")
            || digest.len() != 71
            || !digest.as_bytes()[7..]
                .iter()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(byte))
        {
            return false;
        }
    }
    seen.contains(&uri)
}
pub fn valid_request(method: &str, params: Option<&Value>) -> bool {
    if !self::method(method) {
        return false;
    }
    let Some(params) = params else {
        return method == "skills/list";
    };
    if !matches!(params, Value::Object(_))
        || params
            .get("cursor")
            .is_some_and(|value| !matches!(value, Value::String(_)))
    {
        return false;
    }
    method == "skills/list"
        || file_uri(params.get("uri")).is_some_and(|uri| {
            method != "skills/get"
                || uri
                    .strip_suffix("/SKILL.md")
                    .and_then(|root| root.split_once(':'))
                    .is_some_and(|(_, path)| !path.is_empty() && !path.ends_with('/'))
        })
}
pub fn valid_result(method: &str, value: &Value, uri: Option<&Value>) -> bool {
    if !self::method(method) {
        return false;
    }
    if !value.is_json_value()
        || !matches!(value, Value::Object(_))
        || !metadata(value.get("_meta"))
        || value
            .get("nextCursor")
            .is_some_and(|value| !matches!(value, Value::String(_)))
    {
        return false;
    }
    if method == "skills/get" {
        return value.get("skill").is_some_and(|skill| {
            valid_skill(skill) && uri.is_none_or(|uri| skill.get("uri") == Some(uri))
        });
    }
    let mut seen = BTreeSet::new();
    if method == "skills/list" {
        return matches!(value.get("skills"), Some(Value::Array(skills)) if skills.iter().all(|skill| valid_skill(skill) && seen.insert(text(skill.get("uri")))));
    }
    let Some(Value::Array(resources)) = value.get("resources") else {
        return false;
    };
    resources.iter().all(|resource| {
        let Some(child) = file_uri(resource.get("uri")) else { return false; };
        if !seen.insert(Some(child.clone())) || !super::protocol::validate_definition("Resource", resource)
            || resource.get("size").is_some_and(|value| !matches!(value, Value::Number(size) if size.is_finite() && size.fract() == 0.0 && (0.0..=9_007_199_254_740_991.0).contains(size))) { return false; }
        text(uri).is_none_or(|uri| child.strip_prefix(&format!("{uri}/")).is_some_and(|suffix| !suffix.contains('/')))
    })
}
