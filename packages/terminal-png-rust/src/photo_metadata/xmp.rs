use super::{BUDGET, INVALID, MAX_METADATA, XMP_JPEG};
use crate::xml::{self, Element, Node};

const TIFF: &str = "http://ns.adobe.com/tiff/1.0/";
const EXIF: &str = "http://ns.adobe.com/exif/1.0/";
const XMP: &str = "http://ns.adobe.com/xap/1.0/";
const PHOTOSHOP: &str = "http://ns.adobe.com/photoshop/1.0/";
const XML: &str = "http://www.w3.org/XML/1998/namespace";
const RDF: &str = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const NOTE: &str = "http://ns.adobe.com/xmp/note/";

fn digest(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut output = String::with_capacity(32);
    for byte in safe_bash_checksum_engine::md5_bytes(bytes) {
        write!(&mut output, "{byte:02X}").unwrap();
    }
    output
}

fn extension_guid(
    element: &Element,
    scope: &mut Vec<(String, String)>,
    found: &mut Option<String>,
) -> Result<(), &'static str> {
    let saved = scope.len();
    namespaces(element, scope)?;
    let mut take = |value: String| {
        if found.is_some() || value.len() != 32 || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(INVALID);
        }
        *found = Some(value.to_ascii_uppercase());
        Ok(())
    };
    if expanded(&element.name, scope, false)? == (NOTE, "HasExtendedXMP") {
        take(element.text().trim().to_owned())?;
    }
    for (name, value) in &element.attributes {
        if name != "xmlns"
            && !name.starts_with("xmlns:")
            && expanded(name, scope, true)? == (NOTE, "HasExtendedXMP")
        {
            take(value.trim().to_owned())?;
        }
    }
    for child in &element.children {
        if let Node::Element(child) = child {
            extension_guid(child, scope, found)?;
        }
    }
    scope.truncate(saved);
    Ok(())
}

// Move descriptions with their namespace and XML language/base context intact.
// Different packets routinely use the same prefix for different namespaces.
fn descriptions(
    mut element: Element,
    scope: &mut Vec<(String, String)>,
    context: &mut Vec<(String, String)>,
    output: &mut Vec<Element>,
) -> Result<(), &'static str> {
    let saved = scope.len();
    let saved_context = context.len();
    namespaces(&element, scope)?;
    for (name, value) in &element.attributes {
        if matches!(name.as_str(), "xml:lang" | "xml:base") {
            context.push((name.clone(), value.clone()));
        }
    }
    if expanded(&element.name, scope, false)? == (RDF, "Description") {
        for (prefix, uri) in scope.iter().rev() {
            let name = if prefix.is_empty() {
                "xmlns".to_owned()
            } else {
                format!("xmlns:{prefix}")
            };
            if !element.attributes.iter().any(|(key, _)| key == &name) {
                element.attributes.push((name, uri.clone()));
            }
        }
        for (name, value) in context.iter().rev() {
            if !element.attributes.iter().any(|(key, _)| key == name) {
                element.attributes.push((name.clone(), value.clone()));
            }
        }
        output.push(element);
    } else {
        let name = expanded(&element.name, scope, false)?;
        if name != (RDF, "RDF") && name != ("adobe:ns:meta/", "xmpmeta") {
            return Err(INVALID);
        }
        for child in element.children {
            match child {
                Node::Element(child) => descriptions(child, scope, context, output)?,
                Node::Text(text) if text.trim().is_empty() => {}
                Node::Text(_) => return Err(INVALID),
            }
        }
    }
    scope.truncate(saved);
    context.truncate(saved_context);
    Ok(())
}

fn subject(element: &Element, scope: &[(String, String)]) -> Result<String, &'static str> {
    for (name, text) in &element.attributes {
        if name != "xmlns"
            && !name.starts_with("xmlns:")
            && expanded(name, scope, true)? == (RDF, "about")
        {
            return Ok(text.clone());
        }
    }
    Ok(String::new())
}

pub(super) fn from_jpeg(
    standard: &[u8],
    segments: &[&[u8]],
    limit: usize,
) -> Result<Vec<u8>, &'static str> {
    let mut root = parse(standard)?;
    rewrite_element(&mut root, &mut Vec::new(), None, true, false)?;
    let mut guid = None;
    extension_guid(&root, &mut Vec::new(), &mut guid)?;
    let Some(guid) = guid else {
        return if segments.is_empty() {
            Ok(standard.to_vec())
        } else {
            Err(INVALID)
        };
    };
    let mut parts = Vec::new();
    let mut length = None;
    let mut bytes = 0usize;
    for segment in segments {
        let header = segment.get(..40).ok_or(INVALID)?;
        if !header[..32].eq_ignore_ascii_case(guid.as_bytes()) {
            return Err(INVALID);
        }
        let total = u32::from_be_bytes(header[32..36].try_into().unwrap()) as usize;
        if total == 0 || total > limit.min(MAX_METADATA) {
            return Err(BUDGET);
        }
        if length.is_some_and(|n| n != total) {
            return Err(INVALID);
        }
        length = Some(total);
        let offset = u32::from_be_bytes(header[36..40].try_into().unwrap()) as usize;
        let data = &segment[40..];
        if data.is_empty() || offset.checked_add(data.len()).is_none_or(|end| end > total) {
            return Err(INVALID);
        }
        bytes = bytes
            .checked_add(data.len())
            .filter(|&n| n <= total)
            .ok_or(INVALID)?;
        parts.push((offset, data));
    }
    if length != Some(bytes) {
        return Err(INVALID);
    }
    parts.sort_unstable_by_key(|(offset, _)| *offset);
    let mut packet = Vec::with_capacity(bytes);
    for (offset, data) in parts {
        if offset != packet.len() {
            return Err(INVALID);
        }
        packet.extend_from_slice(data);
    }
    if digest(&packet) != guid {
        return Err(INVALID);
    }
    let mut extended = parse(&packet)?;
    rewrite_element(&mut extended, &mut Vec::new(), None, true, false)?;
    let mut nested = None;
    extension_guid(&extended, &mut Vec::new(), &mut nested)?;
    if nested.is_some() {
        return Err(INVALID);
    }
    let mut original = Vec::new();
    let mut extra = Vec::new();
    descriptions(root, &mut Vec::new(), &mut Vec::new(), &mut original)?;
    descriptions(extended, &mut Vec::new(), &mut Vec::new(), &mut extra)?;
    let mut replaced = std::collections::HashSet::new();
    for description in &extra {
        let mut scope = Vec::new();
        namespaces(description, &mut scope)?;
        let about = subject(description, &scope)?;
        for (name, _) in &description.attributes {
            if name == "xmlns" || name.starts_with("xmlns:") {
                continue;
            }
            let (uri, local) = expanded(name, &scope, true)?;
            if uri != RDF && uri != XML {
                replaced.insert((about.clone(), uri.to_owned(), local.to_owned()));
            }
        }
        for child in &description.children {
            if let Node::Element(child) = child {
                let mut child_scope = scope.clone();
                namespaces(child, &mut child_scope)?;
                let (uri, local) = expanded(&child.name, &child_scope, false)?;
                replaced.insert((about.clone(), uri.to_owned(), local.to_owned()));
            }
        }
    }
    for description in &mut original {
        let mut scope = Vec::new();
        namespaces(description, &mut scope)?;
        let about = subject(description, &scope)?;
        let remove = |uri: &str, local: &str| {
            (uri == NOTE && local == "HasExtendedXMP")
                || replaced.contains(&(about.clone(), uri.to_owned(), local.to_owned()))
        };
        let mut attributes = Vec::new();
        for (name, text) in std::mem::take(&mut description.attributes) {
            if name == "xmlns" || name.starts_with("xmlns:") || {
                let (uri, local) = expanded(&name, &scope, true)?;
                !remove(uri, local)
            } {
                attributes.push((name, text));
            }
        }
        description.attributes = attributes;
        let mut children = Vec::new();
        for child in std::mem::take(&mut description.children) {
            if let Node::Element(ref element) = child {
                let mut child_scope = scope.clone();
                namespaces(element, &mut child_scope)?;
                let (uri, local) = expanded(&element.name, &child_scope, false)?;
                if remove(uri, local) {
                    continue;
                }
            }
            children.push(child);
        }
        description.children = children;
    }
    original.extend(extra);
    let combined = Element {
        name: "rdf:RDF".into(),
        attributes: vec![("xmlns:rdf".into(), RDF.into())],
        children: original.into_iter().map(Node::Element).collect(),
    };
    let mut output = String::new();
    serialize(&combined, &mut output)?;
    if output.len() > limit {
        return Err(BUDGET);
    }
    Ok(output.into_bytes())
}

pub(super) fn write_jpeg(
    output: &mut Vec<u8>,
    bytes: &[u8],
    limit: usize,
) -> Result<(), &'static str> {
    let mut append = |prefix: &[u8], data: &[u8]| {
        let size = prefix.len() + data.len() + 2;
        if size > u16::MAX as usize || output.len().checked_add(size + 2).is_none_or(|n| n > limit)
        {
            return Err(BUDGET);
        }
        output.extend(b"\xff\xe1");
        output.extend((size as u16).to_be_bytes());
        output.extend(prefix);
        output.extend(data);
        Ok(())
    };
    if bytes.len() + XMP_JPEG.len() + 2 <= u16::MAX as usize {
        return append(XMP_JPEG, bytes);
    }
    let guid = digest(bytes);
    let standard = format!(
        "<rdf:RDF xmlns:rdf=\"{RDF}\" xmlns:n=\"{NOTE}\"><rdf:Description rdf:about=\"\" n:HasExtendedXMP=\"{guid}\"/></rdf:RDF>"
    );
    append(XMP_JPEG, standard.as_bytes())?;
    let mut prefix = b"http://ns.adobe.com/xmp/extension/\0".to_vec();
    prefix.extend(guid.as_bytes());
    prefix.extend((bytes.len() as u32).to_be_bytes());
    prefix.extend([0; 4]);
    let chunk = u16::MAX as usize - 2 - prefix.len();
    for (i, part) in bytes.chunks(chunk).enumerate() {
        let end = prefix.len();
        prefix[end - 4..].copy_from_slice(&((i * chunk) as u32).to_be_bytes());
        append(&prefix, part)?;
    }
    Ok(())
}

fn expanded<'a, 'b>(
    name: &'a str,
    scope: &'b [(String, String)],
    attribute: bool,
) -> Result<(&'b str, &'a str), &'static str> {
    let (prefix, local) = name.split_once(':').unwrap_or(("", name));
    if local.is_empty() || local.contains(':') {
        return Err(INVALID);
    }
    let namespace = if prefix == "xml" {
        XML
    } else if prefix.is_empty() && attribute {
        ""
    } else {
        match scope.iter().rev().find(|(key, _)| key == prefix) {
            Some((_, uri)) => uri,
            None if prefix.is_empty() => "",
            None => return Err(INVALID),
        }
    };
    Ok((namespace, local))
}

fn discard(namespace: &str, name: &str, gps: bool, edited: bool) -> bool {
    (!gps
        && name.starts_with("GPS")
        && matches!(
            namespace,
            EXIF | "http://cipa.jp/exif/1.0/"
                | "http://ns.adobe.com/exif/1.0/aux/"
                | "http://iptc.org/std/Iptc4xmpExt/2008-02-29/"
        ))
        || (edited
            && ((namespace == XMP && name == "Thumbnails")
                || (namespace == EXIF
                    && matches!(name, "ComponentsConfiguration" | "CompressedBitsPerPixel"))
                || (namespace == TIFF
                    && matches!(
                        name,
                        "Compression" | "BitsPerSample" | "SamplesPerPixel" | "PlanarConfiguration"
                    ))))
}

fn value(namespace: &str, name: &str, dimensions: Option<(u32, u32)>) -> Option<String> {
    let (width, height) = dimensions?;
    Some(match (namespace, name) {
        (TIFF, "Orientation") | (EXIF, "ColorSpace") => "1".into(),
        (TIFF, "ImageWidth") | (EXIF, "PixelXDimension") => width.to_string(),
        (TIFF, "ImageLength") | (EXIF, "PixelYDimension") => height.to_string(),
        (TIFF, "PhotometricInterpretation") => "2".into(),
        (PHOTOSHOP, "ColorMode") => "3".into(),
        (PHOTOSHOP, "ICCProfile") => "sRGB".into(),
        _ => return None,
    })
}

fn swap_name(name: &mut String, namespace: &str, local: &str, swap: bool) {
    if swap && namespace == TIFF && matches!(local, "XResolution" | "YResolution") {
        let start = name.len() - local.len();
        name.replace_range(
            start..,
            if local == "XResolution" {
                "YResolution"
            } else {
                "XResolution"
            },
        );
    }
}

fn namespaces(element: &Element, scope: &mut Vec<(String, String)>) -> Result<(), &'static str> {
    for (name, value) in &element.attributes {
        if name == "xmlns" {
            scope.push((String::new(), value.clone()));
        } else if let Some(prefix) = name.strip_prefix("xmlns:") {
            if prefix.is_empty()
                || prefix.contains(':')
                || prefix == "xmlns"
                || value.is_empty()
                || (prefix == "xml" && value != XML)
            {
                return Err(INVALID);
            }
            scope.push((prefix.to_owned(), value.clone()));
        }
    }
    Ok(())
}

fn rewrite_element(
    element: &mut Element,
    scope: &mut Vec<(String, String)>,
    dimensions: Option<(u32, u32)>,
    gps: bool,
    swap: bool,
) -> Result<bool, &'static str> {
    let saved = scope.len();
    namespaces(element, scope)?;
    let (namespace, local) = expanded(&element.name, scope, false)?;
    let removed = discard(namespace, local, gps, dimensions.is_some());
    if !removed {
        let replacement = value(namespace, local, dimensions);
        let local = local.to_owned();
        swap_name(&mut element.name, namespace, &local, swap);
        let mut names = Vec::new();
        let mut attributes = Vec::new();
        for (mut name, mut text) in std::mem::take(&mut element.attributes) {
            if name == "xmlns" || name.starts_with("xmlns:") {
                attributes.push((name, text));
                continue;
            }
            let (namespace, local) = expanded(&name, scope, true)?;
            if names
                .iter()
                .any(|(uri, key)| uri == namespace && key == local)
            {
                return Err(INVALID);
            }
            names.push((namespace.to_owned(), local.to_owned()));
            if replacement.is_some() || discard(namespace, local, gps, dimensions.is_some()) {
                continue;
            }
            if let Some(new) = value(namespace, local, dimensions) {
                text = new;
            }
            let local = local.to_owned();
            swap_name(&mut name, namespace, &local, swap);
            attributes.push((name, text));
        }
        element.attributes = attributes;
        if let Some(text) = replacement {
            element.children = vec![Node::Text(text)];
        } else {
            let mut children = Vec::new();
            for mut child in std::mem::take(&mut element.children) {
                if let Node::Element(ref mut child) = child
                    && !rewrite_element(child, scope, dimensions, gps, swap)?
                {
                    continue;
                }
                children.push(child);
            }
            element.children = children;
        }
    }
    scope.truncate(saved);
    Ok(!removed)
}

fn escaped(output: &mut String, text: &str, attribute: bool) {
    for ch in text.chars() {
        match ch {
            '&' => output.push_str("&amp;"),
            '<' => output.push_str("&lt;"),
            '>' => output.push_str("&gt;"),
            '"' if attribute => output.push_str("&quot;"),
            '\r' => output.push_str("&#13;"),
            '\n' if attribute => output.push_str("&#10;"),
            '\t' if attribute => output.push_str("&#9;"),
            ch => output.push(ch),
        }
    }
}
fn serialize(element: &Element, output: &mut String) -> Result<(), &'static str> {
    output.push('<');
    output.push_str(&element.name);
    for (name, value) in &element.attributes {
        output.push(' ');
        output.push_str(name);
        output.push_str("=\"");
        escaped(output, value, true);
        output.push('"');
    }
    output.push('>');
    for child in &element.children {
        match child {
            Node::Text(text) => escaped(output, text, false),
            Node::Element(child) => serialize(child, output)?,
        }
        if output.len() > MAX_METADATA {
            return Err(BUDGET);
        }
    }
    output.push_str("</");
    output.push_str(&element.name);
    output.push('>');
    if output.len() > MAX_METADATA {
        return Err(BUDGET);
    }
    Ok(())
}

fn parse(bytes: &[u8]) -> Result<Element, &'static str> {
    if bytes.len() > MAX_METADATA {
        return Err(BUDGET);
    }
    let text = if bytes.starts_with(b"\xff\xfe") || bytes.starts_with(b"\xfe\xff") {
        let little = bytes[0] == 255;
        if !bytes.len().is_multiple_of(2) {
            return Err(INVALID);
        }
        let words = bytes[2..]
            .chunks_exact(2)
            .map(|b| {
                if little {
                    u16::from_le_bytes([b[0], b[1]])
                } else {
                    u16::from_be_bytes([b[0], b[1]])
                }
            })
            .collect::<Vec<_>>();
        std::borrow::Cow::Owned(String::from_utf16(&words).map_err(|_| INVALID)?)
    } else {
        std::borrow::Cow::Borrowed(std::str::from_utf8(bytes).map_err(|_| INVALID)?)
    };
    if text.chars().any(
        |c| matches!(c,'\0'..='\u{8}'|'\u{b}'|'\u{c}'|'\u{e}'..='\u{1f}'|'\u{fffe}'|'\u{ffff}'),
    ) {
        return Err(INVALID);
    }
    xml::parse(&text).map_err(|_| INVALID)
}

pub(super) fn rewrite(
    bytes: &[u8],
    dimensions: Option<(u32, u32)>,
    gps: bool,
    swap: bool,
) -> Result<Vec<u8>, &'static str> {
    let mut root = parse(bytes)?;
    if !rewrite_element(&mut root, &mut Vec::new(), dimensions, gps, swap)? {
        return Err(INVALID);
    }
    let mut output = String::with_capacity(bytes.len());
    serialize(&root, &mut output)?;
    Ok(output.into_bytes())
}
