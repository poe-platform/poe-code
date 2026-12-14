use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 64 * 1024 * 1024;
const INPUTS: [(&[u8], usize, [f64; 2]); 4] = [
    (
        include_bytes!("../fixtures/charts/testDataPointLabelCustomPos.xlsx"),
        0,
        [-0.14621409921671025, -5.2887961029923464E-2],
    ),
    (
        include_bytes!("../fixtures/charts/testTdf130032.xlsx"),
        1,
        [-0.0438333333333334, 0.086794050743657],
    ),
    (
        include_bytes!("../fixtures/charts/tdf134978.xlsx"),
        2,
        [-0.040_273_622_047_244_09, -0.256_353_528_725_576],
    ),
    (
        include_bytes!("../fixtures/charts/testCustomPosDataLabels.xlsx"),
        2,
        [-0.11027682973075476, -0.0742140311063737],
    ),
];

fn source(book: &Spreadsheet) -> &str {
    book.options.drawings[&0].charts.values().next().unwrap()
}
fn layout(source: &str, value: &str) -> String {
    assert_eq!(source.matches("<c:manualLayout>").count(), 1);
    let start = source.find("<c:manualLayout>").unwrap();
    let end = source.find("</c:manualLayout>").unwrap() + "</c:manualLayout>".len();
    format!(
        "{}<c:manualLayout>{value}</c:manualLayout>{}",
        &source[..start],
        &source[end..]
    )
}
fn attr<'a>(e: &'a Element, key: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}
fn walk(nodes: &[Node]) -> Vec<&Element> {
    let mut result = Vec::new();
    for node in nodes {
        if let Node::Element(e) = node {
            result.push(e);
            result.extend(walk(&e.children));
        }
    }
    result
}
fn label(svg: &str, index: usize) -> Element {
    let doc = xml::parse(svg, None, None).unwrap();
    walk(&doc.nodes)
        .into_iter()
        .find(|e| attr(e, "data-label") == Some(&index.to_string()))
        .unwrap()
        .clone()
}
fn position(label: &Element) -> [f64; 2] {
    let transform = walk(&label.children)
        .into_iter()
        .find_map(|e| attr(e, "transform"))
        .unwrap();
    let values: Vec<f64> = transform
        .strip_prefix("translate(")
        .unwrap()
        .split(')')
        .next()
        .unwrap()
        .split_whitespace()
        .map(|n| n.parse().unwrap())
        .collect();
    [values[0], values[1]]
}
fn render(book: &Spreadsheet, source: &str, canvas: [f64; 2], index: usize) -> Element {
    label(&book.render_chart(0, source, canvas, LIMIT).unwrap(), index)
}
fn close(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 0.003, "{actual} != {expected}");
}

// Ported unchanged coordinate assertions from LibreOffice chart2import2.cxx
// (testDataPointLabelCustomPos, testTdf130032, testTdf134978) and chart2export2.cxx
// (testCustomPositionofDataLabel), d5c36526e8cd74b16bcb9964d3ecd69d13b9e32a.
// MPL-2.0; see LICENSE.LibreOffice and fixtures/charts/README.md.
#[test]
fn original_libreoffice_label_offsets_scale_with_chart_dimensions() {
    for (bytes, index, expected) in INPUTS {
        let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let source = source(&book);
        let doc = xml::parse(source, None, None).unwrap();
        let manual = walk(&doc.nodes)
            .into_iter()
            .find(|e| e.tag == "c:manualLayout")
            .unwrap();
        for (axis, expected) in ["c:x", "c:y"].into_iter().zip(expected) {
            let value = walk(&manual.children)
                .into_iter()
                .find(|e| e.tag == axis)
                .unwrap();
            assert!((attr(value, "val").unwrap().parse::<f64>().unwrap() - expected).abs() < 1e-7);
        }
        for canvas in [[800., 480.], [1600., 960.]] {
            let auto = position(&render(&book, &layout(source, ""), canvas, index));
            let placed = position(&render(&book, source, canvas, index));
            for i in 0..2 {
                close(placed[i] - auto[i], expected[i] * canvas[i]);
            }
        }
    }
}

#[test]
fn custom_positions_survive_edits_json_and_excel_without_rewriting_the_source() {
    for (bytes, index, expected) in INPUTS {
        let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
        for stage in 0..3 {
            let before = book.to_json();
            let auto = position(&render(
                &book,
                &layout(source(&book), ""),
                [800., 480.],
                index,
            ));
            let placed = position(&render(&book, source(&book), [800., 480.], index));
            close(placed[0] - auto[0], expected[0] * 800.);
            close(placed[1] - auto[1], expected[1] * 480.);
            assert_eq!(book.to_json(), before);
            assert!(book
                .render_chart(0, source(&book), [800., 480.], 128)
                .is_err());
            if stage == 0 {
                book = Spreadsheet::from_json(&before, LIMIT).unwrap();
                book.edit(&[(0, 20, 15, "Independent edit")], LIMIT)
                    .unwrap();
            } else if stage == 1 {
                book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            }
        }
    }
}

#[test]
fn edge_coordinates_partial_axes_and_invalid_values_keep_independent_defaults() {
    let (bytes, index, _) = INPUTS[1];
    let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    let source = source(&book);
    let canvas = [800., 480.];
    let auto = position(&render(&book, &layout(source, ""), canvas, index));
    let placed = render(
        &book,
        &layout(
            source,
            r#"<c:xMode val="edge"/><c:yMode val="edge"/><c:x val="0.25"/><c:y val="0.4"/>"#,
        ),
        canvas,
        index,
    );
    let rect = walk(&placed.children)
        .into_iter()
        .find(|e| e.tag == "rect")
        .unwrap();
    let point = position(&placed);
    close(
        point[0] + attr(rect, "x").unwrap().parse::<f64>().unwrap(),
        200.,
    );
    close(
        point[1] + attr(rect, "y").unwrap().parse::<f64>().unwrap(),
        192.,
    );
    let point = position(&render(
        &book,
        &layout(source, r#"<c:x val="0.1"/>"#),
        canvas,
        index,
    ));
    close(point[0], auto[0] + 80.);
    close(point[1], auto[1]);
    for invalid in ["NaN", "INF", "-Infinity", "nonsense", "1e308"] {
        let point = position(&render(
            &book,
            &layout(
                source,
                &format!(r#"<c:x val="{invalid}"/><c:y val="0.1"/>"#),
            ),
            canvas,
            index,
        ));
        close(point[0], auto[0]);
        close(point[1], auto[1] + 48.);
    }
    let point = position(&render(
        &book,
        &layout(
            source,
            r#"<c:x xmlns:c="urn:foreign" val="0.5"/><c:y val="0.1"/>"#,
        ),
        canvas,
        index,
    ));
    close(point[0], auto[0]);
    close(point[1], auto[1] + 48.);
    let point = position(&render(
        &book,
        &layout(source, r#"<c:x val="-2"/>"#),
        canvas,
        index,
    ));
    close(point[0], auto[0] - 1600.); // Authored off-canvas positions are not clamped away.
}

#[test]
fn moved_pie_labels_connect_to_the_nearest_border_and_respect_hidden_leaders() {
    let (bytes, index, _) = INPUTS[2];
    let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    let source = layout(
        source(&book),
        r#"<c:xMode val="edge"/><c:yMode val="edge"/><c:x val="0.8"/><c:y val="0.1"/>"#,
    );
    let label = render(&book, &source, [800., 480.], index);
    let elements = walk(&label.children);
    let leaders: Vec<_> = elements.iter().filter(|e| e.tag == "path").collect();
    assert_eq!(leaders.len(), 1);
    let numbers: Vec<f64> = attr(leaders[0], "d")
        .unwrap()
        .split(['M', 'L', ' '])
        .filter(|s| !s.is_empty())
        .map(|n| n.parse().unwrap())
        .collect();
    let rect = elements.iter().find(|e| e.tag == "rect").unwrap();
    let number = |name| attr(rect, name).unwrap().parse::<f64>().unwrap();
    close(numbers[2], numbers[0].clamp(640., 640. + number("width")));
    close(numbers[3], numbers[1].clamp(48., 48. + number("height")));
    let hidden = render(
        &book,
        &source.replace(
            r#"<c:showLeaderLines val="1"/>"#,
            r#"<c:showLeaderLines val="0"/>"#,
        ),
        [800., 480.],
        index,
    );
    assert!(walk(&hidden.children).iter().all(|e| e.tag != "path"));
}

#[test]
fn rotated_label_leaders_end_on_the_text_box_border() {
    let (bytes, index, _) = INPUTS[2];
    let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    for angle in [15_f64, 45., 90.] {
        let source = layout(
            source(&book),
            r#"<c:xMode val="edge"/><c:yMode val="edge"/><c:x val="0.8"/><c:y val="0.1"/>"#,
        )
        .replacen(
            "</c:manualLayout></c:layout>",
            &format!(
                r#"</c:manualLayout></c:layout><c:txPr><a:bodyPr rot="{}"/><a:p/></c:txPr>"#,
                angle * 60000.
            ),
            1,
        );
        let label = render(&book, &source, [800., 480.], index);
        let origin = position(&label);
        let elements = walk(&label.children);
        let path = elements.iter().find(|e| e.tag == "path").unwrap();
        let numbers: Vec<f64> = attr(path, "d")
            .unwrap()
            .split(['M', 'L', ' '])
            .filter(|s| !s.is_empty())
            .map(|n| n.parse().unwrap())
            .collect();
        let (sin, cos) = angle.to_radians().sin_cos();
        let (dx, dy) = (numbers[2] - origin[0], numbers[3] - origin[1]);
        let (x, y) = (dx * cos + dy * sin, dy * cos - dx * sin);
        let rect = elements.iter().find(|e| e.tag == "rect").unwrap();
        let number = |name| attr(rect, name).unwrap().parse::<f64>().unwrap();
        let (left, top, right, bottom) = (
            number("x"),
            number("y"),
            number("x") + number("width"),
            number("y") + number("height"),
        );
        assert!(
            x >= left - 0.003 && x <= right + 0.003 && y >= top - 0.003 && y <= bottom + 0.003,
            "{angle}: {x} {y}"
        );
        assert!(
            (x - left)
                .abs()
                .min((x - right).abs())
                .min((y - top).abs())
                .min((y - bottom).abs())
                < 0.003
        );
    }
}
