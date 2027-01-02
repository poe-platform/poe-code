use super::{BUDGET, INVALID, MAX_METADATA, XMP_JPEG, uri};
use crate::xml::{self, Element, Node};
use std::collections::{BTreeSet, HashMap, HashSet};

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

fn extension_guid<'a>(
    element: &'a Element,
    scope: &mut Vec<(&'a str, &'a str)>,
    found: &mut Option<String>,
) -> Result<(), &'static str> {
    let saved = scope.len();
    namespaces(&element.attributes, scope)?;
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

// Hoist the bindings that save the most repeated namespace text. Count each
// declaration by identity first, so long URIs are not hashed per description.
fn common_namespaces(root: &Element, extra: &Element) -> Result<Element, &'static str> {
    fn count<'a>(
        element: &'a Element,
        scope: &mut Vec<usize>,
        bindings: &mut Vec<(&'a str, &'a str, usize)>,
    ) {
        let saved = scope.len();
        for (name, uri) in &element.attributes {
            if let Some(prefix) = if name == "xmlns" {
                Some("")
            } else {
                name.strip_prefix("xmlns:")
            } {
                scope.push(bindings.len());
                bindings.push((prefix, uri, 0));
            }
        }
        let (prefix, local) = element.name.split_once(':').unwrap_or(("", &element.name));
        let namespace = scope
            .iter()
            .rev()
            .find(|&&i| bindings[i].0 == prefix)
            .map(|&i| bindings[i].1)
            .unwrap_or("");
        if namespace == RDF && local == "Description" {
            let mut seen = HashSet::new();
            for &i in scope.iter().rev() {
                if seen.insert(bindings[i].0) {
                    bindings[i].2 += 1;
                }
            }
        } else {
            for child in &element.children {
                if let Node::Element(child) = child {
                    count(child, scope, bindings);
                }
            }
        }
        scope.truncate(saved);
    }
    let mut bindings = vec![("", "", 0)];
    count(root, &mut vec![0], &mut bindings);
    count(extra, &mut vec![0], &mut bindings);
    let mut weights = HashMap::new();
    for (prefix, uri, count) in bindings {
        *weights.entry((prefix, uri)).or_insert(0u64) +=
            (prefix.len() + uri.len() + 10) as u64 * count as u64;
    }
    let mut best = std::collections::BTreeMap::new();
    for ((prefix, uri), weight) in weights {
        let value = best.entry(prefix).or_insert((uri, weight));
        if weight > value.1 || (weight == value.1 && uri < value.0) {
            *value = (uri, weight);
        }
    }
    let mut selected: Vec<_> = best.into_iter().collect();
    selected.sort_by(|a, b| b.1.1.cmp(&a.1.1).then(a.0.cmp(b.0)));
    // Leave a slot for the RDF wrapper within the XML reader's attribute limit.
    selected.truncate(255);
    selected.sort_by_key(|item| item.0);
    let size: usize = selected
        .iter()
        .map(|(prefix, (uri, _))| prefix.len() + uri.len() + 10)
        .sum();
    if size > MAX_METADATA {
        return Err(BUDGET);
    }
    let mut shared: Vec<_> = selected
        .into_iter()
        .map(|(prefix, (uri, _))| (prefix.to_owned(), uri.to_owned()))
        .collect();
    let mut prefix = "rdf".to_owned();
    while shared.iter().any(|(key, uri)| key == &prefix && uri != RDF) {
        prefix.push('_');
    }
    if !shared.iter().any(|(key, _)| key == &prefix) {
        shared.push((prefix.clone(), RDF.to_owned()));
    }
    Ok(Element {
        name: format!("{prefix}:RDF"),
        attributes: shared
            .into_iter()
            .map(|(prefix, uri)| {
                (
                    if prefix.is_empty() {
                        "xmlns".to_owned()
                    } else {
                        format!("xmlns:{prefix}")
                    },
                    uri,
                )
            })
            .collect(),
        children: Vec::new(),
    })
}

// Keep conflicting bindings and XML language/base context local to a description.
fn descriptions(
    mut element: Element,
    parent: &[(&str, &str)],
    parent_context: &[(&str, &str)],
    shared: &[(&str, &str)],
    remaining: &mut usize,
    output: &mut Vec<Element>,
) -> Result<(), &'static str> {
    if let Some((_, value)) = element
        .attributes
        .iter_mut()
        .find(|(name, _)| name == "xml:base")
    {
        let parent = parent_context
            .iter()
            .rev()
            .find(|(name, _)| *name == "xml:base")
            .map_or("", |(_, value)| *value);
        let resolved = uri::resolve(parent, value)?;
        *remaining = remaining
            .checked_sub(resolved.len().saturating_sub(value.len()))
            .ok_or(BUDGET)?;
        *value = resolved;
    }
    let mut scope = parent.to_vec();
    let mut context = parent_context.to_vec();
    namespaces(&element.attributes, &mut scope)?;
    for (name, value) in &element.attributes {
        if matches!(name.as_str(), "xml:lang" | "xml:base") {
            context.push((name, value));
        }
    }
    if expanded(&element.name, &scope, false)? == (RDF, "Description") {
        let mut added = Vec::new();
        let mut seen = HashSet::new();
        for &(prefix, uri) in scope.iter().rev() {
            if !seen.insert(prefix)
                || shared
                    .iter()
                    .any(|&(key, value)| key == prefix && value == uri)
            {
                continue;
            }
            let name = if prefix.is_empty() {
                "xmlns".to_owned()
            } else {
                format!("xmlns:{prefix}")
            };
            if !element.attributes.iter().any(|(key, _)| key == &name) {
                *remaining = remaining
                    .checked_sub(name.len() + uri.len() + 4)
                    .ok_or(BUDGET)?;
                added.push((name, uri.to_owned()));
            }
        }
        for &(name, value) in context.iter().rev() {
            if !element
                .attributes
                .iter()
                .chain(&added)
                .any(|(key, _)| key == name)
            {
                *remaining = remaining
                    .checked_sub(name.len() + value.len() + 4)
                    .ok_or(BUDGET)?;
                added.push((name.to_owned(), value.to_owned()));
            }
        }
        element.attributes.retain(|(name, uri)| {
            let prefix = if name == "xmlns" {
                Some("")
            } else {
                name.strip_prefix("xmlns:")
            };
            !prefix.is_some_and(|prefix| {
                shared
                    .iter()
                    .any(|&(key, value)| key == prefix && value == uri)
            })
        });
        element.attributes.extend(added);
        // RDF IDs are document-local XML identifiers. Emit their resolved
        // resource URI so independent packets cannot create duplicate IDs.
        let identifier = {
            let mut local = shared.to_vec();
            namespaces(&element.attributes, &mut local)?;
            let mut identifier = None;
            for (index, (name, _)) in element.attributes.iter().enumerate() {
                if name != "xmlns"
                    && !name.starts_with("xmlns:")
                    && expanded(name, &local, true)? == (RDF, "ID")
                {
                    identifier = Some(index);
                    break;
                }
            }
            identifier
        };
        if let Some(index) = identifier {
            let value = uri::resolve(
                element.attribute("xml:base").unwrap_or(""),
                &format!("#{}", element.attributes[index].1),
            )?;
            let (name, original) = &mut element.attributes[index];
            *remaining = remaining
                .checked_sub(3 + value.len().saturating_sub(original.len()))
                .ok_or(BUDGET)?;
            name.truncate(name.len() - 2);
            name.push_str("about");
            *original = value;
        }
        // Adding a local namespace can exceed a full description's attribute
        // budget. RDF literal properties have an equivalent element form.
        while element.attributes.len() > 256 {
            let mut local = shared.to_vec();
            namespaces(&element.attributes, &mut local)?;
            let mut property = None;
            for (i, (name, _)) in element.attributes.iter().enumerate() {
                if name == "xmlns" || name.starts_with("xmlns:") {
                    continue;
                }
                let (uri, _) = expanded(name, &local, true)?;
                if uri != RDF && uri != XML {
                    property = Some(i);
                    break;
                }
            }
            let (name, value) = element.attributes.remove(property.ok_or(BUDGET)?);
            element.children.push(Node::Element(Element {
                name,
                attributes: Vec::new(),
                children: vec![Node::Text(value)],
            }));
        }
        output.push(element);
    } else {
        let name = expanded(&element.name, &scope, false)?;
        if name != (RDF, "RDF") && name != ("adobe:ns:meta/", "xmpmeta") {
            return Err(INVALID);
        }
        for child in element.children {
            match child {
                Node::Element(child) => {
                    descriptions(child, &scope, &context, shared, remaining, output)?
                }
                Node::Text(text) if text.trim().is_empty() => {}
                Node::Text(_) => return Err(INVALID),
            }
        }
    }
    Ok(())
}

fn subject(
    element: &Element,
    scope: &[(&str, &str)],
) -> Result<(&'static str, String), &'static str> {
    let base = element
        .attributes
        .iter()
        .find(|(name, _)| name == "xml:base")
        .map_or("", |(_, value)| value.as_str());
    for (name, text) in &element.attributes {
        if name != "xmlns" && !name.starts_with("xmlns:") {
            match expanded(name, scope, true)? {
                (RDF, "about") => return Ok(("about", uri::resolve(base, text)?)),
                (RDF, "nodeID") => return Ok(("nodeID", text.clone())),
                _ => {}
            }
        }
    }
    Ok(("about", uri::resolve(base, "")?))
}

fn collect_node_ids<'a>(
    element: &'a Element,
    scope: &mut Vec<(&'a str, &'a str)>,
    ids: &mut BTreeSet<&'a str>,
) -> Result<(), &'static str> {
    let saved = scope.len();
    namespaces(&element.attributes, scope)?;
    for (name, value) in &element.attributes {
        if name != "xmlns"
            && !name.starts_with("xmlns:")
            && expanded(name, scope, true)? == (RDF, "nodeID")
        {
            ids.insert(value);
        }
    }
    for child in &element.children {
        if let Node::Element(child) = child {
            collect_node_ids(child, scope, ids)?;
        }
    }
    scope.truncate(saved);
    Ok(())
}

fn rename_node_ids(
    element: &mut Element,
    parent: &[(&str, &str)],
    renames: &HashMap<String, String>,
) -> Result<(), &'static str> {
    let declarations: Vec<_> = element
        .attributes
        .iter()
        .filter(|(name, _)| name == "xmlns" || name.starts_with("xmlns:"))
        .cloned()
        .collect();
    let mut scope = parent.to_vec();
    namespaces(&declarations, &mut scope)?;
    for (name, value) in &mut element.attributes {
        if name != "xmlns"
            && !name.starts_with("xmlns:")
            && expanded(name, &scope, true)? == (RDF, "nodeID")
            && let Some(replacement) = renames.get(value)
        {
            *value = replacement.clone();
        }
    }
    for child in &mut element.children {
        if let Node::Element(child) = child {
            rename_node_ids(child, &scope, renames)?;
        }
    }
    Ok(())
}

pub(super) fn from_jpeg(
    standard: &[u8],
    segments: &[&[u8]],
    limit: usize,
) -> Result<Vec<u8>, &'static str> {
    let mut root = parse(standard)?;
    rewrite_element(&mut root, &[], None, true, false)?;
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
    rewrite_element(&mut extended, &[], None, true, false)?;
    let mut nested = None;
    extension_guid(&extended, &mut Vec::new(), &mut nested)?;
    if nested.is_some() {
        return Err(INVALID);
    }
    // Blank-node labels belong to their source RDF packet. Rename collisions
    // throughout the extension so definitions and references stay connected.
    let renames = {
        let mut original = BTreeSet::new();
        let mut extra = BTreeSet::new();
        collect_node_ids(&root, &mut Vec::new(), &mut original)?;
        collect_node_ids(&extended, &mut Vec::new(), &mut extra)?;
        let mut renames = HashMap::new();
        let mut next = 0;
        for id in original.intersection(&extra) {
            let replacement = loop {
                let candidate = format!("xmp_{next}");
                next += 1;
                if !original.contains(candidate.as_str()) && !extra.contains(candidate.as_str()) {
                    break candidate;
                }
            };
            renames.insert((*id).to_owned(), replacement);
        }
        renames
    };
    if !renames.is_empty() {
        rename_node_ids(&mut extended, &[], &renames)?;
    }
    let mut combined = common_namespaces(&root, &extended)?;
    let mut root_scope = Vec::new();
    namespaces(&combined.attributes, &mut root_scope)?;
    let mut remaining = MAX_METADATA;
    let mut original = Vec::new();
    let mut extra = Vec::new();
    descriptions(
        root,
        &[("", "")],
        &[],
        &root_scope,
        &mut remaining,
        &mut original,
    )?;
    descriptions(
        extended,
        &[("", "")],
        &[],
        &root_scope,
        &mut remaining,
        &mut extra,
    )?;
    // Intern long namespace strings once per declaration, then use small
    // IDs in property keys. Pointer keys are valid while both parsed trees live.
    let mut strings = HashMap::new();
    let mut pointers = HashMap::new();
    let mut id = |text: &str| {
        *pointers
            .entry((text.as_ptr(), text.len()))
            .or_insert_with(|| {
                let next = strings.len();
                *strings.entry(text.to_owned()).or_insert(next)
            })
    };
    let mut replaced = HashSet::new();
    let mut subjects = HashMap::new();
    for description in &extra {
        let mut scope = root_scope.clone();
        namespaces(&description.attributes, &mut scope)?;
        let next = subjects.len();
        let about = *subjects
            .entry(subject(description, &scope)?)
            .or_insert(next);
        for (name, _) in &description.attributes {
            if name == "xmlns" || name.starts_with("xmlns:") {
                continue;
            }
            let (uri, local) = expanded(name, &scope, true)?;
            if uri != RDF && uri != XML {
                replaced.insert((about, id(uri), local));
            }
        }
        for child in &description.children {
            if let Node::Element(child) = child {
                let mut child_scope = scope.clone();
                namespaces(&child.attributes, &mut child_scope)?;
                let (uri, local) = expanded(&child.name, &child_scope, false)?;
                replaced.insert((about, id(uri), local));
            }
        }
    }
    for description in &mut original {
        // Keep the namespace declarations stable while rebuilding attributes.
        let declarations: Vec<_> = description
            .attributes
            .iter()
            .filter(|(name, _)| name == "xmlns" || name.starts_with("xmlns:"))
            .cloned()
            .collect();
        let mut scope = root_scope.clone();
        namespaces(&declarations, &mut scope)?;
        let about = subjects.get(&subject(description, &scope)?).copied();
        let mut namespace_ids = HashMap::new();
        let mut remove = |uri: &str, local: &str| {
            let namespace = *namespace_ids
                .entry((uri.as_ptr(), uri.len()))
                .or_insert_with(|| strings.get(uri).copied());
            (uri == NOTE && local == "HasExtendedXMP")
                || about
                    .zip(namespace)
                    .is_some_and(|(about, namespace)| replaced.contains(&(about, namespace, local)))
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
                namespaces(&element.attributes, &mut child_scope)?;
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
    combined.children = original.into_iter().map(Node::Element).collect();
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
    scope: &[(&'b str, &'b str)],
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
        match scope.iter().rev().find(|(key, _)| *key == prefix) {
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

fn value(namespace: &str, name: &str, output: Option<(u32, u32, &str)>) -> Option<String> {
    let (width, height, mime) = output?;
    Some(match (namespace, name) {
        ("http://purl.org/dc/elements/1.1/", "format") => mime.into(),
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

fn namespaces<'a>(
    attributes: &'a [(String, String)],
    scope: &mut Vec<(&'a str, &'a str)>,
) -> Result<(), &'static str> {
    for (name, value) in attributes {
        if name == "xmlns" {
            scope.push(("", value));
        } else if let Some(prefix) = name.strip_prefix("xmlns:") {
            if prefix.is_empty()
                || prefix.contains(':')
                || prefix == "xmlns"
                || value.is_empty()
                || (prefix == "xml" && value != XML)
            {
                return Err(INVALID);
            }
            scope.push((prefix, value));
        }
    }
    Ok(())
}

fn rewrite_element(
    element: &mut Element,
    parent: &[(&str, &str)],
    output: Option<(u32, u32, &str)>,
    gps: bool,
    swap: bool,
) -> Result<bool, &'static str> {
    let declarations: Vec<_> = element
        .attributes
        .iter()
        .filter(|(name, _)| name == "xmlns" || name.starts_with("xmlns:"))
        .cloned()
        .collect();
    let mut scope = parent.to_vec();
    namespaces(&declarations, &mut scope)?;
    let (namespace, local) = expanded(&element.name, &scope, false)?;
    let removed = discard(namespace, local, gps, output.is_some());
    if !removed {
        let replacement = value(namespace, local, output);
        let local = local.to_owned();
        swap_name(&mut element.name, namespace, &local, swap);
        let mut names: HashMap<String, Vec<&str>> = HashMap::new();
        let mut attributes = Vec::new();
        for (mut name, mut text) in std::mem::take(&mut element.attributes) {
            if name == "xmlns" || name.starts_with("xmlns:") {
                attributes.push((name, text));
                continue;
            }
            let (namespace, local) = expanded(&name, &scope, true)?;
            let uris = names.entry(local.to_owned()).or_default();
            if uris.contains(&namespace) {
                return Err(INVALID);
            }
            uris.push(namespace);
            if replacement.is_some() || discard(namespace, local, gps, output.is_some()) {
                continue;
            }
            if let Some(new) = value(namespace, local, output) {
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
                    && !rewrite_element(child, &scope, output, gps, swap)?
                {
                    continue;
                }
                children.push(child);
            }
            element.children = children;
        }
    }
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
            .as_chunks::<2>()
            .0
            .iter()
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
    output: Option<(u32, u32, &str)>,
    gps: bool,
    swap: bool,
) -> Result<Vec<u8>, &'static str> {
    let mut root = parse(bytes)?;
    if !rewrite_element(&mut root, &[], output, gps, swap)? {
        return Err(INVALID);
    }
    let mut output = String::with_capacity(bytes.len());
    serialize(&root, &mut output)?;
    Ok(output.into_bytes())
}
