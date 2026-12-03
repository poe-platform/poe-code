//! SVG masks become isolated PDF transparency groups, retaining vector content.
use super::*;
pub(super) struct Mask {
    pub bounds: [f64; 4],
    pub content: Vec<String>,
    pub mask: Vec<String>,
    pub alpha: bool,
}
pub(super) fn reference<'a>(
    source: &str,
    definitions: &BTreeMap<String, &'a SvgEl>,
    kind: &str,
) -> Result<&'a SvgEl, String> {
    let value = source
        .trim()
        .strip_prefix("url(")
        .and_then(|v| v.strip_suffix(')'))
        .ok_or("Expected a local SVG effect URL")?
        .trim();
    let value = if value.starts_with(['\'', '"']) {
        let quote = value.chars().next().unwrap();
        value
            .strip_prefix(quote)
            .unwrap()
            .strip_suffix(quote)
            .ok_or("Invalid SVG effect URL")?
    } else {
        value
    };
    let id = value
        .strip_prefix('#')
        .ok_or("Expected a local SVG effect URL")?;
    let node = *definitions.get(id).ok_or("Missing SVG effect definition")?;
    if node.name.rsplit(':').next() != Some(kind)
        && !(kind == "gradient"
            && matches!(
                node.name.rsplit(':').next(),
                Some("linearGradient" | "radialGradient")
            ))
        && !(kind == "paint" && matches!(node.name.rsplit(':').next(), Some("linearGradient" | "radialGradient" | "pattern")))
    {
        return Err(format!("Expected SVG {kind} definition"));
    }
    Ok(node)
}
pub(super) fn region(
    attrs: &BTreeMap<String, String>,
    units: &str,
    bbox: Option<[f64; 4]>,
    viewport: [f64; 2],
) -> Result<Option<[f64; 4]>, String> {
    let object = match attrs.get(units).map(String::as_str) {
        None | Some("objectBoundingBox") => true,
        Some("userSpaceOnUse") => false,
        _ => return Err(format!("Unsupported SVG {units}")),
    };
    let reference = if object {
        let Some(b) = bbox else { return Ok(None) };
        if b[2] <= b[0] || b[3] <= b[1] {
            return Ok(None);
        }
        b
    } else {
        [0., 0., viewport[0], viewport[1]]
    };
    let mut values = [0.; 4];
    for (i, key) in ["x", "y", "width", "height"].iter().enumerate() {
        let axis = i % 2;
        let extent = reference[axis + 2] - reference[axis];
        let default = if i < 2 { -0.1 } else { 1.2 };
        values[i] = if object {
            length(attrs.get(*key), default, 1.)? * extent
        } else {
            length(attrs.get(*key), default * extent, extent)?
        };
        if i < 2 && object {
            values[i] += reference[axis];
        }
    }
    if values.iter().any(|v| !v.is_finite()) || values[2] < 0. || values[3] < 0. {
        return Err("Invalid SVG effect region".into());
    }
    if values[2] == 0. || values[3] == 0. {
        return Ok(None);
    }
    let bounds = [
        values[0],
        values[1],
        values[0] + values[2],
        values[1] + values[3],
    ];
    if bounds.iter().any(|v| !v.is_finite()) {
        return Err("SVG effect region exceeds numeric range".into());
    }
    Ok(Some(bounds))
}
pub(super) fn grayscale(ops: &mut [String]) -> Result<(), String> {
    for value in ops {
        let Some((numbers, operator)) = value.rsplit_once(' ') else {
            continue;
        };
        if matches!(operator, "rg" | "RG") {
            let rgb = svg_numbers(numbers)?;
            let gray = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
            *value = op(&[gray, gray, gray], operator);
        }
    }
    Ok(())
}
pub(super) fn stream(fields: &str, ops: &[String], work: &mut usize) -> Result<Vec<u8>, String> {
    let cost = ops.iter().map(|v| v.len() + 1).sum();
    *work = work.checked_sub(cost).ok_or("SVG masks exceed limit")?;
    let data = crate::commands::codecs::zlib_compress(ops.join("\n").as_bytes());
    let mut result = format!(
        "<< {fields} /Filter /FlateDecode /Length {} >>\nstream\n",
        data.len()
    )
    .into_bytes();
    result.extend(data);
    result.extend(b"\nendstream");
    Ok(result)
}
pub(super) fn objects(
    masks: Vec<Mask>,
    first: usize,
    work: &mut usize,
) -> Result<(String, String, Vec<Vec<u8>>), String> {
    let mut forms = String::new();
    let mut states = String::new();
    let mut objects = Vec::new();
    for (index, mask) in masks.into_iter().enumerate() {
        let id = first + objects.len();
        forms.push_str(&format!("/M{index} {} 0 R\n", id + 1));
        states.push_str(&format!("/MS{index} {} 0 R\n", id + 2));
        let bbox = mask.bounds.map(num).join(" ");
        let fields = format!(
            "/Type /XObject /Subtype /Form /BBox [{bbox}] /Group << /S /Transparency /I true /K false /CS /DeviceRGB >> /Resources 6 0 R"
        );
        objects.push(stream(&fields, &mask.mask, work)?);
        objects.push(stream(&fields, &mask.content, work)?);
        objects.push(
            format!(
                "<< /Type /ExtGState /SMask << /S /{} /G {id} 0 R >> >>",
                if mask.alpha { "Alpha" } else { "Luminosity" }
            )
            .into_bytes(),
        );
    }
    Ok((forms, states, objects))
}
