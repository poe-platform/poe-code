use super::{DRAWING, Element, Node, attribute, child, local, parse, pay, serialize, text, visit};
use crate::commands::spreadsheet::{Axis, editor_structure::AxisEdit};
use std::collections::BTreeMap;

pub(super) fn marker(anchor: &Element, name: &str, columns: bool) -> Result<(usize, i64), String> {
    let point = child(anchor, name).ok_or("Missing chart anchor marker")?;
    let coordinate = child(point, if columns { "col" } else { "row" })
        .ok_or("Missing chart anchor coordinate")?;
    let offset = child(point, if columns { "colOff" } else { "rowOff" })
        .ok_or("Missing chart anchor offset")?;
    Ok((
        text(coordinate)
            .parse()
            .map_err(|_| "Invalid chart anchor coordinate")?,
        text(offset)
            .parse()
            .map_err(|_| "Invalid chart anchor offset")?,
    ))
}
pub(super) fn set_marker(
    anchor: &mut Element,
    name: &str,
    columns: bool,
    (index, offset): (usize, i64),
) {
    for node in &mut anchor.children {
        if let Node::Element(point) = node
            && local(point) == name
        {
            for node in &mut point.children {
                if let Node::Element(e) = node {
                    let value = if local(e) == if columns { "col" } else { "row" } {
                        index.to_string()
                    } else if local(e) == if columns { "colOff" } else { "rowOff" } {
                        offset.to_string()
                    } else {
                        continue;
                    };
                    e.children = vec![Node::Text(value, None)];
                    e.self_closing = false;
                }
            }
        }
    }
}
// Excel lays out each row on the 96-DPI pixel grid before accumulating it.
// Keep authored point heights and fractional marker offsets independent.
pub(in crate::commands::spreadsheet) fn row_points(points: f64) -> f64 {
    (points / 0.75).floor() * 0.75
}
fn emu(points: f64) -> Result<i128, String> {
    let value = (points * 12700.).round();
    if !value.is_finite() || value < 0. || value >= i64::MAX as f64 {
        return Err("Chart anchor exceeds coordinate limits".into());
    }
    Ok(value as i128)
}
pub(in crate::commands::spreadsheet) fn physical(
    axes: &BTreeMap<usize, Axis>,
    default: f64,
    (index, offset): (usize, i64),
    columns: bool,
    work: &mut usize,
) -> Result<i128, String> {
    let size_emu = |points| emu(if columns { points } else { row_points(points) });
    let size = size_emu(default)?;
    let mut position = size * index as i128 + i128::from(offset);
    for (_, axis) in axes.range(..index) {
        pay(work, 32)?;
        position += if axis.hidden {
            0
        } else {
            size_emu(axis.size.unwrap_or(default))?
        } - size;
    }
    Ok(position)
}
pub(in crate::commands::spreadsheet) fn locate(
    axes: &BTreeMap<usize, Axis>,
    default: f64,
    position: i128,
    maximum: usize,
    columns: bool,
    work: &mut usize,
) -> Result<(usize, i64), String> {
    let (mut low, mut high) = (0, maximum);
    while high - low > 1 {
        let middle = low + (high - low) / 2;
        if physical(axes, default, (middle, 0), columns, work)? <= position {
            low = middle;
        } else {
            high = middle;
        }
    }
    let offset = position - physical(axes, default, (low, 0), columns, work)?;
    Ok((
        low,
        i64::try_from(offset).map_err(|_| "Chart anchor exceeds coordinate limits")?,
    ))
}

pub(in crate::commands::spreadsheet) fn edit_axis(
    source: &mut String,
    edit: AxisEdit,
    before: &BTreeMap<usize, Axis>,
    after: &BTreeMap<usize, Axis>,
    default: f64,
    work: &mut usize,
) -> Result<(), String> {
    let mut nodes = parse(source, work)?;
    let mut changed = false;
    visit(&mut nodes, |anchor| {
        if anchor.namespace != DRAWING
            || !matches!(local(anchor), "oneCellAnchor" | "twoCellAnchor")
        {
            return Ok(());
        }
        let from = marker(anchor, "from", edit.columns)?;
        let move_point = |(index, offset): (usize, i64)| -> Result<_, String> {
            let (index, offset) = match edit.point(index) {
                Some(index) => (index, offset),
                None if edit.delta > 0 => {
                    return Err("Insertion would push a chart anchor outside the worksheet".into());
                }
                None => (edit.start.min(edit.maximum() - 1), 0),
            };
            Ok((index, offset))
        };
        if local(anchor) == "oneCellAnchor" {
            let moved = move_point(from)?;
            changed |= moved != from;
            if moved != from {
                set_marker(anchor, "from", edit.columns, moved);
            }
            return Ok(());
        }
        let to = marker(anchor, "to", edit.columns)?;
        let previous = (from, to);
        let (from, to) = match attribute(anchor, "editAs").unwrap_or("twoCell") {
            "twoCell" => (move_point(from)?, move_point(to)?),
            "oneCell" => {
                let moved = move_point(from)?;
                let size =
                    physical(before, default, to, edit.columns, work)? - physical(before, default, from, edit.columns, work)?;
                let end = physical(after, default, moved, edit.columns, work)? + size;
                (moved, locate(after, default, end, edit.maximum(), edit.columns, work)?)
            }
            "absolute" => {
                let start = physical(before, default, from, edit.columns, work)?;
                let end = physical(before, default, to, edit.columns, work)?;
                (
                    locate(after, default, start, edit.maximum(), edit.columns, work)?,
                    locate(after, default, end, edit.maximum(), edit.columns, work)?,
                )
            }
            _ => return Err("Invalid chart anchor movement mode".into()),
        };
        if (from, to) != previous {
            changed = true;
            set_marker(anchor, "from", edit.columns, from);
            set_marker(anchor, "to", edit.columns, to);
        }
        Ok(())
    })?;
    if changed {
        *source = serialize(&nodes, work)?;
    }
    Ok(())
}

pub(in crate::commands::spreadsheet) fn validate(anchor: &Element) -> Result<(), String> {
    if attribute(anchor, "editAs")
        .is_some_and(|mode| !matches!(mode, "twoCell" | "oneCell" | "absolute"))
    {
        return Err("Invalid chart anchor movement mode".into());
    }
    if local(anchor) != "twoCellAnchor" {
        let extent = child(anchor, "ext").ok_or("Missing chart anchor extent")?;
        for name in ["cx", "cy"] {
            if attribute(extent, name)
                .and_then(|s| s.parse::<i64>().ok())
                .is_none_or(|n| n < 0)
            {
                return Err("Invalid chart anchor extent".into());
            }
        }
    }
    if local(anchor) == "absoluteAnchor" {
        let position = child(anchor, "pos").ok_or("Missing chart anchor position")?;
        for name in ["x", "y"] {
            if attribute(position, name)
                .and_then(|s| s.parse::<i64>().ok())
                .is_none()
            {
                return Err("Invalid chart anchor position".into());
            }
        }
    }
    for point in ["from", "to"] {
        if let Some(point) = child(anchor, point) {
            for (name, maximum) in [("row", 1_048_576usize), ("col", 16_384usize)] {
                let value = child(point, name).ok_or("Missing chart anchor coordinate")?;
                if text(value)
                    .parse::<usize>()
                    .ok()
                    .is_none_or(|n| n >= maximum)
                {
                    return Err("Invalid chart anchor coordinate".into());
                }
            }
            for name in ["rowOff", "colOff"] {
                if child(point, name)
                    .and_then(|e| text(e).parse::<i64>().ok())
                    .is_none()
                {
                    return Err("Invalid chart anchor offset".into());
                }
            }
        } else if point == "from" && local(anchor) != "absoluteAnchor"
            || point == "to" && local(anchor) == "twoCellAnchor"
        {
            return Err("Missing chart anchor".into());
        }
    }
    Ok(())
}
