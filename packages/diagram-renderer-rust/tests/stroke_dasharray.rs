use diagram_renderer_rust::{render_mermaid, mermaid, theme};
use document_ast_rust::vector::{Node, NodeKind};
use mcp_protocol_rust::json::{self, Value};

fn string(value: &Value) -> String {
    let Value::String(value) = value else { panic!("expected string") };
    String::from_utf16_lossy(value)
}

fn dashes(nodes: &[Node]) -> Vec<Vec<f64>> {
    nodes.iter().flat_map(|node| match &node.kind {
        NodeKind::Group(children) => dashes(children),
        NodeKind::Path { stroke: Some(stroke), .. } if !stroke.dash.is_empty() => vec![stroke.dash.clone()],
        _ => vec![],
    }).collect()
}

#[test]
fn recorded_mermaid_12_authored_dash_styles() {
    let reference = json::parse(include_bytes!("../../safe-bash-command-mmdc/testdata/stroke-dasharray-mermaid-12.json"), Default::default()).unwrap();
    let Value::Array(cases) = reference.get("cases").unwrap() else { panic!() };
    for case in cases {
        let source = string(case.get("source").unwrap());
        let output = render_mermaid(&source, 1_048_576).unwrap();
        let mut metadata = mermaid::source::Metadata::frontmatter(&mut source.clone()).unwrap();
        let statements = mermaid::scanner::scan(&source, &mut metadata, 1_048_576).unwrap();
        let graph = mermaid::parse(&statements, &mut None, &mut None, 200., 13., 1_048_576).unwrap();
        let config = theme::Config::default();
        let tokens = theme::theme_tokens(&config, &config, "light").unwrap();
        let scene = mermaid::layout(graph, &tokens, "", None, (56., 32.), 32., 1_048_576).unwrap();
        let target = format!("class=\"mmdc-{}\"", string(case.get("target").unwrap()));
        let element = scene.elements.iter().find(|el| el.contains(&target)).unwrap();
        let Value::Array(expected) = case.get("dash").unwrap() else { panic!() };
        let expected: Vec<_> = expected.iter().map(|v| { let Value::Number(v) = v else { panic!() }; *v }).collect();
        if expected.is_empty() {
            assert!(dashes(&output.scene.nodes).is_empty());
            assert!(!element.contains("stroke-dasharray"));
            assert!(output.svg.contains("stroke=\"#ff0000\""));
            assert!(output.svg.contains("stroke-width=\"3\""));
        } else {
            assert_eq!(dashes(&output.scene.nodes), vec![expected], "{source}");
            assert!(element.contains("stroke-dasharray=\"8 4\""));
            assert!(output.svg.contains("stroke-dasharray=\"8 4\""), "{}", output.svg);
        }
    }
}

#[test]
fn class_and_link_dash_precedence() {
    let output = render_mermaid("flowchart LR\nA:::dashed -.-> B\nclassDef dashed stroke-dasharray:8 4\nstyle A stroke:#ff0000\nlinkStyle default stroke-dasharray:3 2\nlinkStyle 0 stroke-dasharray:none", 1_048_576).unwrap();
    assert_eq!(dashes(&output.scene.nodes), vec![vec![8., 4.]]);
}

#[test]
fn invalid_dash_values_and_output_limits_are_rejected() {
    for value in ["-1 4", "Infinity", "NaN", "8\" onload=\"alert(1)", "8px 4evil"] {
        assert!(render_mermaid(&format!("flowchart LR\nA\nstyle A stroke-dasharray:{value}"), 1_048_576).is_err(), "{value}");
    }
    assert!(render_mermaid("flowchart LR\nA\nstyle A stroke-dasharray:8 4", 100).is_err());
}

#[test]
fn numeric_dash_lengths_and_solid_patterns() {
    for (value, expected) in [("2px 3px 4px", vec![2., 3., 4.]), (".5 1e1", vec![0.5, 10.]), ("0 0", vec![]), ("none", vec![])] {
        let output = render_mermaid(&format!("flowchart LR\nA\nstyle A stroke-dasharray:{value}"), 1_048_576).unwrap();
        assert_eq!(dashes(&output.scene.nodes), if expected.is_empty() { vec![] } else { vec![expected] });
    }
    let pattern = "1 ".repeat(10001);
    assert!(render_mermaid(&format!("flowchart LR\nA\nstyle A stroke-dasharray:{pattern}"), 1_048_576).is_err());
}
