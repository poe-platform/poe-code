use diagram_renderer_rust::render_mermaid;
use document_ast_rust::vector::{Node, NodeKind};
use mcp_protocol_rust::json::{self, Value};

fn string(value: &Value) -> String {
    let Value::String(value) = value else { panic!("expected string") };
    String::from_utf16_lossy(value)
}

fn shapes(nodes: &[Node]) -> Vec<(&Option<[u8; 4]>, &document_ast_rust::vector::Stroke)> {
    nodes.iter().flat_map(|node| match &node.kind {
        NodeKind::Group(children) => shapes(children),
        NodeKind::Path { fill, stroke: Some(stroke), .. } => vec![(fill, stroke)],
        _ => vec![],
    }).collect()
}

#[test]
fn recorded_mermaid_12_fill_opacity() {
    let reference = json::parse(include_bytes!("../../safe-bash-command-mmdc/testdata/fill-opacity-mermaid-12.json"), Default::default()).unwrap();
    let Value::Array(cases) = reference.get("cases").unwrap() else { panic!() };
    for case in cases {
        let source = string(case.get("source").unwrap());
        let output = render_mermaid(&source, 1_048_576).unwrap();
        let Value::Number(expected) = case.get("opacity").unwrap() else { panic!() };
        let shapes = shapes(&output.scene.nodes);
        if string(case.get("target").unwrap()) == "node" {
            let fill = shapes[0].0.unwrap();
            assert!((f64::from(fill[3]) / 255. - expected).abs() <= 0.5 / 255., "{source}: {fill:?}");
            if *expected != 1. { assert!(output.svg.contains("fill-opacity="), "{}", output.svg); }
        } else {
            // Mermaid's link path has fill:none: fill opacity must not fade its stroke.
            assert!(shapes.iter().any(|(fill, stroke)| fill.is_none() && stroke.color[3] == 255));
        }
        assert!(shapes.iter().all(|(_, stroke)| stroke.color[3] == 255));
        if string(case.get("name").unwrap()) == "stroke control" {
            assert_eq!(shapes[0].1.color, [255, 0, 0, 255]);
            assert_eq!(shapes[0].1.width, 3.);
        }
    }
}

#[test]
fn opacity_precedence_percentages_and_bounds() {
    for (value, alpha) in [("0", 0), ("25%", 64), ("-1", 0), ("2", 255)] {
        let output = render_mermaid(&format!("flowchart LR\nA:::faded\nclassDef faded fill-opacity:0.75\nstyle A fill-opacity:{value},stroke:#ff0000"), 1_048_576).unwrap();
        let shapes = shapes(&output.scene.nodes);
        assert_eq!(shapes[0].0.map_or(0, |fill| fill[3]), alpha);
        assert_eq!(shapes[0].1.color, [255, 0, 0, 255]);
    }
    for value in ["", "NaN", "Infinity", "0.5px", "0.5\" onload=\"alert(1)", "0x1"] {
        assert!(render_mermaid(&format!("flowchart LR\nA\nstyle A fill-opacity:{value}"), 1_048_576).is_err(), "{value}");
    }
    assert!(render_mermaid("flowchart LR\nA\nstyle A fill-opacity:0.25", 100).is_err());
}

#[test]
fn fill_opacity_multiplies_color_alpha_without_fading_text_or_strokes() {
    let output = render_mermaid("flowchart LR\nA[Alpha]\nstyle A fill:rgba(255,0,0,0.5),fill-opacity:0.5", 1_048_576).unwrap();
    let shapes = shapes(&output.scene.nodes);
    assert_eq!(shapes[0].0.unwrap(), [255, 0, 0, 64]);
    assert_eq!(shapes[0].1.color[3], 255);
    fn check_text(nodes: &[Node]) {
        for node in nodes {
            match &node.kind {
                NodeKind::Group(children) => check_text(children),
                NodeKind::Text(text) => assert_eq!(text.color[3], 255),
                _ => {}
            }
        }
    }
    check_text(&output.scene.nodes);
}
