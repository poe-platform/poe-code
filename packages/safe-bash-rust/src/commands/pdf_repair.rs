// Reconstruct the index from physical object bodies when the xref cannot be read.
use super::{Cursor, Location, ObjectId, Objects, Value, header_version, uint};
use std::collections::BTreeMap;

pub(super) fn scan<'a>(
    objects: &mut Objects<'a>,
    qpdf: bool,
    mut found: impl FnMut(ObjectId, usize),
) -> Option<Vec<Value<'a>>> {
    let bytes = objects.bytes;
    let mut trailers = Vec::new();
    let mut trailer_warnings = Vec::new();
    let mut cursor = Cursor(bytes);
    // A malformed candidate can consume bytes without yielding an object. Bound
    // the total distance of these probes rather than rescanning arbitrary suffixes.
    let mut probes = bytes.len().saturating_mul(4);
    while !cursor.0.is_empty() {
        cursor.skip();
        if cursor.0.is_empty() {
            break;
        }
        let offset = bytes.len() - cursor.0.len();
        let Some(word) = cursor.word() else {
            cursor.byte()?;
            continue;
        };
        let mut candidate = cursor;
        let id = if word == b"trailer" {
            None
        } else if word.first().is_some_and(u8::is_ascii_digit)
            && let Some(number) = uint(word)
            && let Some(generation) = candidate.word().and_then(uint)
            && candidate.word() == Some(b"obj")
        {
            // QPDF reconstruction only recognizes the first token on a physical
            // line. Whitespace indentation is allowed; earlier objects are not.
            if qpdf && bytes[..offset].iter().rev()
                .find(|b| !matches!(b, 0 | 9 | 12 | 32))
                .is_some_and(|b| !matches!(b, 10 | 13))
            {
                continue;
            }
            Some((number, generation))
        } else {
            continue;
        };
        objects.tokens.consume(1)?;
        let start = candidate.0.len();
        let value = candidate.value(0, &mut objects.tokens, false);
        probes = probes.checked_sub(start - candidate.0.len())?;
        let Some(value) = value else { continue };
        let mut stream_contents = None;
        let mut declared_stream = false;
        let mut xref_stream = false;
        if let Some((number, generation)) = id {
            candidate.skip();
            if candidate.0.starts_with(b"stream") {
                let raw = objects.stream(&value, candidate)?;
                if qpdf {
                    // qpdf reconstructs from physical object headers even when
                    // they occur inside the payload of an unfiltered stream.
                    let start = raw.as_ptr() as usize - bytes.as_ptr() as usize;
                    stream_contents = Some(Cursor(&bytes[start..]));
                    declared_stream = !objects.recovered_streams.contains(&start);
                }
                // stream() borrows this exact range and repairs a bad /Length.
                // Validate the outer object before scanning or skipping its payload.
                let end = raw.as_ptr() as usize - bytes.as_ptr() as usize + raw.len();
                candidate = Cursor(&bytes[end..]);
                if qpdf && objects.recovered_streams.contains(&(end - raw.len())) {
                    // Stream recovery stops at the first marker; reconstruction
                    // still needs the physical endstream/endobj boundary.
                    for (offset, window) in candidate.0.windows(9).enumerate() {
                        objects.remaining_bytes = objects.remaining_bytes.checked_sub(1)?;
                        if window == b"endstream"
                            && Cursor(&candidate.0[offset + 9..]).keyword(b"endobj", &mut objects.remaining_bytes)?
                        {
                            candidate = Cursor(&candidate.0[offset..]);
                            break;
                        }
                    }
                }
                if !candidate.keyword(b"endstream", &mut objects.remaining_bytes)? {
                    continue;
                }
                xref_stream = value.get(b"Type").and_then(Value::word) == Some(b"/XRef");
            }
            if !candidate.keyword(b"endobj", &mut objects.remaining_bytes)? && !declared_stream {
                continue;
            }
            if qpdf && candidate.0.iter().all(|b| matches!(b, 0 | 9 | 10 | 12 | 13 | 32)) {
                objects.recovery_warning(
                    (number, generation),
                    format!(" (object {number} {generation}, offset {})", bytes.len()),
                    "EOF after endobj".into(),
                )?;
                objects.remaining_bytes = objects.remaining_bytes.checked_sub(std::mem::size_of::<(ObjectId, Value<'a>)>())?;
                objects.repaired.insert((number, generation), Value::Word(b"null".as_slice().into()));
            } else if xref_stream {
                trailers.push(value);
            }
            found((number, generation), offset);
        } else if matches!(value, Value::Dict(_)) {
            if qpdf && value.get(b"Root").is_none_or(|root| root.word() == Some(b"null")) {
                let context = format!(" (trailer, offset {})", bytes.len() - cursor.0.len());
                let message = "recovered trailer has no /Root entry";
                objects.remaining_bytes = objects.remaining_bytes.checked_sub(
                    context.len() + message.len() + std::mem::size_of::<(String, String)>() * 2
                )?;
                trailer_warnings.push((context, message.into()));
            } else {
                trailer_warnings.clear();
                trailers.push(value);
            }
        }
        cursor = stream_contents.unwrap_or(candidate);
    }
    // QPDF searches classic trailers backward before reconstructing objects.
    objects.recovery_diagnostics.splice(0..0, trailer_warnings.into_iter().rev());
    Some(trailers)
}

pub(super) fn recover<'a>(
    bytes: &'a [u8],
    password: Option<&str>,
    qpdf: bool,
    limits: &crate::ShellLimits,
    tokens: super::Tokens,
) -> Result<(Objects<'a>, Value<'a>), &'static str> {
    if limits.max_memory_bytes == 0 { return Err(super::DECODED_BYTE_LIMIT); }
    const INVALID: &str = "invalid PDF object graph";
    let mut objects = Objects::new(bytes, limits);
    header_version(bytes).ok_or_else(|| objects.resource_error().unwrap_or(INVALID))?;
    if let Some(memory) = &tokens.memory { objects.remaining_bytes = memory.remaining_bytes(); }
    objects.tokens = tokens;
    objects.qpdf = qpdf;
    let mut rows = BTreeMap::new();
    let trailers = scan(&mut objects, qpdf, |(number, generation), offset| {
        let order = rows.len();
        let row = rows.entry((number, generation)).or_insert((offset, order));
        row.0 = offset;
    })
    .ok_or_else(|| objects.resource_error().unwrap_or(INVALID))?;
    if qpdf {
        // Finding physical object boundaries does not inspect their stream data.
        // Report repaired lengths only when a later operation reads the stream.
        objects.recovered_streams.clear();
    }
    let mut direct = vec![(0, 0); rows.len()];
    for (id, (offset, order)) in rows {
        direct[order] = id;
        objects.xref.insert(id, (Location::File(offset), order));
    }
    let mut root = None;
    let mut info = None;
    let mut packed = Vec::new();
    let observe =
        |id, value: &Value<'_>, root: &mut Option<ObjectId>, info: &mut Option<ObjectId>| {
            if value.get(b"Type").and_then(Value::word) == Some(b"/Catalog") {
                *root = Some(id);
            }
            if [b"Title".as_slice(), b"Author", b"Producer"]
                .iter()
                .any(|key| value.get(key).is_some())
            {
                *info = Some(id);
            }
        };
    for id in direct {
        let (v, mut c) = objects.object(id).ok_or_else(|| objects.resource_error().unwrap_or(INVALID))?;
        observe(id, &v, &mut root, &mut info);
        c.skip();
        if v.get(b"Type").and_then(Value::word) == Some(b"/ObjStm") && c.0.starts_with(b"stream") {
            packed.push(id.0);
        }
    }
    // Trailer security parameters must be selected before opening compressed members.
    let protected = trailers.iter().any(|t| t.get(b"Encrypt").is_some());
    let mut selected: Option<Value<'a>> = None;
    let mut score = None;
    let mut missing_page_tree = false;
    for t in trailers {
        if qpdf {
            // A later rootless (including null) trailer must not replace the trailer that
            // supplies the recovered document's catalog and metadata.
            if t.get(b"Root").is_some_and(|value| value.word() != Some(b"null"))
                || selected.as_ref().is_none_or(|previous| {
                    previous.get(b"Root").is_none_or(|value| value.word() == Some(b"null"))
                })
            {
                selected = Some(t);
            }
            continue;
        }
        let Some(id) = t.get(b"Root").and_then(Value::reference) else {
            continue;
        };
        // qpdf selects the physical trailer before validating its catalog.
        if !qpdf {
            match objects.object(id) {
                Some((catalog, _)) => match catalog.get(b"Pages") {
                    Some(Value::Dict(_)) => (),
                    Some(Value::Ref(page_tree)) => match objects.object(*page_tree) {
                        Some((Value::Dict(_), _)) => (),
                        None if !packed.is_empty() => (),
                        _ => continue,
                    },
                    _ => {
                        missing_page_tree |= matches!(catalog, Value::Dict(_));
                        continue;
                    }
                },
                None if !packed.is_empty() => (),
                _ => continue,
            }
        }
        let rank = (
            t.get(b"Encrypt").is_some(),
            matches!(t.get(b"ID"), Some(Value::Array(_))),
        );
        if score.is_none_or(|s| rank >= s) {
            selected = Some(t);
            score = Some(rank);
        }
    }
    if !qpdf && protected && !score.is_some_and(|rank| rank.0) {
        return Err(INVALID);
    }
    let missing_trailer = qpdf && selected.is_none();
    let trailer = selected.unwrap_or_else(|| Value::Dict(Vec::new()));
    if let Some(password) = password { objects.authenticate(&trailer, password)?; }
    objects.recovered_trailer = Some(trailer.clone());
    let Value::Dict(mut trailer) = trailer else { return Err(INVALID); };
    for container in packed {
        let Some(stream) = objects.object_stream(container) else {
            if objects.decoded_byte_limit_exceeded { return Err(super::DECODED_BYTE_LIMIT); }
            continue;
        };
        for (ordinal, &(n, _)) in stream.members.iter().enumerate() {
            if objects
                .xref
                .range((n, 0)..=(n, usize::MAX))
                .next()
                .is_none()
            {
                let order = objects.xref.len();
                objects
                    .xref
                    .insert((n, 0), (Location::Member { container, ordinal }, order));
            }
        }
        objects.streams.insert(container, stream);
    }
    if root.is_none() || info.is_none() {
        let mut member_root = None;
        let mut member_info = None;
        let members: Vec<_> = objects
            .xref
            .iter()
            .filter_map(|(id, (loc, _))| matches!(loc, Location::Member { .. }).then_some(*id))
            .collect();
        for id in members {
            if let Some((v, _)) = objects.object(id) {
                observe(id, &v, &mut member_root, &mut member_info);
            }
        }
        root = root.or(member_root);
        info = info.or(member_info);
    }
    if missing_trailer && root.is_some() {
        objects.remaining_bytes = objects.remaining_bytes.checked_sub(
            super::NO_TRAILER.len() + std::mem::size_of::<(String, String)>() * 2
        ).ok_or_else(|| objects.resource_error().unwrap_or(INVALID))?;
        objects.recovery_diagnostics.push((String::new(), super::NO_TRAILER.into()));
    }
    if qpdf && root.is_none() && !trailer.iter().any(|(key, _)| key.as_ref() == b"Root") {
        return Err(super::NO_TRAILER);
    }
    if root.is_none() && missing_page_tree && !trailer.iter().any(|(key, _)| key.as_ref() == b"Root") {
        return Err(super::NO_PAGE_TREE);
    }
    // A reconstructed xref may have a null or dangling trailer root. Resolve after
    // authentication and compressed-member discovery before using the catalog
    // found by the scan. Strict xrefs and existing root objects are untouched.
    if qpdf
        && let Some(root) = root
        && let Some((_, value)) = trailer.iter_mut().find(|(key, _)| key.as_ref() == b"Root")
        && (value.word() == Some(b"null")
            || value.reference().is_some_and(|id| objects.object(id).is_none()))
    {
        *value = Value::Ref(root);
        objects.recovered_trailer = Some(Value::Dict(trailer.clone()));
    }
    for (k, id) in [(b"Root".as_slice(), root), (b"Info", info)] {
        if let Some(id) = id
            && !trailer.iter().any(|(key, _)| key.as_ref() == k)
        {
            trailer.push((k.into(), Value::Ref(id)));
            if qpdf && k == b"Root" {
                objects.recovered_trailer = Some(Value::Dict(trailer.clone()));
            }
        }
    }
    let trailer = Value::Dict(trailer);
    Ok((objects, trailer))
}
