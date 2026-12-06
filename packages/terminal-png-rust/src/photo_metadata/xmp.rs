use super::{BUDGET, INVALID, MAX_EXIF};
use crate::xml::{self, Element, Node};

const TIFF: &str = "http://ns.adobe.com/tiff/1.0/";
const EXIF: &str = "http://ns.adobe.com/exif/1.0/";
const XMP: &str = "http://ns.adobe.com/xap/1.0/";
const PHOTOSHOP: &str = "http://ns.adobe.com/photoshop/1.0/";
const XML: &str = "http://www.w3.org/XML/1998/namespace";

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

fn rewrite_element(
    element: &mut Element,
    scope: &mut Vec<(String, String)>,
    dimensions: Option<(u32, u32)>,
    gps: bool,
    swap: bool,
) -> Result<bool, &'static str> {
    let saved = scope.len();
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
        if output.len() > MAX_EXIF {
            return Err(BUDGET);
        }
    }
    output.push_str("</");
    output.push_str(&element.name);
    output.push('>');
    if output.len() > MAX_EXIF {
        return Err(BUDGET);
    }
    Ok(())
}

pub(super) fn rewrite(
    bytes: &[u8],
    dimensions: Option<(u32, u32)>,
    gps: bool,
    swap: bool,
) -> Result<Vec<u8>, &'static str> {
    if bytes.len() > MAX_EXIF {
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
    let mut root = xml::parse(&text).map_err(|_| INVALID)?;
    if !rewrite_element(&mut root, &mut Vec::new(), dimensions, gps, swap)? {
        return Err(INVALID);
    }
    let mut output = String::with_capacity(bytes.len());
    serialize(&root, &mut output)?;
    Ok(output.into_bytes())
}
