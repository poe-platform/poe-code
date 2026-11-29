use office_package_rust::xml::{self, Node};
use safe_bash_rust::commands::spreadsheet::{Spreadsheet, inspect_chart, set_chart_legend};
const LIMIT: usize = 64 * 1024 * 1024;
const CHART: &str = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const FIXTURES: [&[u8]; 6] = [
    include_bytes!("fixtures/charts/chart_legend01.xlsx"),
    include_bytes!("fixtures/charts/chart_legend03.xlsx"),
    include_bytes!("fixtures/charts/chart_legend04.xlsx"),
    include_bytes!("fixtures/charts/chart_legend05.xlsx"),
    include_bytes!("fixtures/charts/chart_legend06.xlsx"),
    include_bytes!("fixtures/charts/chart_legend07.xlsx"),
];
fn chart(book: &Spreadsheet) -> &str {
    book.options.drawings[&0].charts.values().next().unwrap()
}
fn without_position(xml: &str) -> String {
    fn strip(nodes: &mut Vec<Node>) {
        nodes.retain(|n| !matches!(n, Node::Element(e) if e.namespace == CHART && e.tag.rsplit(':').next() == Some("legendPos")));
        for n in nodes {
            if let Node::Element(e) = n {
                strip(&mut e.children);
            }
        }
    }
    let mut nodes = xml::parse(xml, None, None).unwrap().nodes;
    strip(&mut nodes);
    format!("{nodes:?}")
}
#[test]
fn original_legend_positions_and_noop_identity() {
    for (bytes, expected) in FIXTURES.into_iter().zip([
        None,
        Some("tr"),
        Some("tr"),
        Some("r"),
        Some("r"),
        Some("r"),
    ]) {
        let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let xml = chart(&book);
        assert_eq!(
            inspect_chart(xml, &mut { LIMIT })
                .unwrap()
                .legend
                .as_deref(),
            expected
        );
        assert_eq!(
            set_chart_legend(xml, expected, &mut { LIMIT }).unwrap(),
            xml
        );
    }
}
#[test]
fn moving_legends_keeps_all_other_imported_settings_and_roundtrips() {
    for bytes in &FIXTURES[1..] {
        let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let original = chart(&book)
            .replace("xmlns:c=", "xmlns:q=")
            .replace("<c:", "<q:")
            .replace("</c:", "</q:");
        let info = inspect_chart(&original, &mut { LIMIT }).unwrap();
        for position in ["l", "r", "t", "b", "tr"] {
            let changed = set_chart_legend(&original, Some(position), &mut { LIMIT }).unwrap();
            let after = inspect_chart(&changed, &mut { LIMIT }).unwrap();
            assert_eq!(after.legend.as_deref(), Some(position));
            assert_eq!(after.sources, info.sources);
            assert_eq!(without_position(&changed), without_position(&original));
            *book
                .options
                .drawings
                .get_mut(&0)
                .unwrap()
                .charts
                .values_mut()
                .next()
                .unwrap() = changed;
            let reopened =
                Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            assert_eq!(
                inspect_chart(chart(&reopened), &mut { LIMIT })
                    .unwrap()
                    .legend
                    .as_deref(),
                Some(position)
            );
        }
    }
}
#[test]
fn creating_and_removing_legends_preserves_other_chart_content() {
    let book = Spreadsheet::import_xlsx(FIXTURES[0], LIMIT).unwrap();
    let original = chart(&book);
    for position in ["l", "r", "t", "b", "tr"] {
        let changed = set_chart_legend(original, Some(position), &mut { LIMIT }).unwrap();
        assert_eq!(
            inspect_chart(&changed, &mut { LIMIT })
                .unwrap()
                .legend
                .as_deref(),
            Some(position)
        );
        let removed = set_chart_legend(&changed, None, &mut { LIMIT }).unwrap();
        assert_eq!(
            format!("{:?}", xml::parse(&removed, None, None).unwrap().nodes),
            format!("{:?}", xml::parse(original, None, None).unwrap().nodes)
        );
    }
    assert!(set_chart_legend(original, Some("center"), &mut { LIMIT }).is_err());
    assert!(set_chart_legend(original, Some("l"), &mut 0).is_err());
    assert!(set_chart_legend("<chart/>", Some("l"), &mut { LIMIT }).is_err());
}

fn rectangles(svg: &str) -> Vec<[f64; 4]> {
    let nodes = xml::parse(svg, None, None).unwrap().nodes;
    let Node::Element(root) = nodes
        .iter()
        .find(|n| matches!(n, Node::Element(_)))
        .unwrap()
    else {
        unreachable!()
    };
    root.children
        .iter()
        .filter_map(|n| {
            let Node::Element(e) = n else { return None };
            if e.tag != "rect" {
                return None;
            }
            let value = |key: &str| {
                e.attrs
                    .iter()
                    .find(|(k, _)| k == key)
                    .and_then(|(_, v)| v.parse::<f64>().ok())
            };
            Some([value("x")?, value("y")?, value("width")?, value("height")?])
        })
        .collect()
}
#[test]
fn top_right_and_overlay_legends_render_in_their_authored_positions() {
    let book = Spreadsheet::import_xlsx(FIXTURES[2], LIMIT).unwrap();
    let original = chart(&book);
    let overlay = book.render_chart(0, original, [480., 288.], LIMIT).unwrap();
    let normal = book
        .render_chart(
            0,
            &original.replace("<c:overlay val=\"1\"/>", "<c:overlay val=\"0\"/>"),
            [480., 288.],
            LIMIT,
        )
        .unwrap();
    let normal_rects = rectangles(&normal);
    let overlay_rects = rectangles(&overlay);
    assert_eq!(normal_rects.len(), 3);
    assert_eq!(overlay_rects.len(), 3);
    assert!(
        normal_rects[0][1] < 40.,
        "top-right legend must align with plot top"
    );
    assert!(overlay.contains("data-legend=\"tr\""));
    // An overlay must not reserve a right margin: last plot gridline extends to 462.
    assert!(overlay.contains("h406.000\" stroke=\"var(--chart-line)"));
    assert!(normal.contains("h286.000\" stroke=\"var(--chart-line)"));
}

#[test]
fn explicit_placement_clears_manual_coordinates_but_keeps_other_legend_settings() {
    let book = Spreadsheet::import_xlsx(FIXTURES[4], LIMIT).unwrap();
    let original = chart(&book).replace(r#"<c:legendPos val="r"/><c:layout/>"#, r#"<c:legendPos val="r"/><c:layout><c:manualLayout><c:x val="0.8"/><c:y val="0.2"/></c:manualLayout><x:manualLayout xmlns:x="urn:extension"/></c:layout>"#);
    assert!(original.contains("<c:manualLayout>"));
    assert_eq!(
        set_chart_legend(&original, Some("r"), &mut { LIMIT }).unwrap(),
        original
    );
    let changed = set_chart_legend(&original, Some("l"), &mut { LIMIT }).unwrap();
    assert!(!changed.contains("<c:manualLayout>"));
    assert!(changed.contains("<x:manualLayout"));
    let expected = original.replace(
        r#"<c:manualLayout><c:x val="0.8"/><c:y val="0.2"/></c:manualLayout>"#,
        "",
    );
    assert_eq!(without_position(&changed), without_position(&expected));
}
