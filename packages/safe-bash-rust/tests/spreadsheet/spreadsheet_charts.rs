use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};

const LIMIT: usize = 64 * 1024 * 1024;
const BAR: &[u8] = include_bytes!("../fixtures/charts/chart_bar01.xlsx");
const COLUMN: &[u8] = include_bytes!("../fixtures/charts/chart_column01.xlsx");
const LINE: &[u8] = include_bytes!("../fixtures/charts/chart_line01.xlsx");
const PIE: &[u8] = include_bytes!("../fixtures/charts/chart_pie01.xlsx");

fn part(bytes: &[u8], name: &str) -> String {
    String::from_utf8(
        parse_zip_archive(bytes)
            .unwrap()
            .into_iter()
            .find(|p| p.name == name)
            .unwrap()
            .content,
    )
    .unwrap()
}
fn elements<'a>(nodes: &'a [Node], name: &str) -> Vec<&'a Element> {
    let mut out = Vec::new();
    for node in nodes {
        if let Node::Element(e) = node {
            if e.tag.rsplit(':').next() == Some(name) {
                out.push(e);
            }
            out.extend(elements(&e.children, name));
        }
    }
    out
}
fn text(element: &Element) -> String {
    element
        .children
        .iter()
        .filter_map(|node| match node {
            Node::Text(s, _) | Node::Cdata(s) => Some(s.as_str()),
            _ => None,
        })
        .collect()
}
fn chart_structure(source: &str) -> String {
    fn strip(nodes: &mut Vec<Node>) {
        nodes.retain(|node| !matches!(node,Node::Element(e) if matches!(e.tag.rsplit(':').next(),Some("numCache"|"strCache"|"multiLvlStrCache"))));
        for node in nodes {
            if let Node::Element(e) = node {
                strip(&mut e.children);
            }
        }
    }
    let mut nodes = xml::parse(source, None, None).unwrap().nodes;
    strip(&mut nodes);
    format!("{nodes:?}")
}

#[test]
fn upstream_excel_charts_survive_import_json_edits_and_excel_without_losing_settings() {
    for source in [BAR, COLUMN, LINE, PIE] {
        let chart = part(source, "xl/charts/chart1.xml");
        let drawing = part(source, "xl/drawings/drawing1.xml");
        let mut book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        assert!(
            book.to_json()
                .get("options")
                .unwrap()
                .get("drawings")
                .is_some()
        );
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        book.edit(&[(0, 0, 1, "42"), (0, 50, 0, "Unrelated edit")], LIMIT)
            .unwrap();
        let before = book.to_json();
        let output = book.export_xlsx(LIMIT).unwrap();
        assert_eq!(
            part(&output, "xl/theme/theme1.xml"),
            part(source, "xl/theme/theme1.xml")
        );
        assert_eq!(before, book.to_json(), "export changed authored metadata");
        assert_eq!(
            chart_structure(&part(&output, "xl/charts/chart1.xml")),
            chart_structure(&chart)
        );
        assert_eq!(part(&output, "xl/drawings/drawing1.xml"), drawing);
        let doc = xml::parse(&part(&output, "xl/charts/chart1.xml"), None, None).unwrap();
        let refs = elements(&doc.nodes, "numRef");
        let changed = refs
            .iter()
            .find(|r| {
                elements(&r.children, "f")
                    .first()
                    .is_some_and(|f| text(f).contains("$B$1"))
            })
            .unwrap();
        let values = elements(&changed.children, "v");
        assert_eq!(text(values[0]), "42");
        let reopened = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
        assert_eq!(reopened.display(0, 0, 1, LIMIT).unwrap(), "42");
        assert_eq!(
            chart_structure(&part(
                &reopened.export_xlsx(LIMIT).unwrap(),
                "xl/charts/chart1.xml"
            )),
            chart_structure(&chart)
        );
    }
}

#[test]
fn chart_references_and_anchors_follow_rows_columns_and_sheet_names() {
    let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    book.rename_sheet(0, "Sales & O'Brien", LIMIT).unwrap();
    book.edit_axis(0, false, 1, 2, LIMIT).unwrap();
    book.edit_axis(0, true, 0, 1, LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    let doc = xml::parse(&part(&output, "xl/charts/chart1.xml"), None, None).unwrap();
    let formulas: Vec<_> = elements(&doc.nodes, "f").into_iter().map(text).collect();
    assert_eq!(
        formulas,
        [
            "'Sales & O''Brien'!$B$1:$B$7",
            "'Sales & O''Brien'!$C$1:$C$7",
            "'Sales & O''Brien'!$B$1:$B$7",
            "'Sales & O''Brien'!$D$1:$D$7"
        ]
    );
    let doc = xml::parse(&part(&output, "xl/drawings/drawing1.xml"), None, None).unwrap();
    assert_eq!(
        elements(&doc.nodes, "row")
            .into_iter()
            .map(text)
            .collect::<Vec<_>>(),
        ["10", "24"]
    );
    assert_eq!(
        elements(&doc.nodes, "col")
            .into_iter()
            .map(text)
            .collect::<Vec<_>>(),
        ["5", "12"]
    );
    let before = book.to_json();
    assert!(book.edit_axis(0, false, 0, 1, 10).is_err());
    assert_eq!(book.to_json(), before);
}

#[test]
fn chart_parts_relationships_and_json_are_validated_before_accepting_a_file() {
    for (name, before, after) in [
        (
            "xl/drawings/_rels/drawing1.xml.rels",
            "relationships/chart",
            "relationships/image",
        ),
        (
            "xl/drawings/_rels/drawing1.xml.rels",
            "<Relationship ",
            "<Relationship TargetMode=\"External\" ",
        ),
        (
            "xl/drawings/_rels/drawing1.xml.rels",
            "chart1.xml",
            "missing.xml",
        ),
        ("xl/drawings/drawing1.xml", "<xdr:graphicFrame", "<xdr:pic"),
        (
            "xl/charts/chart1.xml",
            "<c:chart>",
            "<c:chart><c:externalData r:id=\"external\"/>",
        ),
        (
            "xl/drawings/drawing1.xml",
            "xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"",
            "xmlns:r=\"urn:not-relationships\"",
        ),
        (
            "xl/drawings/drawing1.xml",
            "<xdr:row>8</xdr:row>",
            "<xdr:row>1048576</xdr:row>",
        ),
        (
            "xl/drawings/drawing1.xml",
            "<xdr:twoCellAnchor>",
            "<xdr:twoCellAnchor editAs=\"invalid\">",
        ),
    ] {
        let mut parts = parse_zip_archive(BAR).unwrap();
        let entry = parts.iter_mut().find(|p| p.name == name).unwrap();
        let source = String::from_utf8(entry.content.clone()).unwrap();
        assert!(source.contains(before), "{name}: {before}");
        entry.content = source.replace(before, after).into_bytes();
        assert!(
            Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).is_err(),
            "{name}: {after}"
        );
    }
    let book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    assert!(Spreadsheet::from_json(&book.to_json(), 100).is_err());
    assert!(book.export_xlsx(100).is_err());
}

#[test]
fn excel_anchor_modes_distinguish_move_resize_and_absolute_placement() {
    for (mode, start, expected) in [
        ("twoCell", 12, [8, 24]),
        ("oneCell", 12, [8, 22]),
        ("absolute", 12, [8, 22]),
        ("twoCell", 0, [10, 24]),
        ("oneCell", 0, [10, 24]),
        ("absolute", 0, [8, 22]),
    ] {
        let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
        let drawing = book.options.drawings.get_mut(&0).unwrap();
        drawing.xml = drawing.xml.replace(
            "<xdr:twoCellAnchor>",
            &format!("<xdr:twoCellAnchor editAs=\"{mode}\">"),
        );
        book.edit_axis(0, false, start, 2, LIMIT).unwrap();
        let doc = xml::parse(&book.options.drawings[&0].xml, None, None).unwrap();
        assert_eq!(
            elements(&doc.nodes, "row")
                .into_iter()
                .map(|e| text(e).parse::<usize>().unwrap())
                .collect::<Vec<_>>(),
            expected,
            "{mode}, {start}"
        );
    }
}

#[test]
fn fixed_chart_anchors_keep_physical_size_when_rows_are_resized() {
    for (mode, row, expected) in [
        ("twoCell", 12, [8, 22]),
        ("oneCell", 12, [8, 21]),
        ("absolute", 12, [8, 21]),
        ("twoCell", 0, [8, 22]),
        ("oneCell", 0, [8, 22]),
        ("absolute", 0, [7, 21]),
    ] {
        let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
        let drawing = book.options.drawings.get_mut(&0).unwrap();
        drawing.xml = drawing.xml.replace(
            "<xdr:twoCellAnchor>",
            &format!("<xdr:twoCellAnchor editAs=\"{mode}\">"),
        );
        book.resize_axis(0, false, row, 1, Some(40.), LIMIT)
            .unwrap();
        let doc = xml::parse(&book.options.drawings[&0].xml, None, None).unwrap();
        assert_eq!(
            elements(&doc.nodes, "row")
                .into_iter()
                .map(|e| text(e).parse::<usize>().unwrap())
                .collect::<Vec<_>>(),
            expected,
            "{mode}, {row}"
        );
        let before = book.to_json();
        assert!(book.resize_axis(0, false, row, 1, Some(80.), 1024).is_err());
        assert_eq!(
            book.to_json(),
            before,
            "failed chart resize changed worksheet sizes"
        );
    }
}

fn formulas(book: &Spreadsheet) -> Vec<String> {
    let chart = book
        .options
        .drawings
        .values()
        .next()
        .unwrap()
        .charts
        .values()
        .next()
        .unwrap();
    let doc = xml::parse(chart, None, None).unwrap();
    elements(&doc.nodes, "f").into_iter().map(text).collect()
}

#[test]
fn charts_use_the_existing_name_and_table_reference_rewriters() {
    use safe_bash_rust::commands::spreadsheet::NamedExpression;
    let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    let index = book
        .set_named_expression(
            None,
            NamedExpression {
                name: "Revenue".into(),
                sheet: None,
                expression: "Sheet1!$B$1:$B$5".into(),
                openformula: None,
                position: (0, 0, 0),
                compiled: None,
            },
            LIMIT,
        )
        .unwrap();
    let chart = book
        .options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .values_mut()
        .next()
        .unwrap();
    *chart = chart.replace("Sheet1!$B$1:$B$5", "Revenue");
    let mut definition = book.options.names[index].clone();
    definition.name = "Sales".into();
    book.set_named_expression(Some(index), definition, LIMIT)
        .unwrap();
    assert!(formulas(&book).contains(&"Sales".to_owned()));
    book.edit(&[(0, 0, 1, "76")], LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    assert!(part(&output, "xl/charts/chart1.xml").contains("<c:v>76</c:v>"));
    book.remove_named_expression(index, LIMIT).unwrap();
    assert!(
        !part(&book.export_xlsx(LIMIT).unwrap(), "xl/charts/chart1.xml").contains("<c:v>76</c:v>")
    );

    let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    book.add_table(0, "Data", [0, 0, 4, 2], LIMIT).unwrap();
    let column = book.options.tables[0].columns[1].clone();
    let chart = book
        .options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .values_mut()
        .next()
        .unwrap();
    *chart = chart.replace("Sheet1!$B$1:$B$5", &format!("Data[{column}]"));
    book.rename_table(0, "Metrics", LIMIT).unwrap();
    assert!(formulas(&book).contains(&format!("Metrics[{column}]")));
    let output = book.export_xlsx(LIMIT).unwrap();
    assert!(part(&output, "xl/worksheets/_rels/sheet1.xml.rels").contains("chartDrawing"));
    assert!(part(&output, "xl/worksheets/_rels/sheet1.xml.rels").contains("relationships/table"));
    book = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
    book.edit(&[(0, 0, 1, "Amount")], LIMIT).unwrap();
    assert!(formulas(&book).contains(&"Metrics[Amount]".to_owned()));
    book.convert_table_to_range(0, LIMIT).unwrap();
    assert!(formulas(&book).iter().all(|f| !f.contains("Metrics")));
    assert!(formulas(&book).iter().any(|f| f.contains("$B$2:$B$5")));
}

#[test]
fn deleting_chart_sources_does_not_keep_stale_caches_or_capture_a_reused_sheet_name() {
    let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    book.add_sheet("Charts").unwrap();
    let drawing = book.options.drawings.remove(&0).unwrap();
    book.options.drawings.insert(1, drawing);
    book.delete_sheet(0, LIMIT).unwrap();
    assert!(book.options.drawings.contains_key(&0));
    assert!(formulas(&book).iter().all(|f| f.contains("#REF!")));
    book.add_sheet("Sheet1").unwrap();
    book.edit(&[(1, 0, 1, "9999")], LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    let chart = part(&output, "xl/charts/chart1.xml");
    assert!(!chart.contains("numCache"));
    assert!(!chart.contains("9999"));
    book.delete_sheet(0, LIMIT).unwrap();
    assert!(book.options.drawings.is_empty());
    assert!(
        !parse_zip_archive(&book.export_xlsx(LIMIT).unwrap())
            .unwrap()
            .iter()
            .any(|p| p.name.starts_with("xl/charts/"))
    );
}

#[test]
fn unavailable_external_workbook_sources_retain_their_formula_and_original_cache() {
    let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    let chart = book
        .options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .values_mut()
        .next()
        .unwrap();
    *chart = chart.replace("Sheet1!$B$1:$B$5", "'[Archive.xlsx]Sales'!$B$1:$B$5");
    book.rename_sheet(0, "Current", LIMIT).unwrap();
    book.edit_axis(0, false, 0, 2, LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    let doc = xml::parse(&part(&output, "xl/charts/chart1.xml"), None, None).unwrap();
    let reference = elements(&doc.nodes, "numRef")
        .into_iter()
        .find(|e| {
            elements(&e.children, "f")
                .iter()
                .any(|f| text(f) == "'[Archive.xlsx]Sales'!$B$1:$B$5")
        })
        .unwrap();
    assert_eq!(
        elements(&reference.children, "v")
            .into_iter()
            .map(text)
            .collect::<Vec<_>>(),
        ["2", "4", "6", "8", "10"]
    );
}

#[test]
fn theme_parts_and_json_reject_missing_invalid_and_linked_content() {
    let mut parts = parse_zip_archive(BAR).unwrap();
    parts.retain(|p| p.name != "xl/theme/theme1.xml");
    assert!(Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).is_err());
    let mut parts = parse_zip_archive(BAR).unwrap();
    let mut relation = parse_zip_archive(BAR)
        .unwrap()
        .into_iter()
        .find(|p| p.name == "xl/drawings/_rels/drawing1.xml.rels")
        .unwrap();
    relation.name = "xl/theme/_rels/theme1.xml.rels".into();
    parts.push(relation);
    assert!(
        Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT)
            .err()
            .unwrap()
            .contains("theme related parts")
    );
    for theme in [
        "<theme xmlns=\"urn:wrong\"/>",
        "<a:theme xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><a:blip r:embed=\"image\"/></a:theme>",
    ] {
        let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
        book.options.theme = Some(theme.into());
        assert!(Spreadsheet::from_json(&book.to_json(), LIMIT).is_err());
        assert!(book.export_xlsx(LIMIT).is_err());
    }
}

#[test]
fn multiple_drawing_parts_keep_distinct_charts_and_native_anchor_variants() {
    let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    let mut drawing = book.options.drawings[&0].clone();
    let begin = drawing.xml.find("<xdr:to>").unwrap();
    let end = drawing.xml.find("</xdr:to>").unwrap() + "</xdr:to>".len();
    drawing
        .xml
        .replace_range(begin..end, "<xdr:ext cx=\"4572000\" cy=\"2743200\"/>");
    drawing.xml = drawing.xml.replace("twoCellAnchor", "oneCellAnchor");
    book.options.drawings.insert(0, drawing.clone());
    book.add_sheet("Fixed").unwrap();
    let begin = drawing.xml.find("<xdr:from>").unwrap();
    let end = drawing.xml.find("</xdr:from>").unwrap() + "</xdr:from>".len();
    drawing
        .xml
        .replace_range(begin..end, "<xdr:pos x=\"100000\" y=\"200000\"/>");
    drawing.xml = drawing.xml.replace("oneCellAnchor", "absoluteAnchor");
    book.options.drawings.insert(1, drawing);
    book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    book.edit_axis(0, false, 0, 3, LIMIT).unwrap();
    book.edit_axis(1, true, 0, 2, LIMIT).unwrap();
    book.resize_axis(0, false, 10, 10, Some(60.), LIMIT)
        .unwrap();
    let doc = xml::parse(&book.options.drawings[&0].xml, None, None).unwrap();
    assert_eq!(text(elements(&doc.nodes, "row")[0]), "11");
    assert!(
        book.options.drawings[&0]
            .xml
            .contains("cx=\"4572000\" cy=\"2743200\"")
    );
    assert!(
        book.options.drawings[&1]
            .xml
            .contains("x=\"100000\" y=\"200000\"")
    );
    let output = book.export_xlsx(LIMIT).unwrap();
    assert!(part(&output, "xl/drawings/_rels/drawing1.xml.rels").contains("../charts/chart1.xml"));
    assert!(part(&output, "xl/drawings/_rels/drawing2.xml.rels").contains("../charts/chart2.xml"));
    assert_eq!(
        formulas(&Spreadsheet::import_xlsx(&output, LIMIT).unwrap()),
        formulas(&book)
    );
}

#[test]
fn numeric_chart_caches_match_xlsxwriter_blank_and_nonnumeric_rules() {
    let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    book.edit(
        &[
            (0, 0, 1, ""),
            (0, 1, 1, "text"),
            (0, 2, 1, "'12.5"),
            (0, 3, 1, "=1/0"),
            (0, 4, 1, "7"),
        ],
        LIMIT,
    )
    .unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    let doc = xml::parse(&part(&output, "xl/charts/chart1.xml"), None, None).unwrap();
    let reference = elements(&doc.nodes, "numRef")
        .into_iter()
        .find(|e| {
            elements(&e.children, "f")
                .into_iter()
                .any(|f| text(f) == "Sheet1!$B$1:$B$5")
        })
        .unwrap();
    let cache = elements(&reference.children, "numCache")[0];
    assert_eq!(
        elements(&cache.children, "ptCount")[0].attrs,
        [("val".into(), "5".into())]
    );
    let values: Vec<_> = elements(&cache.children, "pt")
        .into_iter()
        .map(|point| {
            (
                point
                    .attrs
                    .iter()
                    .find(|(key, _)| key == "idx")
                    .unwrap()
                    .1
                    .clone(),
                text(elements(&point.children, "v")[0]),
            )
        })
        .collect();
    assert_eq!(
        values,
        [
            ("1".into(), "0".into()),
            ("2".into(), "12.5".into()),
            ("3".into(), "0".into()),
            ("4".into(), "7".into())
        ]
    );
}

#[test]
fn inserting_axes_cannot_wrap_chart_anchors_off_the_end_of_a_sheet() {
    for columns in [false, true] {
        let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
        let drawing = book.options.drawings.get_mut(&0).unwrap();
        drawing.xml = if columns {
            drawing
                .xml
                .replace("<xdr:col>4</xdr:col>", "<xdr:col>16382</xdr:col>")
                .replace("<xdr:col>11</xdr:col>", "<xdr:col>16383</xdr:col>")
        } else {
            drawing
                .xml
                .replace("<xdr:row>8</xdr:row>", "<xdr:row>1048574</xdr:row>")
                .replace("<xdr:row>22</xdr:row>", "<xdr:row>1048575</xdr:row>")
        };
        let before = book.to_json();
        assert!(
            book.edit_axis(0, columns, 0, 2, LIMIT).is_err(),
            "inserting columns={columns} moved a chart to the wrong end of the sheet"
        );
        assert_eq!(book.to_json(), before);
        // Absolute drawings keep their physical position and do not move off
        // the sheet with the inserted cells.
        let drawing = book.options.drawings.get_mut(&0).unwrap();
        drawing.xml = drawing.xml.replace(
            "<xdr:twoCellAnchor>",
            "<xdr:twoCellAnchor editAs=\"absolute\">",
        );
        book.edit_axis(0, columns, 0, 2, LIMIT).unwrap();
        book.export_xlsx(LIMIT).unwrap();
    }
}
