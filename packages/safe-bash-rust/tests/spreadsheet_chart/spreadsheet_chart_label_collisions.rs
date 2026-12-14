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
            include_bytes!("../fixtures/charts/chart_data_labels05.xlsx").as_slice(),
        ),
        (
            "column",
            include_bytes!("../fixtures/charts/chart_data_labels01.xlsx").as_slice(),
        ),
        (
            "pie",
            include_bytes!("../fixtures/charts/chart_data_labels11.xlsx").as_slice(),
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
        include_bytes!("../fixtures/charts/chart_data_labels05.xlsx"),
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

fn series_segments(svg: &str) -> Vec<chart::OrientedRectangle> {
    let doc = xml::parse(svg, None, None).unwrap();
    let mut result = Vec::new();
    for series in walk(&doc.nodes)
        .into_iter()
        .filter(|e| attr(e, "data-series").is_some())
    {
        for path in walk(&series.children)
            .into_iter()
            .filter(|e| e.tag == "path")
        {
            if attr(path, "fill") != Some("none")
                || matches!(attr(path, "stroke"), None | Some("none"))
            {
                continue;
            }
            let d = attr(path, "d").unwrap();
            let width: f64 = attr(path, "stroke-width").unwrap().parse().unwrap();
            if width == 0. {
                continue;
            }
            let mut previous: Option<[f64; 2]> = None;
            for command in d.split_inclusive(['M', 'L']).skip(1) {
                let point: Vec<f64> = command
                    .trim_end_matches(['M', 'L'])
                    .split_whitespace()
                    .map(|v| v.parse().unwrap())
                    .collect();
                assert_eq!(point.len(), 2, "{command}");
                let point = [point[0], point[1]];
                if let Some([x, y]) = previous {
                    let (dx, dy): (f64, f64) = (point[0] - x, point[1] - y);
                    result.push(chart::OrientedRectangle {
                        center: [(x + point[0]) / 2., (y + point[1]) / 2.],
                        width: dx.hypot(dy),
                        height: width,
                        angle: dy.atan2(dx),
                    });
                }
                previous = if command.ends_with('M') {
                    None
                } else {
                    Some(point)
                };
            }
        }
    }
    result
}
#[test]
fn automatic_labels_do_not_intersect_visible_series_lines() {
    let (mut book, source) = coincident_lines();
    for values in [
        ["1"; 5],
        ["1", "3", "5", "7", "9"],
        ["9", "7", "5", "3", "1"],
    ] {
        let edits: Vec<_> = (0..3)
            .flat_map(|column| (0..5).map(move |row| (0, row, column, values[row])))
            .collect();
        book.edit(&edits, LIMIT).unwrap();
        for rotation in [0, 30] {
            let source = source.replace(
                "<c:dLbls>",
                &format!(
                    r#"<c:dLbls><c:txPr><a:bodyPr rot="{}"/><a:p/></c:txPr>"#,
                    rotation * 60000
                ),
            );
            let svg = book.render_chart(0, &source, [800., 480.], LIMIT).unwrap();
            let lines = series_segments(&svg);
            assert_eq!(lines.len(), 12);
            let labels = bounds(&svg);
            clear(&labels);
            for label in labels {
                for &line in &lines {
                    assert!(
                        !chart::rectangles_overlap(label, line),
                        "Label {label:?} crosses visible line {line:?}"
                    );
                }
            }
        }
    }
}

#[test]
fn automatic_labels_avoid_large_visible_markers() {
    let (book, source) = coincident_lines();
    let source = source.replace(
        r#"<c:symbol val="none"/>"#,
        r#"<c:symbol val="square"/><c:size val="48"/>"#,
    );
    let svg = book.render_chart(0, &source, [800., 480.], LIMIT).unwrap();
    let doc = xml::parse(&svg, None, None).unwrap();
    let mut markers = Vec::new();
    for marker in walk(&doc.nodes)
        .into_iter()
        .filter(|e| attr(e, "data-series").is_some())
        .flat_map(|series| walk(&series.children))
        .filter(|e| attr(e, "data-marker") == Some("square"))
    {
        let path = walk(&marker.children)
            .into_iter()
            .find(|e| e.tag == "path")
            .unwrap();
        let points: Vec<f64> = attr(path, "d")
            .unwrap()
            .split(['M', 'L', 'Z', ' '])
            .filter(|v| !v.is_empty())
            .map(|v| v.parse().unwrap())
            .collect();
        let (mut x0, mut y0, mut x1, mut y1) = (
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        );
        for p in points.as_chunks::<2>().0.iter() {
            x0 = x0.min(p[0]);
            y0 = y0.min(p[1]);
            x1 = x1.max(p[0]);
            y1 = y1.max(p[1]);
        }
        // Legend swatches are not in the plot and do not constrain these labels.
        if x1 - x0 > 60. {
            markers.push(chart::OrientedRectangle {
                center: [(x0 + x1) / 2., (y0 + y1) / 2.],
                width: x1 - x0,
                height: y1 - y0,
                angle: 0.,
            });
        }
    }
    assert_eq!(markers.len(), 15);
    let labels = bounds(&svg);
    clear(&labels);
    for label in labels {
        for &marker in &markers {
            assert!(
                !chart::rectangles_overlap(label, marker),
                "Label {label:?} crosses marker {marker:?}"
            );
        }
    }
}

#[test]
fn hidden_lines_do_not_reserve_space_and_fixed_positions_ignore_plot_obstacles() {
    let (book, source) = coincident_lines();
    let hidden = |paint: &str, source: &str| {
        source.replace("<c:ser>", &format!("<c:ser><c:spPr>{paint}</c:spPr>"))
    };
    let invisible = [
        r#"<a:ln><a:noFill/></a:ln>"#,
        r#"<a:ln><a:solidFill><a:srgbClr val="000000"><a:alpha val="0"/></a:srgbClr></a:solidFill></a:ln>"#,
    ];
    let reference = bounds(
        &book
            .render_chart(0, &hidden(invisible[0], &source), [800., 480.], LIMIT)
            .unwrap(),
    );
    for paint in invisible {
        let svg = book
            .render_chart(0, &hidden(paint, &source), [800., 480.], LIMIT)
            .unwrap();
        assert_eq!(bounds(&svg), reference, "{paint}");
    }
    let fixed = source.replace("<c:dLbls>", r#"<c:dLbls><c:dLblPos val="r"/>"#);
    let visible = bounds(&book.render_chart(0, &fixed, [800., 480.], LIMIT).unwrap());
    let hidden = bounds(
        &book
            .render_chart(0, &hidden(invisible[0], &fixed), [800., 480.], LIMIT)
            .unwrap(),
    );
    assert_eq!(visible, hidden);
    assert_eq!(visible[0], visible[5]);
}

#[test]
fn zero_width_hairlines_remain_obstacles_but_hidden_markers_do_not() {
    let (book, source) = coincident_lines();
    // Apache POI DrawShape.getStroke treats OOXML width zero as a 0.25pt hairline.
    let hairline = source.replace("<c:ser>", r#"<c:ser><c:spPr><a:ln w="0"/></c:spPr>"#);
    let svg = book
        .render_chart(0, &hairline, [800., 480.], LIMIT)
        .unwrap();
    let lines = series_segments(&svg);
    assert_eq!(lines.len(), 12);
    for line in &lines {
        assert!((line.height - 1. / 3.).abs() < 0.001);
    }
    for label in bounds(&svg) {
        for &line in &lines {
            assert!(!chart::rectangles_overlap(label, line));
        }
    }
    let hidden = source.replace(r#"<c:symbol val="none"/>"#,
        r#"<c:symbol val="square"/><c:size val="48"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>"#);
    // Keep the authored radius identical: Excel preserves that anchor offset
    // even for hidden markers. This checks obstacle collection independently.
    let absent = source.replace(r#"<c:symbol val="none"/>"#,
        r#"<c:symbol val="none"/><c:size val="48"/>"#);
    let normal = book.render_chart(0, &absent, [800., 480.], LIMIT).unwrap();
    let invisible = book.render_chart(0, &hidden, [800., 480.], LIMIT).unwrap();
    assert_eq!(bounds(&normal), bounds(&invisible));
}
