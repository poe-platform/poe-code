use crate::{
    Budget,
    context::{RenderContext, Resource},
    expression::RuntimeValue as R,
    value::{Value, object, string},
};
use std::collections::BTreeSet;

pub(crate) struct Key {
    pub item: Option<u64>,
    pub path: Option<Vec<usize>>,
    pub url: String,
}

pub(crate) fn parse(key: &str, budget: &mut Budget) -> Result<Key, String> {
    budget.charge(key.len())?;
    let source = key
        .strip_prefix("\0image:")
        .ok_or("Invalid Vega image resource key")?;
    let value = mcp_protocol_rust::json::parse(source.as_bytes(), Default::default())
        .map_err(|_| "Invalid Vega image resource key")?;
    let Value::Object(fields) = &value else {
        return Err("Invalid Vega image resource key".into());
    };
    let Some(Value::String(url)) = value.get("url") else {
        return Err("Invalid Vega image resource URL".into());
    };
    if fields.len() != 2 {
        return Err("Invalid Vega image resource key".into());
    }
    let (item, path) = match (value.get("item"), value.get("path")) {
        (Some(Value::Number(id)), None)
            if *id >= 1. && *id <= 9_007_199_254_740_991. && id.fract() == 0. =>
        {
            (Some(*id as u64), None)
        }
        (None, Some(Value::Array(indices)))
            if !indices.is_empty() && indices.len() <= 128 && indices.len() % 2 == 0 =>
        {
            budget.items(indices.len())?;
            budget.charge(indices.len())?;
            let path = indices
                .iter()
                .map(|v| match v {
                    Value::Number(n) if *n >= 0. && *n <= u32::MAX as f64 && n.fract() == 0. => {
                        Ok(*n as usize)
                    }
                    _ => Err("Invalid Vega image resource path".to_owned()),
                })
                .collect::<Result<Vec<_>, _>>()?;
            (None, Some(path))
        }
        _ => return Err("Invalid Vega image resource owner".into()),
    };
    let key_value = Key {
        item,
        path,
        url: String::from_utf16_lossy(url),
    };
    if encode(&key_value, budget)? != key {
        return Err("Noncanonical Vega image resource key".into());
    }
    Ok(key_value)
}

fn encode(key: &Key, budget: &mut Budget) -> Result<String, String> {
    budget.charge(key.url.len().saturating_mul(6).saturating_add(128))?;
    let owner = if let Some(id) = key.item {
        ("item".into(), Value::Number(id as f64))
    } else {
        (
            "path".into(),
            path_value(key.path.as_ref().unwrap(), budget)?,
        )
    };
    Ok(format!(
        "\0image:{}",
        mcp_protocol_rust::json::stringify(&object([owner, ("url".into(), string(&key.url)),]))
    ))
}

fn path_value(path: &[usize], budget: &mut Budget) -> Result<Value, String> {
    budget.charge(path.len())?;
    budget.items(path.len())?;
    Ok(Value::Array(
        path.iter().map(|i| Value::Number(*i as f64)).collect(),
    ))
}

pub(crate) fn path(item: &R, budget: &mut Budget) -> Result<Option<Vec<usize>>, String> {
    let mut item = item.clone();
    let mut pairs = Vec::new();
    for _ in 0..64 {
        budget.charge(1)?;
        let Some(mark) = item.get("mark") else {
            pairs.reverse();
            return Ok(Some(
                pairs
                    .into_iter()
                    .flat_map(|(mark, item)| [mark, item])
                    .collect(),
            ));
        };
        let group = mark.get("group").ok_or("Missing image parent group")?;
        let position =
            |array: R, needle: &R, budget: &mut Budget| -> Result<Option<usize>, String> {
                let values = array.as_array().ok_or("Missing image scene path")?;
                budget.charge(values.len())?;
                budget.items(values.len())?;
                Ok(values.iter().position(|v| v == needle))
            };
        let Some(mark_index) = position(group.field("items"), &mark, budget)? else {
            return Ok(None);
        };
        let Some(item_index) = position(mark.field("items"), &item, budget)? else {
            return Ok(None);
        };
        budget.items((pairs.len() + 1) * 2)?;
        pairs.push((mark_index, item_index));
        item = group;
    }
    Err("Vega image scene path depth exceeded".into())
}

fn current(context: &RenderContext, id: u64, budget: &mut Budget) -> Result<Option<R>, String> {
    budget.charge(1)?;
    let Some(item) = context.graph.borrow().live_value(id) else {
        return Ok(None);
    };
    let name = item.field("id").text();
    budget.charge(name.len())?;
    Ok(context
        .scene
        .borrow()
        .get(&name)
        .filter(|v| **v == item)
        .cloned())
}

fn copy_receipt(resource: &Resource, budget: &mut Budget) -> Result<Resource, String> {
    let (Resource::Text(value) | Resource::Failed(value)) = resource;
    budget.charge(value.len())?;
    Ok(resource.clone())
}

fn href(resource: Resource) -> Result<String, String> {
    match resource {
        Resource::Failed(_) => Ok(String::new()),
        Resource::Text(source) if source.starts_with("data:image/") || source.starts_with('#') => {
            Ok(source)
        }
        _ => Err("Vega image resource must contain image data".into()),
    }
}

pub(crate) fn resolve(
    context: &RenderContext,
    item: &R,
    source: &R,
    budget: &mut Budget,
) -> Result<String, String> {
    let id = context.graph.borrow_mut().stable_id(item, budget)?;
    let prefix = format!("\0image:{{\"item\":{id},");
    let resources = context.resources.borrow();
    let previous = resources
        .range(prefix.clone()..)
        .next()
        .filter(|(key, _)| key.starts_with(&prefix));
    if let R::String(value) = source {
        budget.charge(value.len().saturating_mul(3))?;
    }
    let url = if source.truthy() {
        source.text()
    } else {
        String::new()
    };
    budget.charge(url.len())?;
    let direct =
        if let Some(Resource::Text(value)) = resources.get(&url).filter(|_| !url.is_empty()) {
            if !value.starts_with("data:image/") {
                return Err("Vega image resource must contain image data".into());
            }
            budget.charge(value.len())?;
            Some(Resource::Text(value.clone()))
        } else if url.starts_with("data:image/") || url.starts_with('#') {
            budget.charge(url.len())?;
            Some(Resource::Text(url.clone()))
        } else {
            None
        };
    if direct.is_none()
        && let Some((key, resource)) = previous
    {
        let saved = parse(key, budget)?;
        if url.is_empty() || saved.url == url {
            let copy = copy_receipt(resource, budget)?;
            return href(copy);
        }
    }
    let mut loaded_url = url;
    let mut seed = None;
    let mut receipt = direct;
    if receipt.is_none() {
        let path = path(item, budget)?.ok_or("Detached image scene item")?;
        let seed_prefix = format!(
            "\0image:{{\"path\":{},",
            mcp_protocol_rust::json::stringify(&path_value(&path, budget)?)
        );
        if let Some((key, resource)) = resources
            .range(seed_prefix.clone()..)
            .next()
            .filter(|(key, _)| key.starts_with(&seed_prefix))
        {
            let saved = parse(key, budget)?;
            if loaded_url.is_empty() || saved.url == loaded_url {
                budget.charge(key.len())?;
                seed = Some(key.clone());
                loaded_url = saved.url;
                receipt = Some(copy_receipt(resource, budget)?);
            }
        }
    }
    if loaded_url.is_empty() && receipt.is_none() {
        return Ok(String::new());
    }
    let key = encode(
        &Key {
            item: Some(id),
            path: None,
            url: loaded_url,
        },
        budget,
    )?;
    let Some(receipt) = receipt else {
        return Err(key);
    };
    let result = href(copy_receipt(&receipt, budget)?)?;
    budget.charge(
        key.len()
            .saturating_add(previous.map_or(0, |(key, _)| key.len()))
            .saturating_add(seed.as_ref().map_or(0, String::len)),
    )?;
    let old = previous.map(|(key, _)| key.clone());
    budget.items(resources.len() + usize::from(!resources.contains_key(&key)))?;
    drop(resources);
    let mut resources = context.resources.borrow_mut();
    if let Some(old) = old {
        resources.remove(&old);
    }
    if let Some(seed) = seed {
        resources.remove(&seed);
    }
    resources.insert(key, receipt);
    Ok(result)
}

pub(crate) fn metadata(context: &RenderContext, budget: &mut Budget) -> Result<Value, String> {
    let resources = context.resources.borrow();
    budget.items(resources.len())?;
    budget.charge(resources.len())?;
    let mut entries = Vec::new();
    for (key, _) in resources
        .range("\0image:".to_owned()..)
        .take_while(|(key, _)| key.starts_with("\0image:"))
    {
        let parsed = parse(key, budget)?;
        if let Some(id) = parsed.item
            && let Some(item) = current(context, id, budget)?
        {
            let Some(path) = path(&item, budget)? else {
                continue;
            };
            budget.charge(key.len())?;
            entries.push(object([
                ("key".into(), string(key)),
                ("path".into(), path_value(&path, budget)?),
            ]));
        }
    }
    Ok(Value::Array(entries))
}

pub(crate) fn prune(context: &RenderContext, budget: &mut Budget) -> Result<(), String> {
    let resources = context.resources.borrow();
    budget.charge(resources.len())?;
    budget.items(resources.len())?;
    let mut removed = Vec::new();
    for key in resources.keys().filter(|key| key.starts_with("\0image:")) {
        let parsed = parse(key, budget)?;
        if match parsed.item {
            Some(id) => current(context, id, budget)?.is_none(),
            None => true,
        } {
            budget.charge(key.len())?;
            removed.push(key.clone());
        }
    }
    drop(resources);
    let mut resources = context.resources.borrow_mut();
    for key in removed {
        resources.remove(&key);
    }
    Ok(())
}

pub(crate) fn validate<'a>(
    keys: impl Iterator<Item = &'a String>,
    budget: &mut Budget,
) -> Result<(), String> {
    let mut owners = BTreeSet::new();
    for key in keys.filter(|key| key.starts_with("\0image:")) {
        let key = parse(key, budget)?;
        budget.items(owners.len() + 1)?;
        if !owners.insert((key.item, key.path)) {
            return Err("Duplicate Vega image resource owner".into());
        }
    }
    Ok(())
}

pub(crate) fn update(
    context: &RenderContext,
    mut files: std::collections::BTreeMap<String, Resource>,
    budget: &mut Budget,
) -> Result<(), String> {
    let mut incoming = BTreeSet::new();
    budget.charge(files.len())?;
    for key in files.keys().filter(|key| key.starts_with("\0image:")) {
        let key = parse(key, budget)?;
        budget.items(incoming.len() + 1)?;
        incoming.insert((key.item, key.path));
    }
    let mut resources = context.resources.borrow_mut();
    budget.charge(resources.len())?;
    let mut retained = BTreeSet::new();
    for key in resources.keys().filter(|key| key.starts_with("\0image:")) {
        let owner = parse(key, budget)?;
        if !incoming.contains(&(owner.item, owner.path)) {
            budget.charge(key.len())?;
            budget.items(retained.len() + 1)?;
            retained.insert(key.clone());
        }
    }
    budget.items(retained.len().saturating_add(files.len()))?;
    budget.charge(resources.len().saturating_add(files.len()))?;
    resources.retain(|key, _| retained.contains(key));
    resources.append(&mut files);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn image_keys_reject_ambiguous_owners_and_charge_before_map_updates() {
        let mut budget = Budget::new(100_000, 100);
        for key in [
            "\0image:{}",
            "\0image:{\"item\":0,\"url\":\"a\"}",
            "\0image:{\"item\":1.5,\"url\":\"a\"}",
            "\0image:{\"item\":1,\"path\":[0,0],\"url\":\"a\"}",
            "\0image:{\"path\":[0],\"url\":\"a\"}",
            "\0image:{\"path\":[0,-1],\"url\":\"a\"}",
            "\0image:{\"item\":1,\"url\":17}",
        ] {
            assert!(parse(key, &mut budget).is_err(), "{key:?}");
        }
        let a = "\0image:{\"item\":1,\"url\":\"a\"}".to_owned();
        let b = "\0image:{\"item\":1,\"url\":\"b\"}".to_owned();
        assert!(
            validate([&a, &b].into_iter(), &mut budget)
                .unwrap_err()
                .contains("Duplicate")
        );
        let context = RenderContext::default();
        context
            .resources
            .borrow_mut()
            .insert(a.clone(), Resource::Failed("old".into()));
        let incoming = BTreeMap::from([(b.clone(), Resource::Failed("new".into()))]);
        assert!(update(&context, incoming.clone(), &mut Budget::new(0, 100)).is_err());
        assert!(context.resources.borrow().contains_key(&a));
        assert!(!context.resources.borrow().contains_key(&b));
        update(&context, incoming, &mut budget).unwrap();
        assert!(!context.resources.borrow().contains_key(&a));
        assert!(context.resources.borrow().contains_key(&b));
        update(&context, BTreeMap::new(), &mut budget).unwrap();
        assert!(context.resources.borrow().contains_key(&b));
    }

    #[test]
    fn structural_absence_is_distinct_from_invalid_scene_shape_and_budget_failure() {
        let group = R::object([("items".into(), R::array(vec![]))]);
        let mark = R::object([("group".into(), group), ("items".into(), R::array(vec![]))]);
        let item = R::object([("mark".into(), mark)]);
        assert_eq!(path(&item, &mut Budget::new(100, 100)).unwrap(), None);
        assert!(path(&item, &mut Budget::new(0, 100)).is_err());
        assert!(
            path(
                &R::object([("mark".into(), R::Null)]),
                &mut Budget::new(100, 100)
            )
            .is_err()
        );
    }
}
