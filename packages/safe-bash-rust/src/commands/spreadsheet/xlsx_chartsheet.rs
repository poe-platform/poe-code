//! Chart tabs retain their authored properties and an independently editable drawing.
use super::super::drawings;
use crate::commands::structured::xml::{Element, Node};
const SS: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

fn local(e: &Element) -> &str {
    e.tag.rsplit(':').next().unwrap_or("")
}

pub(in crate::commands::spreadsheet) fn parse(
    source: &str,
    work: &mut usize,
) -> Result<Vec<Node>, String> {
    let nodes = drawings::parse(source, work)?;
    let roots: Vec<_> = nodes
        .iter()
        .filter_map(|node| match node {
            Node::Element(e) => Some(e),
            _ => None,
        })
        .collect();
    if roots.len() != 1 || roots[0].namespace != SS || local(roots[0]) != "chartsheet" {
        return Err("Invalid chart sheet document".into());
    }
    let mut drawings_count = 0;
    for node in &roots[0].children {
        if let Node::Element(e) = node {
            if e.namespace != SS
                || !matches!(
                    local(e),
                    "sheetPr"
                        | "sheetViews"
                        | "sheetProtection"
                        | "customSheetViews"
                        | "pageMargins"
                        | "pageSetup"
                        | "headerFooter"
                        | "drawing"
                        | "legacyDrawingHF"
                        | "extLst"
                )
            {
                return Err("Unsupported chart sheet content".into());
            }
            if local(e) == "drawing" {
                drawings_count += 1;
            }
        }
    }
    if drawings_count > 1 {
        return Err("Duplicate chart sheet drawing".into());
    }
    for element in drawings::walk(&nodes) {
        for (name, _) in &element.attrs {
            if name.contains(':')
                && matches!(name.rsplit(':').next(), Some("id" | "embed" | "link"))
                && !(roots[0].children.iter().any(|node| matches!(node, Node::Element(drawing) if std::ptr::eq(drawing, element) && matches!(local(drawing), "drawing" | "legacyDrawingHF"))))
            {
                return Err(
                    "Unsupported chart sheet relationship; importing would lose content".into(),
                );
            }
        }
    }
    Ok(nodes)
}

pub(in crate::commands::spreadsheet) fn validate(
    sheets: &[super::Sheet<String>],
    workbook: &super::Workbook,
    work: &mut usize,
) -> Result<(), String> {
    for (index, sheet) in sheets.iter().enumerate() {
        if let Some(source) = &sheet.chart_sheet {
            parse(source, work)?;
            if workbook.tables.iter().any(|table| table.sheet == index)
                || workbook.pivots.values().any(|pivot| pivot.sheet == index)
                || workbook.conditional_formats.iter().any(|rule| rule.sheet == index) {
                return Err("Cell worksheet content cannot be saved on a chart sheet".into());
            }
            if sheet.print != super::Print::default() || sheet.header_footer.is_some() || !sheet.view.is_empty()
                || !sheet.cells.is_empty()
                || !sheet.arrays.is_empty()
                || !sheet.merges.is_empty()
                || !sheet.rows.is_empty()
                || !sheet.columns.is_empty()
                || sheet.filter.is_some()
                || !sheet.validations.is_empty()
                || sheet.ignored_errors.as_ref().is_some_and(|rules| !rules.is_empty())
                || !sheet.comments.is_empty()
                || !sheet.hyperlinks.is_empty()
                || sheet.legacy_buttons.is_some()
                || sheet.threaded_comments.is_some()
                || sheet.single_xml_cells.is_some()
                || sheet.named_sheet_views.is_some()
                || sheet.scenarios.is_some()
                || sheet.sparkline_extensions.is_some()
                || sheet.frozen_rows != 0
                || sheet.frozen_columns != 0
            {
                return Err("Cell worksheet content cannot be saved on a chart sheet".into());
            }
        }
    }
    Ok(())
}

pub(in crate::commands::spreadsheet) fn write(
    source: &str,
    drawing: &str,
    work: &mut usize,
) -> Result<String, String> {
    let mut nodes = parse(source, work)?;
    let root = nodes
        .iter_mut()
        .find_map(|node| match node {
            Node::Element(e) => Some(e),
            _ => None,
        })
        .unwrap();
    root.children.retain(
        |node| !matches!(node, Node::Element(e) if e.namespace == SS && matches!(local(e), "drawing" | "legacyDrawingHF")),
    );
    if !drawing.is_empty() {
        let wrapped = format!(r#"<chartsheet xmlns="{SS}" xmlns:r="{REL}">{drawing}</chartsheet>"#);
        let mut extra = parse(&wrapped, work)?;
        let element = extra
            .iter_mut()
            .find_map(|node| match node {
                Node::Element(e) => Some(e),
                _ => None,
            })
            .unwrap();
        let at = root
            .children
            .iter()
            .position(|node| matches!(node, Node::Element(e) if local(e) == "extLst"))
            .unwrap_or(root.children.len());
        for mut node in element.children.drain(..).rev() {
            if let Node::Element(e) = &mut node {
                e.attrs.push(("xmlns".into(), SS.into()));
                e.attrs.push(("xmlns:r".into(), REL.into()));
            }
            root.children.insert(at, node);
        }
        root.self_closing = false;
    }
    drawings::serialize(&nodes, work)
}
