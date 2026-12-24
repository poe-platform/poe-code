use diagram_renderer_rust::render_mermaid;
use document_ast_rust::vector::NodeKind;

#[test]
fn xychart_renders_the_reported_categories_and_proportional_bars() {
    let output = render_mermaid(
        "xychart-beta\n x-axis [a,b,c]\n y-axis 0 --> 10\n bar [1,2,3]",
        65536,
    )
    .unwrap();
    for label in [">a<", ">b<", ">c<"] {
        assert!(output.svg.contains(label), "{}", output.svg);
    }
    let NodeKind::Group(nodes) = &output.scene.nodes[0].kind else {
        panic!("vector scene")
    };
    let bars: Vec<_> = nodes
        .iter()
        .filter(|node| {
            matches!(&node.kind, NodeKind::Path { fill: Some(_), .. })
                && node.bounds[2] < 200.
                && node.bounds[3] > 0.
        })
        .collect();
    assert_eq!(bars.len(), 3);
    assert!((bars[1].bounds[3] / bars[0].bounds[3] - 2.).abs() < 1e-9);
    assert!((bars[2].bounds[3] / bars[0].bounds[3] - 3.).abs() < 1e-9);
}

#[test]
fn recorded_mermaid_13_cases_keep_labels_and_series() {
    use mcp_protocol_rust::json::{self, Value};
    let reference = json::parse(
        include_bytes!("fixtures/xychart-mermaid-13.json"),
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
        for text in texts {
            let Value::String(text) = text else {
                panic!("text")
            };
            let text = String::from_utf16(text).unwrap();
            if text.parse::<f64>().is_ok() {
                continue;
            } // Tick spacing is renderer-specific.
            assert!(
                nodes
                    .iter()
                    .any(|n| matches!(&n.kind, NodeKind::Text(t) if t.text == text)),
                "{source}: {text}"
            );
        }
        let Value::Array(bars) = case.get("bars").unwrap() else {
            panic!("bars")
        };
        let filled = nodes
            .iter()
            .filter(|n| matches!(&n.kind, NodeKind::Path { fill: Some(_), .. }))
            .count();
        assert_eq!(filled - 1, bars.len(), "{source}"); // Exclude the canvas background.
        let Value::Array(lines) = case.get("lines").unwrap() else {
            panic!("lines")
        };
        let polylines = nodes.iter().filter(|n| matches!(&n.kind, NodeKind::Path { path, fill: None, .. } if path.segments.len() > 2)).count();
        if source.contains("horizontal") {
            // This fixture has two line points; six other paths are grid lines.
            assert_eq!(
                nodes
                    .iter()
                    .filter(|n| matches!(&n.kind, NodeKind::Path { fill: None, .. }))
                    .count(),
                6 + lines.len()
            );
        } else {
            assert_eq!(polylines, lines.len(), "{source}");
        }
    }
}

#[test]
fn horizontal_negative_bars_share_zero_and_line_order() {
    let output = render_mermaid(
        "xychart-beta horizontal\nx-axis [loss,gain]\ny-axis -10 --> 10\nbar [-5,8]\nline [-2,6]",
        65536,
    )
    .unwrap();
    let NodeKind::Group(nodes) = &output.scene.nodes[0].kind else {
        panic!("scene")
    };
    let bars: Vec<_> = nodes
        .iter()
        .filter(|n| matches!(&n.kind, NodeKind::Path { fill: Some(_), .. }))
        .skip(1)
        .collect();
    assert_eq!(bars.len(), 2);
    assert!((bars[0].bounds[0] + bars[0].bounds[2] - bars[1].bounds[0]).abs() < 1e-9);
    assert!((bars[1].bounds[2] / bars[0].bounds[2] - 1.6).abs() < 1e-9);
    assert!(bars[0].bounds[1] < bars[1].bounds[1]);
}

#[test]
fn malformed_and_excessive_charts_fail_before_rendering() {
    for body in [
        "bar []",
        "bar [1,]",
        "bar [1e3]",
        "bar [Infinity]",
        "bar [1]\nline [2,3]",
        "x-axis [a,b]\nbar [1]",
        "y-axis 2 --> 1\nbar [1]",
        "bar [1]\nunknown [2]",
        "x-axis [\"<script>\"]\nbar [1]",
    ] {
        let error = render_mermaid(&format!("xychart-beta\n{body}"), 65536).unwrap_err();
        assert!(
            error.contains("E_SYNTAX") || error.contains("E_UNSUPPORTED"),
            "{body}: {error}"
        );
    }
    let source = format!("xychart-beta\nbar [{}]", vec!["1"; 5000].join(","));
    assert!(
        render_mermaid(&source, 65536)
            .unwrap_err()
            .contains("E_LIMIT")
    );
    let source = format!("xychart-beta\nbar [{}]", vec!["1"; 100].join(","));
    assert!(
        render_mermaid(&source, 4096)
            .unwrap_err()
            .contains("E_LIMIT")
    );
}

#[test]
fn flat_series_escaped_labels_and_multiple_bars_remain_finite() {
    for body in [
        "bar [0,0]",
        "line [3,3]",
        "x-axis [\"A & B\",\"<C>\"]\nbar [1,2]\nbar [2,1]",
    ] {
        let output = render_mermaid(&format!("xychart-beta\n{body}"), 65536).unwrap();
        assert!(!output.svg.contains("NaN") && !output.svg.contains("inf"));
        if body.contains("A & B") {
            assert!(output.svg.contains("A &amp; B"));
            assert!(output.svg.contains("&lt;C&gt;"));
        }
    }
}
