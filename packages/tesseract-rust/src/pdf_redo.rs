//! Rewrite page-local copies so shared forms and unselected pages remain intact.
use super::{PdfOutput, inherited};
use lopdf::{
    Dictionary, Document, Object, ObjectId, Stream,
    content::{Content, Operation},
};

pub(super) fn page(
    doc: &mut Document,
    id: ObjectId,
    hide_visible: bool,
    limit: usize,
) -> Result<(), String> {
    let resources = inherited(doc, id, b"Resources")?
        .map(|v| v.as_dict().cloned())
        .transpose()
        .map_err(|e| e.to_string())?
        .unwrap_or_default();
    let data = doc.get_page_content(id).map_err(|e| e.to_string())?;
    let mut remaining = limit;
    let (data, resources) = rewrite(doc, data, resources, hide_visible, 0, 0, &mut remaining)?;
    let content = doc.add_object(Stream::new(Dictionary::new(), data));
    let page = doc.get_dictionary_mut(id).map_err(|e| e.to_string())?;
    page.set("Contents", content);
    page.set("Resources", resources);
    Ok(())
}

fn rewrite(
    doc: &mut Document,
    data: Vec<u8>,
    mut resources: Dictionary,
    hide_visible: bool,
    mut mode: i64,
    depth: usize,
    remaining: &mut usize,
) -> Result<(Vec<u8>, Dictionary), String> {
    if depth > 64 {
        return Err("PDF resource depth limit exceeded".into());
    }
    *remaining = remaining
        .checked_sub(data.len())
        .ok_or("PDF content byte limit exceeded")?;
    let content = Content::decode(&data).map_err(|e| e.to_string())?;
    let mut xobjects = resources
        .get(b"XObject")
        .ok()
        .map(|v| doc.dereference(v).and_then(|(_, v)| v.as_dict()).cloned())
        .transpose()
        .map_err(|e| e.to_string())?
        .unwrap_or_default();
    let mut output = Vec::new();
    let mut stack = Vec::new();
    let mut removed_advance = false;
    for mut op in content.operations {
        match op.operator.as_str() {
            "q" => stack.push(mode),
            "Q" => {
                if let Some(saved) = stack.pop() {
                    mode = saved;
                }
            }
            "Tr" => {
                mode = op
                    .operands
                    .first()
                    .ok_or("Missing text rendering mode")?
                    .as_i64()
                    .map_err(|e| e.to_string())?
            }
            "BT" | "Tm" | "Td" | "TD" | "T*" => removed_advance = false,
            "Do" => {
                let name = op
                    .operands
                    .first()
                    .ok_or("Missing PDF form name")?
                    .as_name()
                    .map_err(|e| e.to_string())?;
                if let Ok(value) = xobjects.get(name) {
                    let object = doc.dereference(value).map_err(|e| e.to_string())?.1.clone();
                    if let Ok(stream) = object.as_stream()
                        && stream.dict.get(b"Subtype").and_then(Object::as_name).ok()
                            == Some(b"Form")
                    {
                        let form_resources = stream
                            .dict
                            .get(b"Resources")
                            .ok()
                            .map(|v| doc.dereference(v).and_then(|(_, v)| v.as_dict()).cloned())
                            .transpose()
                            .map_err(|e| e.to_string())?
                            .unwrap_or_else(|| resources.clone());
                        let (bytes, form_resources) = rewrite(
                            doc,
                            stream.get_plain_content().map_err(|e| e.to_string())?,
                            form_resources,
                            hide_visible,
                            mode,
                            depth + 1,
                            remaining,
                        )?;
                        let mut form = stream.clone();
                        form.set_plain_content(bytes);
                        form.dict.set("Resources", form_resources);
                        let new_id = doc.add_object(form);
                        let new_name = format!("PoeRedo{}", new_id.0);
                        xobjects.set(new_name.as_bytes(), new_id);
                        op.operands[0] = Object::Name(new_name.into_bytes());
                    }
                }
            }
            "Tj" | "TJ" | "'" | "\"" => {
                if mode >= 4 {
                    return Err("Redo OCR cannot remove text used as a clipping path".into());
                }
                if matches!(op.operator.as_str(), "'" | "\"") {
                    removed_advance = false;
                }
                if mode == 3 || hide_visible {
                    // Quote operators also update spacing and the text line matrix.
                    if op.operator == "\"" {
                        if op.operands.len() != 3 {
                            return Err("Invalid PDF text operator".into());
                        }
                        output.push(Operation::new("Tw", vec![op.operands[0].clone()]));
                        output.push(Operation::new("Tc", vec![op.operands[1].clone()]));
                    }
                    if matches!(op.operator.as_str(), "'" | "\"") {
                        output.push(Operation::new("T*", vec![]));
                    }
                    removed_advance = true;
                    continue;
                }
                // Most OCR layers use independent text objects/positions. Refuse an
                // interleaved relative position rather than shifting visible text.
                if removed_advance {
                    return Err(
                        "Redo OCR requires an explicit position after invisible text".into(),
                    );
                }
            }
            _ => {}
        }
        output.push(op);
    }
    if !xobjects.is_empty() {
        resources.set("XObject", xobjects);
    }
    Ok((
        Content { operations: output }
            .encode()
            .map_err(|e| e.to_string())?,
        resources,
    ))
}

pub(super) fn render_input(
    doc: &Document,
    pages: &[ObjectId],
    limit: usize,
) -> Result<Vec<u8>, String> {
    let mut masked = doc.clone();
    for &id in pages {
        page(&mut masked, id, true, limit)?;
    }
    masked.prune_objects();
    let mut output = PdfOutput {
        bytes: Vec::new(),
        remaining: limit,
    };
    masked.save_to(&mut output).map_err(|e| e.to_string())?;
    Ok(output.bytes)
}
