use diagram_renderer_rust::render_mermaid;
use document_ast_rust::vector::NodeKind;

#[test]
fn radar_fixture_renders_labels_and_proportional_closed_curve() {
    let output = render_mermaid("radar-beta\n axis A, B, C\n curve c{1,2,3}", 65536).unwrap();
    for label in [">A<", ">B<", ">C<", ">c<"] {
        assert!(output.svg.contains(label), "{}", output.svg);
    }
    let NodeKind::Group(nodes) = &output.scene.nodes[0].kind else {
        panic!("scene")
    };
    assert!(nodes.iter().any(
        |n| matches!(&n.kind, NodeKind::Path {path, fill: None, ..} if path.segments.len() >= 4)
    ));
}

#[test]
fn recorded_mermaid_13_radar_cases_retain_visible_content() {
    use mcp_protocol_rust::json::{self, Value};
    let reference = json::parse(
        include_bytes!("fixtures/radar-mermaid-13.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(cases) = reference.get("cases").unwrap() else {
        panic!("cases")
    };
    for case in cases {
        let Value::String(source) = case.get("source").unwrap() else {
            panic!("source")
        };
        let source = String::from_utf16(source).unwrap();
        let output = render_mermaid(&source, 65536);
        if case.get("accepted") == Some(&Value::Bool(false)) {
            assert!(output.unwrap_err().contains("E_SYNTAX"));
            continue;
        }
        let output = output.unwrap_or_else(|e| panic!("{source}: {e}"));
        let NodeKind::Group(nodes) = &output.scene.nodes[0].kind else {
            panic!("scene")
        };
        let Value::Array(texts) = case.get("texts").unwrap() else {
            panic!("texts")
        };
        let labels: Vec<_> = nodes
            .iter()
            .filter_map(|n| match &n.kind {
                NodeKind::Text(t) => Some(t.text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(labels.len(), texts.len(), "{source}");
        for label in texts {
            let Value::String(label) = label else {
                panic!("label")
            };
            assert!(
                labels.contains(&String::from_utf16(label).unwrap().as_str()),
                "{source}"
            );
        }
        assert!(!output.svg.contains("NaN") && !output.svg.contains("Infinity"));
    }
}

#[test]
fn radial_values_have_clockwise_order_and_scale_proportions() {
    use document_ast_rust::vector::PathSegment;
    for (source, expected) in [
        (
            "radar-beta\naxis A,B,C\ncurve c{1,2,3}\nshowLegend false\nticks 0",
            [1. / 3., 2. / 3., 1.],
        ),
        (
            "radar:\naxis A,B,C\ncurve c{C:9,A:1,B:3}\nmin 2\nmax 6\nshowLegend false\nticks 0",
            [0., 0.25, 1.],
        ),
    ] {
        let output = render_mermaid(source, 65536).unwrap();
        let NodeKind::Group(nodes) = &output.scene.nodes[0].kind else {
            panic!("scene")
        };
        let paths: Vec<_> = nodes
            .iter()
            .filter_map(|n| match &n.kind {
                NodeKind::Path {
                    path, fill: None, ..
                } => Some(path),
                _ => None,
            })
            .collect();
        assert_eq!(paths.len(), 4);
        let PathSegment::MoveTo(origin) = paths[0].segments[0] else {
            panic!("origin")
        };
        let points: Vec<_> = paths[3]
            .segments
            .iter()
            .filter_map(|s| match s {
                PathSegment::MoveTo(p) | PathSegment::LineTo(p) => Some(*p),
                _ => None,
            })
            .collect();
        assert_eq!(points.len(), 4);
        assert_eq!(points[0], points[3]);
        for (p, fraction) in points.iter().zip(expected) {
            assert!(((p[0] - origin[0]).hypot(p[1] - origin[1]) / 200. - fraction).abs() < 1e-9);
        }
        assert!(points[1][0] > origin[0] && points[2][0] < origin[0]);
    }
}

#[test]
fn radar_malformed_data_and_resource_limits_fail() {
    for body in [
        "axis A\ncurve c{}",
        "axis A\ncurve c{1e3}",
        "axis A\ncurve c{.5}",
        "axis A\ncurve c{1,}",
        "axis A\nshowLegend yes",
    ] {
        assert!(
            render_mermaid(&format!("radar-beta\n{body}"), 65536)
                .unwrap_err()
                .contains("E_SYNTAX")
        );
    }
    assert!(
        render_mermaid("radar-beta\naxis A[\"<script>\"]", 65536)
            .unwrap_err()
            .contains("E_UNSUPPORTED")
    );
    let source = format!("radar-beta\naxis {}", vec!["A"; 5000].join(","));
    assert!(
        render_mermaid(&source, 65536)
            .unwrap_err()
            .contains("E_LIMIT")
    );
    assert!(
        render_mermaid("radar-beta\naxis A,B,C\ncurve c{1,2,3}", 4096)
            .unwrap_err()
            .contains("E_LIMIT")
    );
    assert!(
        render_mermaid(
            "radar-beta\naxis A,B,C\ncurve c{1,2,3}\nticks 0.000000001",
            65536
        )
        .unwrap_err()
        .contains("E_LIMIT")
    );
}
