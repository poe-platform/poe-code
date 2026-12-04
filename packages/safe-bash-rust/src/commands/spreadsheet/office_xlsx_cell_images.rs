//! Excel's _localImage rich values, exercised against XlsxWriter's original
//! embed_image fixtures (BSD-2-Clause, LICENSE.XlsxWriter).
use super::super::FormulaImage;
use super::{attr, elements, text, xml};
use std::{collections::BTreeMap, sync::Arc};

pub(in super::super) fn image_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else if bytes.starts_with(b"BM") {
        Some("image/bmp")
    } else {
        None
    }
}

pub(in super::super) fn read_images(
    metadata: &[xml::Node],
    values: &[xml::Node],
    structures: &[xml::Node],
    entries: &BTreeMap<String, Vec<u8>>,
    path: Option<&str>,
    work: &mut usize,
) -> Result<Vec<Option<Arc<FormulaImage>>>, String> {
    let structures = elements(structures, "s");
    if !structures
        .iter()
        .any(|s| attr(s, "t") == Some("_localImage"))
    {
        return Ok(Vec::new());
    }
    let invalid = "Invalid in-cell image metadata";
    let mut parse = |path: &str| -> Result<Vec<xml::Node>, String> {
        let bytes = entries
            .get(path.trim_start_matches('/'))
            .ok_or("Missing in-cell image part")?;
        *work = work
            .checked_sub(bytes.len().saturating_mul(16))
            .ok_or("In-cell images exceed their limit")?;
        let source = super::super::office_xml::decode(bytes)?;
        Ok(xml::parse(&source, None, None)?.nodes)
    };
    let path = path.ok_or("Missing in-cell image relationships")?;
    let relations = parse(path)?;
    let (directory, file) = path.rsplit_once('/').ok_or(invalid)?;
    let targets = parse(&format!("{directory}/_rels/{file}.rels"))?;
    let mut ids = BTreeMap::new();
    for relation in elements(&targets, "Relationship") {
        let id = attr(relation, "Id").ok_or(invalid)?;
        if ids.insert(id, relation).is_some() {
            return Err(invalid.into());
        }
    }
    let mut sources = Vec::new();
    for relation in elements(&relations, "rel") {
        let target = ids
            .get(attr(relation, "id").ok_or(invalid)?)
            .ok_or(invalid)?;
        if !attr(target, "Type").is_some_and(|t| t.ends_with("/image"))
            || !matches!(attr(target, "TargetMode"), None | Some("Internal"))
        {
            return Err("Unsupported in-cell image relationship".into());
        }
        let target =
            crate::vfs::resolve_posix_path(directory, attr(target, "Target").ok_or(invalid)?);
        let bytes = entries
            .get(target.trim_start_matches('/'))
            .ok_or("Missing in-cell image data")?;
        *work = work
            .checked_sub(bytes.len().saturating_mul(4).saturating_add(128))
            .ok_or("In-cell images exceed their limit")?;
        let kind = image_type(bytes).ok_or("Unsupported in-cell image format")?;
        sources.push(format!(
            "data:{kind};base64,{}",
            crate::commands::archive::base64_encode(bytes)
        ));
    }
    let mut images = Vec::new();
    for value in elements(values, "rv") {
        let structure = attr(value, "s")
            .and_then(|s| s.parse::<usize>().ok())
            .and_then(|i| structures.get(i))
            .ok_or(invalid)?;
        if attr(structure, "t") != Some("_localImage") {
            images.push(None);
            continue;
        }
        let keys = elements(&structure.children, "k");
        let data = elements(&value.children, "v");
        if keys.len() != data.len() {
            return Err(invalid.into());
        }
        let mut fields = BTreeMap::new();
        for (key, value) in keys.iter().zip(data) {
            let name = attr(key, "n").ok_or(invalid)?;
            if !matches!(name, "_rvRel:LocalImageIdentifier" | "CalcOrigin" | "Text")
                || fields.insert(name, text(value)).is_some()
            {
                return Err("Unsupported in-cell image field".into());
            }
        }
        let source = fields
            .get("_rvRel:LocalImageIdentifier")
            .and_then(|v| v.parse::<usize>().ok())
            .and_then(|i| sources.get(i))
            .ok_or(invalid)?;
        let decorative = match fields.get("CalcOrigin").map(String::as_str) {
            Some("5") => false,
            Some("6") => true,
            _ => return Err("Unsupported in-cell image origin".into()),
        };
        let mut identity = None;
        for child in &value.children {
            if let xml::Node::Element(child) = child
                && child.namespace == super::IMAGE_IDENTITY_NS
                && child.tag.rsplit(':').next() == Some("identity") {
                if identity.is_some() { return Err("Duplicate image record identity".into()); }
                let encoded = child.attrs.iter().find(|(name,_)|name=="value").map(|(_,value)|value.as_str()).ok_or(invalid)?;
                identity = Some(FormulaImage::read_identity(encoded)?);
            }
        }
        let alt_text = fields.remove("Text").unwrap_or_default();
        *work = work
            .checked_sub(
                source
                    .len()
                    .saturating_add(alt_text.len())
                    .saturating_add(128),
            )
            .ok_or("In-cell images exceed their limit")?;
        images.push(Some(Arc::new(FormulaImage {
            source: source.clone(),
            identity,
            resolved: None,
            alt_text,
            decorative,
            sizing: 0,
            height: None,
            width: None,
        })));
    }
    let indices = super::indices(metadata);
    let types = elements(metadata, "metadataType");
    for (block, index) in elements(metadata, "valueMetadata")
        .iter()
        .flat_map(|v| elements(&v.children, "bk"))
        .zip(&indices)
    {
        let rich = elements(&block.children, "rc").iter().any(|r| {
            attr(r, "t")
                .and_then(|s| s.parse::<usize>().ok())
                .and_then(|i| i.checked_sub(1))
                .and_then(|i| types.get(i))
                .is_some_and(|t| attr(t, "name") == Some("XLRICHVALUE"))
        });
        if rich && index.is_none_or(|i| i >= images.len()) {
            return Err(invalid.into());
        }
    }
    if indices.is_empty() {
        return Err(invalid.into());
    }
    Ok(indices
        .into_iter()
        .map(|i| i.and_then(|i| images.get(i)).cloned().flatten())
        .collect())
}
