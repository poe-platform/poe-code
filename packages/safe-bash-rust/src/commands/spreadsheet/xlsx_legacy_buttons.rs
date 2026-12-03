//! Legacy Excel buttons remain authored VML; macro assignments are inert data.
//! Notes are kept in the editable comment model and regenerated separately.
use crate::commands::{
    spreadsheet::{xml_attribute as attr, xml_elements as elements, xml_text as text},
    structured::{
        self,
        xml::{self, Element, Node},
    },
};

const VML: &str = "urn:schemas-microsoft-com:vml";
const EXCEL: &str = "urn:schemas-microsoft-com:office:excel";
const LIMIT: &str = "Legacy buttons exceed workbook limit";
use super::super::{DrawingAnchor, DrawingMarker};

fn local(e: &Element) -> &str {
    e.tag.rsplit(':').next().unwrap_or(&e.tag)
}

fn parse(source: &str, work: &mut usize) -> Result<Element, String> {
    *work = work
        .checked_sub(source.len().checked_mul(32).ok_or(LIMIT)?)
        .ok_or(LIMIT)?;
    xml::parse(source, None, None)?
        .nodes
        .into_iter()
        .find_map(|n| match n {
            Node::Element(e) if local(&e) == "xml" => Some(e),
            _ => None,
        })
        .ok_or_else(|| "Invalid legacy drawing XML".into())
}

fn serialize(root: &Element, work: &mut usize) -> Result<String, String> {
    let mut output = xml::EncodedOutput {
        bytes: Vec::new(),
        encoding: None,
        limit: *work,
    };
    structured::serialize_xml_pretty(root, false, false, xml::Escaping::Unicode, &mut output)
        .map_err(|_| LIMIT)?;
    *work = work.checked_sub(output.bytes.len()).ok_or(LIMIT)?;
    String::from_utf8(output.bytes).map_err(|_| "Invalid legacy drawing XML".into())
}

fn client(shape: &Element) -> Option<&Element> {
    shape.children.iter().find_map(|n| match n {
        Node::Element(e) if e.namespace == EXCEL && local(e) == "ClientData" => Some(e),
        _ => None,
    })
}

fn anchor(data: &Element) -> Result<[i64; 8], String> {
    let value = elements(&data.children, "Anchor");
    if value.len() != 1 || value[0].namespace != EXCEL {
        return Err("Missing legacy button anchor".into());
    }
    let values = text(value[0])
        .split(',')
        .map(|s| s.trim().parse::<i64>())
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "Invalid legacy button anchor")?;
    let values: [i64; 8] = values
        .try_into()
        .map_err(|_| "Invalid legacy button anchor")?;
    if values.iter().any(|&v| v < 0)
        || values[0] >= 16384
        || values[4] >= 16384
        || values[2] >= 1048576
        || values[6] >= 1048576
        || values[0] > values[4]
        || values[2] > values[6]
        || [1, 3, 5, 7].iter().any(|&i| values[i] > i64::MAX / 9525)
    {
        return Err("Invalid legacy button anchor".into());
    }
    Ok(values)
}

fn flag(data: &Element, name: &str) -> bool {
    elements(&data.children, name)
        .first()
        .is_some_and(|e| !matches!(text(e).trim(), "False" | "false" | "0"))
}

fn style_points(shape: &Element, property: &str) -> Result<f64, String> {
    let style = attr(shape, "style").ok_or("Missing legacy button style")?;
    let value = style
        .split(';')
        .filter_map(|s| s.split_once(':'))
        .find(|(name, _)| name.trim() == property)
        .map(|(_, v)| v.trim())
        .ok_or("Missing legacy button geometry")?;
    let (number, factor) = if let Some(n) = value.strip_suffix("pt") {
        (n, 1.)
    } else if let Some(n) = value.strip_suffix("px") {
        (n, 0.75)
    } else if value == "0" {
        (value, 1.)
    } else {
        return Err("Unsupported legacy button geometry unit".into());
    };
    let points = number
        .parse::<f64>()
        .map_err(|_| "Invalid legacy button geometry")?
        * factor;
    if !points.is_finite() || points < 0. || points * 12700. >= i64::MAX as f64 {
        return Err("Invalid legacy button geometry".into());
    }
    Ok(points)
}

fn set_style(shape: &mut Element, property: &str, value: i128) -> Result<(), String> {
    if (style_points(shape, property)? * 12700.).round() as i128 == value {
        return Ok(());
    }
    let style = shape
        .attrs
        .iter_mut()
        .find(|(name, _)| name == "style")
        .ok_or("Missing legacy button style")?;
    style.1 = style
        .1
        .split(';')
        .map(|part| {
            if let Some((key, _)) = part.split_once(':')
                && key.trim() == property
            {
                format!("{key}:{}pt", value as f64 / 12700.)
            } else {
                part.to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join(";");
    Ok(())
}

fn set_anchor(shape: &mut Element, values: [i64; 8]) {
    for node in &mut shape.children {
        if let Node::Element(data) = node
            && data.namespace == EXCEL
            && local(data) == "ClientData"
        {
            for node in &mut data.children {
                if let Node::Element(a) = node
                    && a.namespace == EXCEL
                    && local(a) == "Anchor"
                {
                    a.children = vec![Node::Text(
                        values
                            .iter()
                            .map(i64::to_string)
                            .collect::<Vec<_>>()
                            .join(", "),
                        None,
                    )];
                    a.self_closing = false;
                }
            }
        }
    }
}

fn placement(shape: &Element) -> Result<DrawingAnchor, String> {
    let data = client(shape).ok_or("Missing legacy button data")?;
    let values = anchor(data)?;
    let marker = |i| DrawingMarker {
        column: values[i] as usize,
        column_offset: values[i + 1] * 9525,
        row: values[i + 2] as usize,
        row_offset: values[i + 3] * 9525,
    };
    let points = |property| style_points(shape, property).map(|n| (n * 12700.).round() as i64);
    if flag(data, "SizeWithCells") {
        if !flag(data, "MoveWithCells") {
            return Err("Unsupported legacy button movement mode".into());
        }
        Ok(DrawingAnchor::TwoCell {
            from: marker(0),
            to: marker(4),
        })
    } else if flag(data, "MoveWithCells") {
        Ok(DrawingAnchor::OneCell {
            from: marker(0),
            width: points("width")?,
            height: points("height")?,
        })
    } else {
        Ok(DrawingAnchor::Absolute {
            x: points("margin-left")?,
            y: points("margin-top")?,
            width: points("width")?,
            height: points("height")?,
        })
    }
}

/// Read VML buttons using the same placement types as worksheet charts. Callers
/// can bind their cell markers to stable row/column identities.
pub fn legacy_button_anchors(source: &str, work: &mut usize) -> Result<Vec<DrawingAnchor>, String> {
    let root = parse(source, work)?;
    validate(&root, false)?;
    elements(&root.children, "shape")
        .into_iter()
        .map(placement)
        .collect()
}

/// Project previously bound button placements into the current worksheet.
/// Unchanged placements retain the authored XML, including its whitespace.
pub fn set_legacy_button_anchors(
    source: &str,
    sheet: &super::Sheet<String>,
    anchors: &[DrawingAnchor],
    work: &mut usize,
) -> Result<String, String> {
    use super::super::drawings::anchors::{locate, physical};
    let mut root = parse(source, work)?;
    if validate(&root, false)? != anchors.len() {
        return Err("Legacy button anchor count differs".into());
    }
    let mut next = anchors.iter();
    for node in &mut root.children {
        let Node::Element(shape) = node else { continue };
        if shape.namespace != VML || local(shape) != "shape" {
            continue;
        }
        let target = next.next().ok_or("Missing legacy button placement")?;
        let original = placement(shape)?;
        if std::mem::discriminant(&original) != std::mem::discriminant(target) {
            return Err("Legacy button movement mode differs".into());
        }
        if original == *target {
            continue;
        }
        let position = |marker: &DrawingMarker, work: &mut usize| -> Result<[i128; 2], String> {
            if marker.column >= 16384
                || marker.row >= 1048576
                || marker.column_offset < 0
                || marker.row_offset < 0
            {
                return Err("Invalid legacy button marker".into());
            }
            Ok([
                physical(
                    &sheet.columns,
                    sheet.default_column_width.unwrap_or(48.),
                    (marker.column, marker.column_offset),
                    true,
                    work,
                )?,
                physical(
                    &sheet.rows,
                    sheet.default_row_height.unwrap_or(12.75),
                    (marker.row, marker.row_offset),
                    false,
                    work,
                )?,
            ])
        };
        let (from, to) = match target {
            DrawingAnchor::TwoCell { from, to } => (position(from, work)?, position(to, work)?),
            DrawingAnchor::OneCell {
                from,
                width,
                height,
            } => {
                if *width < 0 || *height < 0 {
                    return Err("Invalid legacy button size".into());
                }
                let start = position(from, work)?;
                (
                    start,
                    [
                        start[0] + i128::from(*width),
                        start[1] + i128::from(*height),
                    ],
                )
            }
            DrawingAnchor::Absolute {
                x,
                y,
                width,
                height,
            } => {
                if [x, y, width, height].iter().any(|&&v| v < 0) {
                    return Err("Invalid legacy button position".into());
                }
                (
                    [i128::from(*x), i128::from(*y)],
                    [
                        i128::from(*x) + i128::from(*width),
                        i128::from(*y) + i128::from(*height),
                    ],
                )
            }
        };
        if to[0] < from[0] || to[1] < from[1] {
            return Err("Inverted legacy button anchor".into());
        }
        let mut values = [0; 8];
        for (i, axes, default, maximum, start, end, margin, size) in [
            (
                0,
                &sheet.columns,
                sheet.default_column_width.unwrap_or(48.),
                16384,
                from[0],
                to[0],
                "margin-left",
                "width",
            ),
            (
                2,
                &sheet.rows,
                sheet.default_row_height.unwrap_or(12.75),
                1048576,
                from[1],
                to[1],
                "margin-top",
                "height",
            ),
        ] {
            for (offset, point) in [(i, start), (i + 4, end)] {
                let (index, emu) = locate(axes, default, point, maximum, i == 0, work)?;
                values[offset] = index as i64;
                values[offset + 1] = (emu + 4762) / 9525;
            }
            set_style(shape, margin, start)?;
            set_style(shape, size, end - start)?;
        }
        set_anchor(shape, values);
    }
    serialize(&root, work)
}

fn validate(root: &Element, allow_notes: bool) -> Result<usize, String> {
    let mut count = 0;
    let shapes = elements(&root.children, "shape");
    if shapes.len()
        != root
            .children
            .iter()
            .filter(|n| matches!(n, Node::Element(e) if local(e) == "shape"))
            .count()
    {
        return Err("Unsupported nested legacy form controls".into());
    }
    for shape in shapes {
        if shape.namespace != VML {
            return Err("Invalid legacy form control namespace".into());
        }
        let data = client(shape).ok_or("Missing legacy form control data")?;
        if allow_notes && attr(data, "ObjectType") == Some("Note") {
            continue;
        }
        if attr(data, "ObjectType") != Some("Button") {
            return Err("Unsupported legacy form controls".into());
        }
        anchor(data)?;
        for property in ["margin-left", "margin-top", "width", "height"] {
            style_points(shape, property)?;
        }
        if !elements(&data.children, "FmlaLink").is_empty()
            || !elements(&data.children, "FmlaRange").is_empty()
            || !elements(&data.children, "FmlaTxbx").is_empty()
        {
            return Err("Unsupported linked legacy form controls".into());
        }
        count += 1;
    }
    if count > 0 {
        let mut pending = vec![root];
        while let Some(e) = pending.pop() {
            if local(e) == "imagedata"
                || e.attrs.iter().any(|(name, _)| {
                    matches!(
                        name.rsplit(':').next(),
                        Some("relid" | "embed" | "link" | "src")
                    ) || name.ends_with(":id")
                })
            {
                return Err("Unsupported legacy button dependency".into());
            }
            pending.extend(e.children.iter().filter_map(|n| match n {
                Node::Element(e) => Some(e),
                _ => None,
            }));
        }
    }
    Ok(count)
}

pub(in super::super) fn read(source: &str, work: &mut usize) -> Result<Option<String>, String> {
    let mut root = parse(source, work)?;
    if validate(&root, true)? == 0 {
        return Ok(None);
    }
    root.children.retain(|n| {
        !matches!(n, Node::Element(e)
        if e.namespace == VML && local(e) == "shape"
            && client(e).is_some_and(|data| attr(data, "ObjectType") == Some("Note")))
    });
    serialize(&root, work).map(Some)
}

pub(in super::super) fn validate_json(source: &str, work: &mut usize) -> Result<(), String> {
    if validate(&parse(source, work)?, false)? == 0 {
        return Err("Missing legacy buttons".into());
    }
    Ok(())
}

pub(in super::super) fn write(
    source: &str,
    sheet: &super::Sheet<String>,
    comments: Option<&str>,
    work: &mut usize,
) -> Result<String, String> {
    use super::super::drawings::anchors::{locate, physical};
    let mut root = parse(source, work)?;
    if validate(&root, false)? == 0 {
        return Err("Missing legacy buttons".into());
    }
    // Excel's absolute/one-cell objects keep their physical size when the user
    // changes row heights or column widths without inserting/deleting cells.
    for node in &mut root.children {
        let Node::Element(shape) = node else { continue };
        if shape.namespace != VML || local(shape) != "shape" {
            continue;
        }
        let data = client(shape).ok_or("Missing legacy button data")?;
        let original = anchor(data)?;
        let mut values = original;
        let (moving, sizing) = (flag(data, "MoveWithCells"), flag(data, "SizeWithCells"));
        for (i, axes, default, maximum, margin, size) in [
            (
                0,
                &sheet.columns,
                sheet.default_column_width.unwrap_or(48.),
                16384,
                "margin-left",
                "width",
            ),
            (
                2,
                &sheet.rows,
                sheet.default_row_height.unwrap_or(12.75),
                1048576,
                "margin-top",
                "height",
            ),
        ] {
            let start = if moving {
                physical(
                    axes,
                    default,
                    (values[i] as usize, values[i + 1] * 9525),
                    i == 0,
                    work,
                )?
            } else {
                (style_points(shape, margin)? * 12700.).round() as i128
            };
            let end = if sizing {
                physical(
                    axes,
                    default,
                    (values[i + 4] as usize, values[i + 5] * 9525),
                    i == 0,
                    work,
                )?
            } else {
                start + (style_points(shape, size)? * 12700.).round() as i128
            };
            if end < start {
                return Err("Invalid legacy button dimensions".into());
            }
            for (offset, position) in [(i, start), (i + 4, end)] {
                let (index, offset_emu) = locate(axes, default, position, maximum, i == 0, work)?;
                values[offset] = index as i64;
                values[offset + 1] = (offset_emu + 4762) / 9525;
            }
            set_style(shape, margin, start)?;
            set_style(shape, size, end - start)?;
        }
        if values != original {
            set_anchor(shape, values);
        }
    }
    if let Some(comments) = comments {
        let mut notes = parse(comments, work)?;
        for mut node in std::mem::take(&mut notes.children) {
            if let Node::Element(e) = &mut node {
                if local(e) == "shapetype"
                    && elements(&root.children, "shapetype")
                        .iter()
                        .any(|existing| attr(existing, "id") == attr(e, "id"))
                {
                    continue;
                }
                // Keep generated note prefixes independent of the imported drawing's bindings.
                e.attrs.extend(
                    notes
                        .attrs
                        .iter()
                        .filter(|(key, _)| key.starts_with("xmlns"))
                        .cloned(),
                );
            }
            root.children.push(node);
        }
    }
    serialize(&root, work)
}

pub(in super::super) fn edit_axis(
    source: &str,
    edit: super::super::editor_structure::AxisEdit,
    before: &super::Sheet<String>,
    after: &super::Sheet<String>,
    work: &mut usize,
) -> Result<String, String> {
    use super::super::drawings::anchors::{locate, physical};
    let mut root = parse(source, work)?;
    validate(&root, false)?;
    let old_axes = if edit.columns {
        &before.columns
    } else {
        &before.rows
    };
    let new_axes = if edit.columns {
        &after.columns
    } else {
        &after.rows
    };
    let default = if edit.columns {
        before.default_column_width.unwrap_or(48.)
    } else {
        before.default_row_height.unwrap_or(12.75)
    };
    let i = if edit.columns { 0 } else { 2 };
    for node in &mut root.children {
        let Node::Element(shape) = node else { continue };
        if shape.namespace != VML || local(shape) != "shape" {
            continue;
        }
        let data = client(shape).ok_or("Missing legacy button data")?;
        let original = anchor(data)?;
        let mut values = original;
        let (moving, sizing) = (flag(data, "MoveWithCells"), flag(data, "SizeWithCells"));
        let from = (values[i] as usize, values[i + 1] * 9525);
        let to = (values[i + 4] as usize, values[i + 5] * 9525);
        let start = physical(old_axes, default, from, edit.columns, work)?;
        let end = physical(old_axes, default, to, edit.columns, work)?;
        let move_point = |(index, offset): (usize, i64)| -> Result<_, String> {
            match edit.point(index) {
                Some(index) => Ok((index, offset)),
                None if edit.delta > 0 => {
                    Err("Insertion would push a button outside the worksheet".into())
                }
                None => Ok((edit.start.min(edit.maximum() - 1), 0)),
            }
        };
        let next_from = if moving {
            move_point(from)?
        } else {
            locate(new_axes, default, start, edit.maximum(), edit.columns, work)?
        };
        let next_to = if sizing {
            move_point(to)?
        } else {
            let next_end = physical(new_axes, default, next_from, edit.columns, work)? + end - start;
            locate(new_axes, default, next_end, edit.maximum(), edit.columns, work)?
        };
        values[i] = next_from.0 as i64;
        values[i + 1] = (next_from.1 + 4762) / 9525;
        values[i + 4] = next_to.0 as i64;
        values[i + 5] = (next_to.1 + 4762) / 9525;
        if values != original {
            set_anchor(shape, values);
        }
        let next_start = physical(new_axes, default, next_from, edit.columns, work)?;
        let next_end = physical(new_axes, default, next_to, edit.columns, work)?;
        set_style(
            shape,
            if edit.columns {
                "margin-left"
            } else {
                "margin-top"
            },
            next_start,
        )?;
        set_style(
            shape,
            if edit.columns { "width" } else { "height" },
            next_end - next_start,
        )?;
    }
    serialize(&root, work)
}
