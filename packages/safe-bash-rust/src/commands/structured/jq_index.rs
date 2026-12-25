use super::{JVal, JqFault};

pub(super) fn index_value<'a>(base: &'a JVal, index: &JVal) -> Result<&'a JVal, String> {
    match (base, index) {
        (JVal::Object(fields), JVal::Str(key)) => Ok(fields
            .iter()
            .find(|(k, _)| k == key)
            .map_or(&JVal::Null, |(_, v)| v)),
        (JVal::Array(_) | JVal::Null, JVal::Number(n, _)) if n.is_nan() => Ok(&JVal::Null),
        (JVal::Array(items), JVal::Number(n, _)) if n.is_finite() => {
            let mut i = n.trunc();
            if i < 0.0 {
                i += items.len() as f64;
            }
            Ok(if i < 0.0 {
                &JVal::Null
            } else {
                items.get(i as usize).unwrap_or(&JVal::Null)
            })
        }
        (JVal::Null, JVal::Str(_)) => Ok(&JVal::Null),
        (JVal::Null, JVal::Number(n, _)) if n.is_finite() => Ok(&JVal::Null),
        _ => {
            let detail = if matches!(index, JVal::Number(n, _) if !n.is_nan())
                || matches!(index, JVal::Str(k) if k.len() < 30)
            {
                format!(" ({})", index.to_json_string(true, false, 0))
            } else {
                String::new()
            };
            Err(format!(
                "Cannot index {} with {}{detail}",
                base.type_name(),
                index.type_name()
            ))
        }
    }
}

pub(super) fn path_slice(
    value: &JVal,
    bounds: &[(String, JVal)],
    nan_is_null: bool,
) -> Result<JVal, String> {
    let bound = |name| match bounds.iter().find(|(key, _)| key == name).map(|(_, v)| v) {
        Some(v @ JVal::Null) => Ok(v),
        Some(v @ JVal::Number(n, _)) if n.is_finite() || (nan_is_null && n.is_nan()) => Ok(v),
        _ => Err("Array/string slice indices must be integers"),
    };
    slice_value(value, bound("start")?, bound("end")?)
}

pub(super) fn slice_value(value: &JVal, start: &JVal, end: &JVal) -> Result<JVal, String> {
    let bound = |v: &JVal, name| match v {
        JVal::Null => Ok(None),
        JVal::Number(n, _) if n.is_nan() => Ok(None),
        JVal::Number(n, _) if n.is_finite() => {
            Ok(Some(if name == "start" { n.floor() } else { n.ceil() }))
        }
        _ => Err(format!("slice {name} must be a finite number or null")),
    };
    let start = bound(start, "start")?;
    let end = bound(end, "end")?;
    let len = match value {
        JVal::Array(items) => items.len(),
        JVal::Str(s) => s.chars().count(),
        JVal::Null => return Ok(JVal::Null),
        _ => return Err(format!("cannot slice {}", value.type_name())),
    };
    let offset =
        |n: f64| (if n < 0.0 { len as f64 + n } else { n }).clamp(0.0, len as f64) as usize;
    let start = start.map_or(0, offset);
    let end = end.map_or(len, offset).max(start);
    Ok(match value {
        JVal::Array(items) => JVal::Array(items[start..end].to_vec()),
        JVal::Str(s) => JVal::Str(s.chars().skip(start).take(end - start).collect()),
        _ => unreachable!(),
    })
}

pub(super) fn indices(input: &JVal, sought: &JVal) -> Result<JVal, JqFault> {
    match (input, sought) {
        (JVal::Str(s), JVal::Str(pattern)) => {
            let mut hits = positions(s.as_bytes(), pattern.as_bytes())?;
            let mut byte_offset = 0;
            let mut character_offset = 0;
            for hit in &mut hits {
                if let JVal::Number(position, _) = hit {
                    let end = *position as usize;
                    // Count each prefix once, including for overlapping matches.
                    character_offset += s[byte_offset..end].chars().count();
                    byte_offset = end;
                    *position = character_offset as f64;
                }
            }
            Ok(JVal::Array(hits))
        }
        (JVal::Null, JVal::Object(_)) => Ok(JVal::Null),
        (JVal::Str(_) | JVal::Array(_), JVal::Object(bounds)) => {
            Ok(path_slice(input, bounds, true)?)
        }
        (JVal::Array(items), JVal::Array(pattern)) => positions(items, pattern).map(JVal::Array),
        (JVal::Array(items), scalar) => {
            positions(items, std::slice::from_ref(scalar)).map(JVal::Array)
        }
        _ => Ok(index_value(input, sought)?.clone()),
    }
}

// Keep the matched prefix after each hit so overlapping patterns take linear time.
fn positions<T: PartialEq>(source: &[T], pattern: &[T]) -> Result<Vec<JVal>, JqFault> {
    let mut hits = Vec::new();
    if pattern.is_empty() || pattern.len() > source.len() {
        return Ok(hits);
    }
    let memory = crate::ShellLimits::default().max_memory_bytes;
    if pattern.len() > memory / size_of::<usize>() {
        return Err(JqFault::Limit("maxCollectionSize"));
    }
    let mut prefixes = vec![0; pattern.len()];
    let mut matched = 0;
    for i in 1..pattern.len() {
        while matched > 0 && pattern[i] != pattern[matched] {
            matched = prefixes[matched - 1];
        }
        if pattern[i] == pattern[matched] {
            matched += 1;
        }
        prefixes[i] = matched;
    }
    matched = 0;
    for (i, value) in source.iter().enumerate() {
        while matched > 0 && *value != pattern[matched] {
            matched = prefixes[matched - 1];
        }
        if *value == pattern[matched] {
            matched += 1;
        }
        if matched == pattern.len() {
            if hits.len() >= (memory - size_of_val(prefixes.as_slice())) / size_of::<JVal>() {
                return Err(JqFault::Limit("maxCollectionSize"));
            }
            hits.push(JVal::Number((i + 1 - matched) as f64, None));
            matched = prefixes[matched - 1];
        }
    }
    Ok(hits)
}
