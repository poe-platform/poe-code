//! Chart anchors in worksheet coordinates and integer English Metric Units.
//! Callers can bind the cell coordinates to their own stable grid identities.
use super::{
    Element, Node, WorksheetDrawing, anchors, attribute, child, local, parse, root, serialize,
};
use crate::commands::spreadsheet::Sheet;
use std::fmt::Write;

/// A zero-based worksheet cell with offsets in EMUs (12,700 EMUs per point).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DrawingMarker {
    pub row: usize,
    pub column: usize,
    pub row_offset: i64,
    pub column_offset: i64,
}

/// Excel's three placement modes. Sizes and absolute positions are EMUs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DrawingAnchor {
    TwoCell {
        from: DrawingMarker,
        to: DrawingMarker,
    },
    OneCell {
        from: DrawingMarker,
        width: i64,
        height: i64,
    },
    Absolute {
        x: i64,
        y: i64,
        width: i64,
        height: i64,
    },
}

fn marker(anchor: &Element, name: &str) -> Result<DrawingMarker, String> {
    let (row, row_offset) = anchors::marker(anchor, name, false)?;
    let (column, column_offset) = anchors::marker(anchor, name, true)?;
    Ok(DrawingMarker {
        row,
        column,
        row_offset,
        column_offset,
    })
}
fn set_marker(anchor: &mut Element, name: &str, point: DrawingMarker) {
    anchors::set_marker(anchor, name, false, (point.row, point.row_offset));
    anchors::set_marker(anchor, name, true, (point.column, point.column_offset));
}
fn point(
    sheet: &Sheet<String>,
    marker: DrawingMarker,
    work: &mut usize,
) -> Result<[i128; 2], String> {
    Ok([
        anchors::physical(
            &sheet.columns,
            sheet.default_column_width.unwrap_or(48.),
            (marker.column, marker.column_offset),
            true,
            work,
        )?,
        anchors::physical(
            &sheet.rows,
            sheet.default_row_height.unwrap_or(12.75),
            (marker.row, marker.row_offset),
            false,
            work,
        )?,
    ])
}
fn locate(
    sheet: &Sheet<String>,
    [x, y]: [i128; 2],
    work: &mut usize,
) -> Result<DrawingMarker, String> {
    let (column, column_offset) = anchors::locate(
        &sheet.columns,
        sheet.default_column_width.unwrap_or(48.),
        x,
        16_384,
        true,
        work,
    )?;
    let (row, row_offset) = anchors::locate(
        &sheet.rows,
        sheet.default_row_height.unwrap_or(12.75),
        y,
        1_048_576,
        false,
        work,
    )?;
    Ok(DrawingMarker {
        row,
        column,
        row_offset,
        column_offset,
    })
}
fn integer(value: i128) -> Result<i64, String> {
    i64::try_from(value).map_err(|_| "Chart position exceeds coordinate limits".into())
}
fn attributes(anchor: &Element, name: &str, fields: [&str; 2]) -> Result<[i64; 2], String> {
    let element = child(anchor, name).ok_or("Missing chart position")?;
    let read = |field| {
        attribute(element, field)
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| "Invalid chart position".to_string())
    };
    Ok([read(fields[0])?, read(fields[1])?])
}
fn set_attributes(anchor: &mut Element, name: &str, fields: [(&str, i64); 2]) {
    let element = anchor
        .children
        .iter_mut()
        .find_map(|node| match node {
            Node::Element(element) if local(element) == name => Some(element),
            _ => None,
        })
        .expect("validated chart position");
    for (field, value) in fields {
        element
            .attrs
            .iter_mut()
            .find(|(key, _)| key == field)
            .expect("validated chart coordinate")
            .1 = value.to_string();
    }
}
fn mode(anchor: &Element) -> &str {
    match local(anchor) {
        "absoluteAnchor" => "absolute",
        "oneCellAnchor" => "oneCell",
        _ => attribute(anchor, "editAs").unwrap_or("twoCell"),
    }
}
pub(in crate::commands::spreadsheet) fn read(
    anchor: &Element,
    sheet: &Sheet<String>,
    work: &mut usize,
) -> Result<DrawingAnchor, String> {
    if local(anchor) == "absoluteAnchor" {
        let [x, y] = attributes(anchor, "pos", ["x", "y"])?;
        let [width, height] = attributes(anchor, "ext", ["cx", "cy"])?;
        return Ok(DrawingAnchor::Absolute {
            x,
            y,
            width,
            height,
        });
    }
    let from = marker(anchor, "from")?;
    if local(anchor) == "oneCellAnchor" {
        let [width, height] = attributes(anchor, "ext", ["cx", "cy"])?;
        return Ok(DrawingAnchor::OneCell {
            from,
            width,
            height,
        });
    }
    let to = marker(anchor, "to")?;
    if mode(anchor) == "twoCell" {
        return Ok(DrawingAnchor::TwoCell { from, to });
    }
    let [x, y] = point(sheet, from, work)?;
    let [right, bottom] = point(sheet, to, work)?;
    let (width, height) = (integer(right - x)?, integer(bottom - y)?);
    Ok(if mode(anchor) == "oneCell" {
        DrawingAnchor::OneCell {
            from,
            width,
            height,
        }
    } else {
        DrawingAnchor::Absolute {
            x: integer(x)?,
            y: integer(y)?,
            width,
            height,
        }
    })
}

pub(in crate::commands::spreadsheet) fn set(
    anchor: &mut Element,
    position: &DrawingAnchor,
    sheet: &Sheet<String>,
    work: &mut usize,
) -> Result<(), String> {
    match position {
        DrawingAnchor::TwoCell { from, to } if mode(anchor) == "twoCell" => {
            set_marker(anchor, "from", *from);
            set_marker(anchor, "to", *to);
        }
        DrawingAnchor::OneCell {
            from,
            width,
            height,
        } if mode(anchor) == "oneCell" && *width >= 0 && *height >= 0 => {
            set_marker(anchor, "from", *from);
            if local(anchor) == "oneCellAnchor" {
                set_attributes(anchor, "ext", [("cx", *width), ("cy", *height)]);
            } else {
                let [x, y] = point(sheet, *from, work)?;
                set_marker(
                    anchor,
                    "to",
                    locate(
                        sheet,
                        [x + i128::from(*width), y + i128::from(*height)],
                        work,
                    )?,
                );
            }
        }
        DrawingAnchor::Absolute {
            x,
            y,
            width,
            height,
        } if mode(anchor) == "absolute" && *width >= 0 && *height >= 0 => {
            if local(anchor) == "absoluteAnchor" {
                set_attributes(anchor, "pos", [("x", *x), ("y", *y)]);
                set_attributes(anchor, "ext", [("cx", *width), ("cy", *height)]);
            } else {
                let (x, y) = (i128::from(*x), i128::from(*y));
                set_marker(anchor, "from", locate(sheet, [x, y], work)?);
                set_marker(
                    anchor,
                    "to",
                    locate(
                        sheet,
                        [x + i128::from(*width), y + i128::from(*height)],
                        work,
                    )?,
                );
            }
        }
        _ => return Err("Chart anchor mode or size is invalid".into()),
    }
    anchors::validate(anchor)
}

// ECMA-376 CT_AnchorClientData: the unqualified XML boolean defaults to true.
pub(in crate::commands::spreadsheet) fn prints_with_sheet(anchor: &Element) -> bool {
    !anchor.children.iter().any(|node| match node {
        Node::Element(node) if node.namespace == super::DRAWING && local(node) == "clientData" => {
            matches!(
                attribute(node, "fPrintsWithSheet").map(str::trim),
                Some("false" | "0")
            )
        }
        _ => false,
    })
}

impl WorksheetDrawing {
    /// Exclude hidden chart frames without changing document-order anchors
    /// used for editing and stable placement identities. Printing also excludes
    /// frames whose clientData disables printing.
    pub fn visible_anchors(
        &self,
        sheet: &Sheet<String>,
        printing: bool,
        work: &mut usize,
    ) -> Result<Vec<DrawingAnchor>, String> {
        self.validate(work)?;
        let nodes = parse(&self.xml, work)?;
        root(&nodes)?
            .children
            .iter()
            .filter_map(|node| match node {
                Node::Element(anchor)
                    if !hidden(anchor) && (!printing || prints_with_sheet(anchor)) =>
                {
                    Some(read(anchor, sheet, work))
                }
                _ => None,
            })
            .collect()
    }

    /// Read anchors in document order, resolving fixed sizes and positions
    /// against the sheet's sparse row/column sizes and hidden axes.
    pub fn anchors(
        &self,
        sheet: &Sheet<String>,
        work: &mut usize,
    ) -> Result<Vec<DrawingAnchor>, String> {
        self.validate(work)?;
        let nodes = parse(&self.xml, work)?;
        root(&nodes)?
            .children
            .iter()
            .filter_map(|node| match node {
                Node::Element(anchor) => Some(anchor),
                _ => None,
            })
            .map(|anchor| read(anchor, sheet, work))
            .collect()
    }

    /// Project previously read anchors while retaining the original DrawingML
    /// representation and all chart properties. Count/mode changes, invalid
    /// coordinates and exhausted budgets leave the drawing unchanged.
    pub fn set_anchors(
        &mut self,
        sheet: &Sheet<String>,
        positions: &[DrawingAnchor],
        work: &mut usize,
    ) -> Result<(), String> {
        self.validate(work)?;
        let mut nodes = parse(&self.xml, work)?;
        let drawing = nodes
            .iter_mut()
            .find_map(|node| match node {
                Node::Element(element) => Some(element),
                _ => None,
            })
            .ok_or("Missing chart drawing")?;
        let count = drawing
            .children
            .iter()
            .filter(|node| matches!(node, Node::Element(_)))
            .count();
        if positions.len() != count {
            return Err("Chart anchor count changed".into());
        }
        let current = drawing
            .children
            .iter()
            .filter_map(|node| match node {
                Node::Element(anchor) => Some(anchor),
                _ => None,
            })
            .map(|anchor| read(anchor, sheet, work))
            .collect::<Result<Vec<_>, _>>()?;
        if current == positions {
            return Ok(());
        }
        for (anchor, position) in drawing
            .children
            .iter_mut()
            .filter_map(|node| match node {
                Node::Element(anchor) => Some(anchor),
                _ => None,
            })
            .zip(positions)
        {
            set(anchor, position, sheet, work)?;
        }
        let source = serialize(&nodes, work)?;
        let previous = std::mem::replace(&mut self.xml, source);
        if let Err(error) = self.validate(work) {
            self.xml = previous;
            return Err(error);
        }
        Ok(())
    }
}

pub(super) fn hidden(anchor: &Element) -> bool {
    child(anchor, "graphicFrame")
        .and_then(|frame| child(frame, "nvGraphicFramePr"))
        .and_then(|properties| child(properties, "cNvPr"))
        .and_then(|properties| attribute(properties, "hidden"))
        .is_some_and(|value| matches!(value, "1" | "true"))
}

fn marker_xml(name: &str, point: DrawingMarker, xml: &mut String) {
    write!(xml, "<xdr:{name}><xdr:col>{}</xdr:col><xdr:colOff>{}</xdr:colOff><xdr:row>{}</xdr:row><xdr:rowOff>{}</xdr:rowOff></xdr:{name}>", point.column, point.column_offset, point.row, point.row_offset).unwrap();
}

/// Start an anchor using the same representation for charts and authored shapes.
pub(in crate::commands::spreadsheet) fn start_xml(
    anchor: DrawingAnchor,
    xml: &mut String,
) -> &'static str {
    match anchor {
        DrawingAnchor::TwoCell { from, to } => {
            xml.push_str("<xdr:twoCellAnchor>");
            marker_xml("from", from, xml);
            marker_xml("to", to, xml);
            "twoCellAnchor"
        }
        DrawingAnchor::OneCell {
            from,
            width,
            height,
        } => {
            xml.push_str("<xdr:oneCellAnchor>");
            marker_xml("from", from, xml);
            write!(xml, "<xdr:ext cx=\"{width}\" cy=\"{height}\"/>").unwrap();
            "oneCellAnchor"
        }
        DrawingAnchor::Absolute {
            x,
            y,
            width,
            height,
        } => {
            write!(xml, "<xdr:absoluteAnchor><xdr:pos x=\"{x}\" y=\"{y}\"/><xdr:ext cx=\"{width}\" cy=\"{height}\"/>").unwrap();
            "absoluteAnchor"
        }
    }
}
