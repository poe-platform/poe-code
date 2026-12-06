use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::{Spreadsheet, chart};
const LIMIT: usize = 64 * 1024 * 1024;
fn attr<'a>(e: &'a Element, name: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.as_str())
}
fn walk(nodes: &[Node]) -> Vec<&Element> {
    let mut result = Vec::new();
    for n in nodes {
        if let Node::Element(e) = n {
            result.push(e);
            result.extend(walk(&e.children));
        }
    }
    result
}
fn bounds(svg: &str) -> Vec<chart::OrientedRectangle> {
    let doc = xml::parse(svg, None, None).unwrap();
    walk(&doc.nodes)
        .into_iter()
        .filter(|e| attr(e, "data-label").is_some())
        .map(|label| {
            let nodes = walk(&label.children);
            let transform = nodes.iter().find_map(|e| attr(e, "transform")).unwrap();
            let (point, angle) = transform
                .strip_prefix("translate(")
                .unwrap()
                .split_once(") rotate(")
                .unwrap();
            let point: Vec<f64> = point
                .split_whitespace()
                .map(|s| s.parse().unwrap())
                .collect();
            let angle = angle
                .trim_end_matches(')')
                .parse::<f64>()
                .unwrap()
                .to_radians();
            let rect = nodes.iter().find(|e| e.tag == "rect").unwrap();
            let n = |name| attr(rect, name).unwrap().parse::<f64>().unwrap();
            let (x, y, w, h) = (n("x"), n("y"), n("width"), n("height"));
            let (s, c) = angle.sin_cos();
            chart::OrientedRectangle {
                center: [
                    point[0] + (x + w / 2.) * c - (y + h / 2.) * s,
                    point[1] + (x + w / 2.) * s + (y + h / 2.) * c,
                ],
                width: w,
                height: h,
                angle,
            }
        })
        .collect()
}
#[test]
fn automatic_labels_avoid_each_other_across_series_and_chart_families() {
    for (name, bytes) in [
        (
            "line",
            include_bytes!("fixtures/charts/chart_data_labels05.xlsx").as_slice(),
        ),
        (
            "column",
            include_bytes!("fixtures/charts/chart_data_labels01.xlsx").as_slice(),
        ),
        (
            "pie",
            include_bytes!("fixtures/charts/chart_data_labels11.xlsx").as_slice(),
        ),
    ] {
        let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let edits: Vec<_> = (0..3)
            .flat_map(|column| {
                (0..5).map(move |row| {
                    (
                        0,
                        row,
                        column,
                        if name == "pie" && row == 4 {
                            "100"
                        } else {
                            "1"
                        },
                    )
                })
            })
            .collect();
        book.edit(&edits, LIMIT).unwrap();
        let mut source = book.options.drawings[&0]
            .charts
            .values()
            .next()
            .unwrap()
            .clone();
        for position in ["t", "b", "inBase"] {
            source = source.replace(&format!("<c:dLblPos val=\"{position}\"/>"), "");
        }
        if name == "column" {
            source = source.replace(
                "<c:dLbls>",
                "<c:dLbls><c:numFmt formatCode=\"0.0000000000\" sourceLinked=\"0\"/>",
            );
        }
        let svg = book.render_chart(0, &source, [800., 480.], LIMIT).unwrap();
        let labels = bounds(&svg);
        assert!(labels.len() >= 5);
        for i in 0..labels.len() {
            for j in 0..i {
                assert!(
                    !chart::rectangles_overlap(labels[i], labels[j]),
                    "{name}: labels {i} and {j} overlap: {:?} {:?}",
                    labels[i],
                    labels[j]
                );
            }
        }
    }
}

fn coincident_lines() -> (Spreadsheet, String) {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("fixtures/charts/chart_data_labels05.xlsx"),
        LIMIT,
    )
    .unwrap();
    let edits: Vec<_> = (0..3)
        .flat_map(|column| (0..5).map(move |row| (0, row, column, "1")))
        .collect();
    book.edit(&edits, LIMIT).unwrap();
    let source = book.options.drawings[&0]
        .charts
        .values()
        .next()
        .unwrap()
        .replace("<c:dLblPos val=\"t\"/>", "")
        .replace("<c:dLblPos val=\"b\"/>", "");
    (book, source)
}
fn clear(labels: &[chart::OrientedRectangle]) {
    for (i, &label) in labels.iter().enumerate() {
        for &other in &labels[..i] {
            assert!(
                !chart::rectangles_overlap(label, other),
                "{label:?} overlaps {other:?}"
            );
        }
    }
}
#[test]
fn authored_positions_in_later_series_are_fixed_obstacles() {
    let (book, source) = coincident_lines();
    let fixed = r#"<c:dLbl><c:idx val="0"/><c:layout><c:manualLayout><c:x val="0"/><c:y val="0"/></c:manualLayout></c:layout></c:dLbl>"#;
    let all = source.replace("<c:dLbls>", &format!("<c:dLbls>{fixed}"));
    let reference = bounds(&book.render_chart(0, &all, [800., 480.], LIMIT).unwrap());
    assert_eq!(reference[0], reference[5]); // Explicit collisions are preserved.
    let offset = source.rfind("<c:dLbls>").unwrap() + "<c:dLbls>".len();
    let later = format!("{}{fixed}{}", &source[..offset], &source[offset..]);
    let labels = bounds(&book.render_chart(0, &later, [800., 480.], LIMIT).unwrap());
    assert_eq!(labels[10], reference[10]);
    assert_ne!(labels[0], reference[0]);
    clear(&labels);
}
#[test]
fn rotated_labels_keep_content_and_fit_the_canvas_without_mutating_workbooks() {
    let (book, source) = coincident_lines();
    for rotation in [0, 30, 90, -45] {
        let source = source.replace(
            "<c:dLbls>",
            &format!(
                r#"<c:dLbls><c:txPr><a:bodyPr rot="{}"/><a:p/></c:txPr>"#,
                rotation * 60000
            ),
        );
        for canvas in [[800., 480.], [480., 288.]] {
            let before = book.to_json();
            let svg = book.render_chart(0, &source, canvas, LIMIT).unwrap();
            assert_eq!(book.to_json(), before);
            assert_eq!(book.render_chart(0, &source, canvas, LIMIT).unwrap(), svg);
            let labels = bounds(&svg);
            assert_eq!(labels.len(), 15);
            clear(&labels);
            for label in labels {
                let b = chart::oriented_bounds(label);
                assert!(
                    b.x >= -0.002
                        && b.y >= -0.002
                        && b.x + b.width <= canvas[0] + 0.002
                        && b.y + b.height <= canvas[1] + 0.002
                );
            }
        }
    }
}
#[test]
fn invalid_manual_coordinates_and_width_only_layouts_still_allow_automatic_placement() {
    let (book, source) = coincident_lines();
    for layout in [
        r#"<c:x val="NaN"/>"#,
        r#"<c:x val="1e308"/>"#,
        r#"<c:x xmlns:c="urn:foreign" val="0"/>"#,
        r#"<c:w val="0.1"/>"#,
    ] {
        let source = source.replace("<c:dLbls>", &format!(r#"<c:dLbls><c:dLbl><c:idx val="0"/><c:layout><c:manualLayout>{layout}</c:manualLayout></c:layout></c:dLbl>"#));
        let labels = bounds(&book.render_chart(0, &source, [800., 480.], LIMIT).unwrap());
        clear(&labels);
    }
}
#[test]
fn insufficient_space_retains_all_labels_and_budget_failure_is_reported() {
    let (book, source) = coincident_lines();
    let source = source.replace(
        "<c:dLbls>",
        r#"<c:dLbls><c:txPr><a:bodyPr/><a:p><a:pPr><a:defRPr sz="30000"/></a:pPr></a:p></c:txPr>"#,
    );
    let before = book.to_json();
    let svg = book.render_chart(0, &source, [480., 288.], LIMIT).unwrap();
    assert_eq!(bounds(&svg).len(), 15);
    assert_eq!(book.to_json(), before);
    assert!(book.render_chart(0, &source, [480., 288.], 128).is_err());
}

#[test]
fn automatic_layout_survives_json_and_excel_without_storing_rendered_positions() {
    let (mut book, source) = coincident_lines();
    let drawing = book.options.drawings.get_mut(&0).unwrap();
    let path = drawing.charts.keys().next().unwrap().clone();
    drawing.charts.insert(path, source.clone());
    let expected = bounds(&book.render_chart(0, &source, [800., 480.], LIMIT).unwrap());
    clear(&expected);
    book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    book.edit(&[(0, 20, 15, "Independent edit")], LIMIT)
        .unwrap();
    book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    let source = book.options.drawings[&0].charts.values().next().unwrap();
    assert!(!source.contains("manualLayout"));
    let actual = bounds(&book.render_chart(0, source, [800., 480.], LIMIT).unwrap());
    assert_eq!(actual, expected);
}
