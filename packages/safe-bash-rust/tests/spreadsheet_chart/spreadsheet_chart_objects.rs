use office_package_rust::xml::{self, Node};
use safe_bash_rust::commands::spreadsheet::{Spreadsheet, WorksheetDrawing};
const LIMIT: usize = 64 * 1024 * 1024;
const BAR: &[u8] = include_bytes!("../fixtures/charts/chart_bar01.xlsx");
const LINE: &[u8] = include_bytes!("../fixtures/charts/chart_line01.xlsx");

fn drawing(source: &[u8]) -> WorksheetDrawing {
    Spreadsheet::import_xlsx(source, LIMIT)
        .unwrap()
        .options
        .drawings
        .remove(&0)
        .unwrap()
}
fn values(nodes: &[Node], namespace: &str, name: &str, attribute: &str) -> Vec<String> {
    let mut output = Vec::new();
    for node in nodes {
        if let Node::Element(node) = node {
            if node.namespace == namespace && node.tag.rsplit(':').next() == Some(name) {
                output.extend(
                    node.attrs
                        .iter()
                        .filter(|(key, _)| key == attribute)
                        .map(|(_, v)| v.clone()),
                );
            }
            output.extend(values(&node.children, namespace, name, attribute));
        }
    }
    output
}

#[test]
fn original_xlsxwriter_charts_split_and_reassemble_as_independent_objects() {
    let bar = drawing(BAR);
    let line = drawing(LINE);
    let before = [bar.xml.clone(), line.xml.clone()];
    let parts = bar.chart_objects(&mut { LIMIT }).unwrap();
    assert_eq!(parts.len(), 1);
    assert_eq!(parts[0].xml, bar.xml);
    assert_eq!(parts[0].charts, bar.charts);
    let unchanged =
        WorksheetDrawing::from_chart_objects(&[("rId1", &bar)], &mut { LIMIT }).unwrap();
    assert_eq!(unchanged.xml, bar.xml);
    let joined =
        WorksheetDrawing::from_chart_objects(&[("sales", &bar), ("trend", &line)], &mut { LIMIT })
            .unwrap();
    let parts = joined.chart_objects(&mut { LIMIT }).unwrap();
    assert_eq!(parts.len(), 2);
    assert_eq!(parts[0].charts["sales"], bar.charts["rId1"]);
    assert_eq!(parts[1].charts["trend"], line.charts["rId1"]);
    let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    let mut moved = parts[0].anchors(&book.sheets[0], &mut { LIMIT }).unwrap();
    if let safe_bash_rust::commands::spreadsheet::DrawingAnchor::TwoCell { from, to } =
        &mut moved[0]
    {
        from.row += 10;
        to.row += 10;
    }
    let mut first = parts[0].clone();
    first
        .set_anchors(&book.sheets[0], &moved, &mut { LIMIT })
        .unwrap();
    let joined =
        WorksheetDrawing::from_chart_objects(&[("sales", &first), ("trend", &parts[1])], &mut {
            LIMIT
        })
        .unwrap();
    let parsed = xml::parse(&joined.xml, None, None).unwrap();
    let ids = values(
        &parsed.nodes,
        "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing",
        "cNvPr",
        "id",
    );
    assert_eq!(ids, ["1", "2"]);
    book.options.drawings.insert(0, joined);
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    let anchors = reopened.options.drawings[&0]
        .anchors(&reopened.sheets[0], &mut { LIMIT })
        .unwrap();
    assert_eq!(anchors[0], moved[0]);
    assert_eq!(
        anchors[1],
        line.anchors(&reopened.sheets[0], &mut { LIMIT }).unwrap()[0]
    );
    let rendered = reopened
        .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
        .unwrap();
    assert!(
        rendered[0]
            .svg
            .as_ref()
            .unwrap()
            .contains("data-chart=\"bar\"")
    );
    assert!(
        rendered[1]
            .svg
            .as_ref()
            .unwrap()
            .contains("data-chart=\"line\"")
    );
    assert_eq!([bar.xml, line.xml], before);
}

#[test]
fn independently_scoped_prefixes_and_authored_extensions_survive_composition() {
    let original = drawing(BAR);
    let mut alias = drawing(LINE);
    alias.xml = alias
        .xml
        .replace("xmlns:xdr=", "xmlns:draw=")
        .replace("xdr:", "draw:")
        .replace("xmlns:r=", "xmlns:rel=")
        .replace("r:id=", "rel:id=")
        .replace(
            "<draw:wsDr ",
            "<draw:wsDr xmlns:custom=\"urn:vendor\" custom:layout=\"retain\" ",
        );
    let joined =
        WorksheetDrawing::from_chart_objects(&[("a", &original), ("b", &alias)], &mut { LIMIT })
            .unwrap();
    let parts = joined.chart_objects(&mut { LIMIT }).unwrap();
    assert_eq!(parts.len(), 2);
    assert!(parts[1].xml.contains("custom:layout=\"retain\""));
    assert!(parts[1].xml.contains("xmlns:custom=\"urn:vendor\""));
    assert_eq!(parts[1].charts["b"], alias.charts["rId1"]);
    let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    book.options.drawings.insert(0, joined);
    assert!(Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).is_ok());
}

#[test]
fn composition_rejects_duplicate_ids_multi_object_inputs_and_exhausted_work() {
    let bar = drawing(BAR);
    assert!(bar.chart_objects(&mut 1).is_err());
    assert!(WorksheetDrawing::from_chart_objects(&[("a", &bar)], &mut 1).is_err());
    assert!(
        WorksheetDrawing::from_chart_objects(&[("a", &bar), ("a", &bar)], &mut { LIMIT }).is_err()
    );
    let joined =
        WorksheetDrawing::from_chart_objects(&[("a", &bar), ("b", &bar)], &mut { LIMIT }).unwrap();
    assert!(WorksheetDrawing::from_chart_objects(&[("a", &joined)], &mut { LIMIT }).is_err());
    for id in ["", "0start", "a:b", "x/><y", "a b", "a\n"] {
        assert!(WorksheetDrawing::from_chart_objects(&[(id, &bar)], &mut { LIMIT }).is_err());
    }
    let unicode = WorksheetDrawing::from_chart_objects(&[("売上", &bar)], &mut { LIMIT }).unwrap();
    assert!(unicode.charts.contains_key("売上"));
    let empty = WorksheetDrawing::from_chart_objects(&[], &mut { LIMIT }).unwrap();
    assert!(empty.chart_objects(&mut { LIMIT }).unwrap().is_empty());
}

#[test]
fn repeated_chart_parts_become_independent_without_duplicating_drawing_comments() {
    let mut shared = drawing(BAR);
    let start = shared.xml.find("<xdr:twoCellAnchor>").unwrap();
    let end = shared.xml.find("</xdr:twoCellAnchor>").unwrap() + "</xdr:twoCellAnchor>".len();
    let second = shared.xml[start..end].to_owned();
    shared.xml.insert_str(
        end,
        &format!("<!--between charts--><?layout keep?>{second}"),
    );
    shared.xml.push_str("<!--after drawing-->");
    let mut parts = shared.chart_objects(&mut { LIMIT }).unwrap();
    assert_eq!(parts.len(), 2);
    assert_eq!(parts[0].charts, parts[1].charts);
    parts[1]
        .charts
        .get_mut("rId1")
        .unwrap()
        .push_str("<!--independent-->");
    let joined = WorksheetDrawing::from_chart_objects(
        &[("first", &parts[0]), ("second", &parts[1])],
        &mut { LIMIT },
    )
    .unwrap();
    assert_eq!(joined.xml.matches("<!--between charts-->").count(), 1);
    assert_eq!(joined.xml.matches("<?layout keep?>").count(), 1);
    assert_eq!(joined.xml.matches("<!--after drawing-->").count(), 1);
    assert!(!joined.charts["first"].contains("<!--independent-->"));
    assert!(joined.charts["second"].contains("<!--independent-->"));
    assert!(!shared.charts["rId1"].contains("<!--independent-->"));
}
