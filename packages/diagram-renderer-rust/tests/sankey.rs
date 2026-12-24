use diagram_renderer_rust::render_mermaid;
use document_ast_rust::vector::NodeKind;

#[test]
fn sankey_renders_reported_nodes_values_and_weighted_flows() {
    let output = render_mermaid("sankey-beta\n A,B,5\n B,C,3", 1_000_000).unwrap();
    let NodeKind::Group(nodes) = &output.scene.nodes[0].kind else {
        panic!("vector group")
    };
    let text: Vec<_> = nodes
        .iter()
        .filter_map(|n| match &n.kind {
            NodeKind::Text(t) => Some(t.text.as_str()),
            _ => None,
        })
        .collect();
    for label in ["A 5", "B 5", "C 3"] {
        assert!(text.contains(&label), "{text:?}");
    }
    assert!(output.svg.contains("<path"));
}

#[test]
fn sankey_matches_recorded_mermaid_13_acceptance_and_labels() {
    use mcp_protocol_rust::json::{self, Value};
    let reference = json::parse(
        include_bytes!("fixtures/sankey-mermaid-13.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(cases) = reference.get("cases").unwrap() else {
        panic!()
    };
    for case in cases {
        let Value::String(source) = case.get("source").unwrap() else {
            panic!()
        };
        let source = String::from_utf16_lossy(source);
        let result = render_mermaid(&source, 1_000_000);
        if case.get("accepted") == Some(&Value::Bool(false)) {
            assert!(result.unwrap_err().contains("E_SYNTAX"), "{source}");
        } else {
            let result = result.unwrap_or_else(|e| panic!("{source}: {e}"));
            let NodeKind::Group(nodes) = &result.scene.nodes[0].kind else {
                panic!()
            };
            let labels: Vec<_> = nodes
                .iter()
                .filter_map(|n| match &n.kind {
                    NodeKind::Text(t) => Some(t.text.clone()),
                    _ => None,
                })
                .collect();
            let heights: Vec<_> = nodes
                .iter()
                .filter_map(|node| match &node.kind {
                    NodeKind::Path {
                        fill: Some([_, _, _, 255]),
                        ..
                    } if node.bounds[2] == 16. => Some(node.bounds[3]),
                    NodeKind::Raster(_) => panic!("Sankey must remain editable vectors"),
                    _ => None,
                })
                .collect();
            let widths: Vec<_> = nodes
                .iter()
                .filter_map(|node| match &node.kind {
                    NodeKind::Path {
                        path,
                        fill: Some([_, _, _, 102]),
                        ..
                    } => {
                        use document_ast_rust::vector::PathSegment;
                        let PathSegment::MoveTo([_, top]) = path.segments[0] else {
                            panic!()
                        };
                        let PathSegment::LineTo([_, bottom]) =
                            path.segments[path.segments.len() - 2]
                        else {
                            panic!()
                        };
                        Some(bottom - top)
                    }
                    _ => None,
                })
                .collect();
            for (actual, key, field) in [(&heights, "nodes", "height"), (&widths, "links", "width")]
            {
                let Value::Array(recorded) = case.get(key).unwrap() else {
                    panic!()
                };
                assert_eq!(actual.len(), recorded.len(), "{source}: {key}");
                let expected: Vec<_> = recorded
                    .iter()
                    .map(|r| {
                        let Value::Number(n) = r.get(field).unwrap() else {
                            panic!()
                        };
                        *n
                    })
                    .collect();
                let max_actual = actual.iter().copied().fold(0_f64, f64::max);
                let max_expected = expected.iter().copied().fold(0_f64, f64::max);
                for (actual, expected) in actual.iter().zip(expected) {
                    // Upstream gives a zero-valued link a one-pixel hairline.
                    if key == "links" && expected == 1. {
                        assert_eq!(*actual, 1.);
                    } else {
                        assert!(
                            (actual / max_actual - expected / max_expected).abs() < 1e-9,
                            "{source}: {key}"
                        );
                    }
                }
            }
            let Value::Array(expected) = case.get("text").unwrap() else {
                panic!()
            };
            for label in expected {
                let Value::String(label) = label else {
                    panic!()
                };
                assert!(
                    labels.contains(&String::from_utf16_lossy(label)),
                    "{source}: {labels:?}"
                );
            }
        }
    }
}

#[test]
fn sankey_rejects_unbounded_or_invalid_data() {
    for source in [
        "sankey-beta\nA,B,-1",
        "sankey-beta\nA,B,NaN",
        "sankey-beta\nA,B,1e309",
        "sankey-beta\nA,A,1",
        "sankey-beta\nA,B,1e308\nA,B,1e308",
        "sankey-beta\n\"A,B,1",
    ] {
        assert!(render_mermaid(source, 1_000_000).is_err(), "{source}");
    }
    let repeated = format!("sankey-beta\n{}", "A,B,1\n".repeat(20));
    assert!(
        render_mermaid(&repeated, 4096)
            .unwrap_err()
            .contains("E_LIMIT")
    );
}

#[test]
fn sankey_honors_cancellation_during_parse_and_layout() {
    use diagram_renderer_rust::{mermaid, theme};
    let mut source = "sankey-beta\nA,B,5\nB,C,3".to_owned();
    let mut metadata = mermaid::source::Metadata::frontmatter(&mut source).unwrap();
    let statements = mermaid::scanner::scan(&source, &mut metadata, 1_000_000).unwrap();
    let mut calls = 0;
    let result = mermaid::sankey::Sankey::parse(&statements, 1_000_000, &mut || {
        calls += 1;
        if calls == 3 {
            Err("cancelled".into())
        } else {
            Ok(())
        }
    });
    assert!(matches!(result, Err(error) if error == "cancelled"));
    let chart = mermaid::sankey::Sankey::parse(&statements, 1_000_000, &mut || Ok(())).unwrap();
    let config = theme::Config::default();
    let tokens = theme::theme_tokens(&config, &config, "light").unwrap();
    let mut calls = 0;
    let result = chart.layout(&tokens, 32., None, 1_000_000, &mut || {
        calls += 1;
        if calls == 9 {
            Err("cancelled".into())
        } else {
            Ok(())
        }
    });
    assert!(matches!(result, Err(error) if error == "cancelled"));
}

#[test]
fn sankey_csv_preserves_literal_punctuation_and_escapes_xml() {
    let source = [
        "sankey-beta  ",
        "",
        "   ",
        r#""A; [] | & < >","B \",2"#,
        r#""B \",'C,1"#,
    ]
    .join("\r\n");
    let output = render_mermaid(&source, 1_000_000).unwrap();
    assert!(output.svg.contains("A; [] | &amp; &lt; &gt; 2"));
    assert!(output.svg.contains("B \\ 2"));
    assert!(
        render_mermaid("sankey-beta\n\"<script>x</script>\",B,1", 1_000_000)
            .unwrap_err()
            .contains("E_UNSUPPORTED")
    );
    for value in ["0", "1e-300", "1e300"] {
        let output = render_mermaid(&format!("sankey-beta\nA,B,{value}"), 1_000_000).unwrap();
        assert!(!output.svg.contains("NaN") && !output.svg.contains("inf"));
    }
}

#[test]
fn sankey_node_id_does_not_switch_a_flowchart_to_csv() {
    let output = render_mermaid("flowchart LR\nsankey\nA-->B;B-->C", 1_000_000).unwrap();
    assert!(output.svg.contains("sankey"));
}
