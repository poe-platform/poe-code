use super::super::{ObjectId, Objects, Value, WORKING_MEMORY_LIMIT, pdf_copy::PageTree};
use super::{set, write_stream};
use crate::commands::archive::jpeg;
use std::{borrow::Cow, collections::BTreeSet};

pub(super) fn images<'a>(
    objects: &mut Objects<'a>,
    pages: &[ObjectId],
    tree: &PageTree<'a>,
) -> Result<BTreeSet<ObjectId>, String> {
    fn resources<'a>(
        objects: &mut Objects<'a>,
        dict: &Value<'a>,
        seen: &mut BTreeSet<ObjectId>,
        images: &mut BTreeSet<ObjectId>,
        depth: usize,
    ) -> Result<(), String> {
        if depth > 64 {
            return Err("PDF image form depth limit exceeded".into());
        }
        let Some(Value::Dict(entries)) = dict.get(b"XObject").and_then(|v| objects.resolve(v))
        else {
            return Ok(());
        };
        for (_, value) in entries {
            let Some(id) = value.reference() else {
                continue;
            };
            if seen.contains(&id) {
                continue;
            }
            objects.tokens.reserve(512).ok_or(WORKING_MEMORY_LIMIT)?;
            seen.insert(id);
            let Some((object, _)) = objects.object(id) else {
                continue;
            };
            match object
                .get(b"Subtype")
                .and_then(|v| objects.resolve(v))
                .as_ref()
                .and_then(Value::word)
            {
                Some(b"/Image") => {
                    images.insert(id);
                }
                Some(b"/Form") => {
                    let nested = object.get(b"Resources").and_then(|v| objects.resolve(v));
                    resources(
                        objects,
                        nested.as_ref().unwrap_or(dict),
                        seen,
                        images,
                        depth + 1,
                    )?;
                }
                _ => {}
            }
        }
        Ok(())
    }
    let mut seen = BTreeSet::new();
    let mut images = BTreeSet::new();
    for &id in pages {
        let Some(mut page) = objects.page_dict(id, tree) else {
            continue;
        };
        for _ in 0..128 {
            if let Some(dict) = page.get(b"Resources").and_then(|v| objects.resolve(v)) {
                resources(objects, &dict, &mut seen, &mut images, 0)?;
                break;
            }
            let Some(parent) = page.get(b"Parent").and_then(Value::reference) else {
                break;
            };
            let Some(ancestor) = objects.page_dict(parent, tree) else {
                break;
            };
            page = ancestor;
        }
    }
    Ok(images)
}

pub(super) fn write<'a>(
    objects: &mut Objects<'a>,
    dict: &Value<'a>,
    raw: &[u8],
    out: &mut Vec<u8>,
    limit: usize,
) -> Result<bool, String> {
    let mut number = |key: &[u8]| {
        dict.get(key)
            .and_then(|v| objects.resolve(v))
            .and_then(|v| v.number())
    };
    let (Some(width), Some(height), Some(8.)) = (
        number(b"Width"),
        number(b"Height"),
        number(b"BitsPerComponent"),
    ) else {
        return Ok(false);
    };
    // QPDF's default thresholds are exclusive. JPEG frame fields are 16-bit.
    if ![width, height]
        .iter()
        .all(|n| n.is_finite() && n.fract() == 0. && *n > 128. && *n <= 65535.)
        || width * height <= 16384.
        || dict.get(b"ImageMask").and_then(Value::word) == Some(b"true")
        || objects.decodable_filters(dict, "specialized") != Some(true)
    {
        return Ok(false);
    }
    let components = match dict
        .get(b"ColorSpace")
        .and_then(|v| objects.resolve(v))
        .as_ref()
        .and_then(Value::word)
    {
        Some(b"/DeviceGray") => 1,
        Some(b"/DeviceRGB") => 3,
        Some(b"/DeviceCMYK") => 4,
        _ => return Ok(false),
    };
    let (width, height) = (width as usize, height as usize);
    let length = width
        .checked_mul(height)
        .and_then(|n| n.checked_mul(components))
        .ok_or(WORKING_MEMORY_LIMIT)?;
    // The existing PDF decoder admits its output, filter workspace and predictor
    // buffers before allocating. Do not bypass that path for image optimization.
    let Some(samples) = objects.decode(dict, Cow::Borrowed(raw)) else {
        return Ok(false);
    };
    if samples.len() != length || raw.is_empty() {
        return Ok(false);
    }
    let memory = objects.tokens.memory.clone();
    // The encoder checks the candidate limit after every MCU. A four-component
    // MCU needs at most 2048 entropy bytes (including stuffing). Allow headers,
    // Vec's old + doubled capacity during growth, and its fixed tables/scratch.
    let candidate_limit = raw.len() - 1;
    let workspace = candidate_limit
        .saturating_add(8192)
        .saturating_mul(3)
        .saturating_add(65536);
    let _candidate = memory
        .as_ref()
        .map(|m| m.reserve_temporary(workspace))
        .transpose()?;
    let jpeg = match jpeg::encode(
        jpeg::Input::Samples {
            width,
            height,
            data: &samples,
            components,
        },
        candidate_limit,
    ) {
        Ok(bytes) => bytes,
        Err("output byte limit exceeded") => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    objects
        .tokens
        .reserve(dict.allocation_bytes())
        .ok_or(WORKING_MEMORY_LIMIT)?;
    let Value::Dict(mut fields) = dict.clone() else {
        return Ok(false);
    };
    fields.retain(|(key, _)| {
        !matches!(
            key.as_ref(),
            b"Filter" | b"F" | b"DecodeParms" | b"DP" | b"Length"
        )
    });
    set(
        &mut fields,
        b"Filter",
        Value::Word(b"/DCTDecode".as_slice().into()),
    );
    write_stream(out, Value::Dict(fields), &jpeg, None, limit, &memory)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn candidate_workspace_is_admitted_before_encoding_and_released() {
        let samples = vec![64; 160 * 160];
        let dict = Value::Dict(
            [
                (b"Width".as_slice(), b"160".as_slice()),
                (b"Height", b"160"),
                (b"BitsPerComponent", b"8"),
                (b"ColorSpace", b"/DeviceGray"),
            ]
            .into_iter()
            .map(|(key, value)| (key.into(), Value::Word(value.into())))
            .collect(),
        );
        for maximum in [64 * 1024, 256 * 1024] {
            let budget = crate::ExecutionBudget::new(
                crate::ShellLimits {
                    max_memory_bytes: maximum,
                    ..Default::default()
                },
                None,
            );
            {
                let mut objects = Objects::new(b"", &budget.limits);
                objects.tokens.memory = Some(budget.alloc_guard.scope());
                let mut output = b"KEEP".to_vec();
                let result = write(&mut objects, &dict, &samples, &mut output, 1 << 20);
                if maximum == 64 * 1024 {
                    assert!(result.is_err());
                    assert_eq!(output, b"KEEP");
                } else {
                    assert_eq!(result, Ok(true));
                    assert!(output.len() > 4);
                    // Only the dictionary and emitted output remain admitted.
                    assert!(budget.alloc_guard.current_bytes() < 32 * 1024);
                }
            }
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}
