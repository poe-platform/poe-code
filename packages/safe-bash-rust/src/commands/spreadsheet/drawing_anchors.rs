use super::{
    DRAWING, Element, Node, WorksheetDrawing, attribute, child, local, parse, pay, serialize, text,
    visit,
};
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
    work: &mut usize,
) -> Result<i128, String> {
    let size = emu(default)?;
    let mut position = size * index as i128 + i128::from(offset);
    for (_, axis) in axes.range(..index) {
        pay(work, 32)?;
        position += if axis.hidden {
            0
        } else {
            emu(axis.size.unwrap_or(default))?
        } - size;
    }
    Ok(position)
}
pub(in crate::commands::spreadsheet) fn locate(
    axes: &BTreeMap<usize, Axis>,
    default: f64,
    position: i128,
    maximum: usize,
    work: &mut usize,
) -> Result<(usize, i64), String> {
    let (mut low, mut high) = (0, maximum);
    while high - low > 1 {
        let middle = low + (high - low) / 2;
        if physical(axes, default, (middle, 0), work)? <= position {
            low = middle;
        } else {
            high = middle;
        }
    }
    let offset = position - physical(axes, default, (low, 0), work)?;
    Ok((
        low,
        i64::try_from(offset).map_err(|_| "Chart anchor exceeds coordinate limits")?,
    ))
}

impl WorksheetDrawing {
    pub(in crate::commands::spreadsheet) fn edit_axis(
        &mut self,
        edit: AxisEdit,
        before: &BTreeMap<usize, Axis>,
        after: &BTreeMap<usize, Axis>,
        default: f64,
        work: &mut usize,
    ) -> Result<(), String> {
        let mut nodes = parse(&self.xml, work)?;
        visit(&mut nodes, |anchor| {
            if anchor.namespace != DRAWING
                || !matches!(local(anchor), "oneCellAnchor" | "twoCellAnchor")
            {
                return Ok(());
            }
            let from = marker(anchor, "from", edit.columns)?;
            let move_point = |(index, offset): (usize, i64)| -> Result<_, String> {
                let index = match edit.point(index) {
                    Some(index) => index,
                    None if edit.delta > 0 => {
                        return Err(
                            "Insertion would push a chart anchor outside the worksheet".into()
                        );
                    }
                    None => edit.start.min(edit.maximum() - 1),
                };
                Ok((index, offset))
            };
            if local(anchor) == "oneCellAnchor" {
                set_marker(anchor, "from", edit.columns, move_point(from)?);
                return Ok(());
            }
            let to = marker(anchor, "to", edit.columns)?;
            let (from, to) = match attribute(anchor, "editAs").unwrap_or("twoCell") {
                "twoCell" => (move_point(from)?, move_point(to)?),
                "oneCell" => {
                    let moved = move_point(from)?;
                    let size = physical(before, default, to, work)?
                        - physical(before, default, from, work)?;
                    let end = physical(after, default, moved, work)? + size;
                    (moved, locate(after, default, end, edit.maximum(), work)?)
                }
                "absolute" => {
                    let start = physical(before, default, from, work)?;
                    let end = physical(before, default, to, work)?;
                    (
                        locate(after, default, start, edit.maximum(), work)?,
                        locate(after, default, end, edit.maximum(), work)?,
                    )
                }
                _ => return Err("Invalid chart anchor movement mode".into()),
            };
            set_marker(anchor, "from", edit.columns, from);
            set_marker(anchor, "to", edit.columns, to);
            Ok(())
        })?;
        self.xml = serialize(&nodes, work)?;
        Ok(())
    }
}
