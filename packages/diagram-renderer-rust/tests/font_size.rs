use diagram_renderer_rust::render_mermaid;
use document_ast_rust::vector::{Node, NodeKind};
use mcp_protocol_rust::json::{self, Value};

fn string(value: &Value) -> String {
    let Value::String(value) = value else { panic!("expected string") };
    String::from_utf16_lossy(value)
}

fn text_sizes(nodes: &[Node]) -> Vec<(String, f64)> {
    nodes.iter().flat_map(|node| match &node.kind {
        NodeKind::Group(children) => text_sizes(children),
        NodeKind::Text(text) => vec![(text.text.clone(), text.font_size)],
        _ => vec![],
    }).collect()
}

#[test]
fn recorded_mermaid_12_authored_font_sizes() {
    let reference = json::parse(include_bytes!("../../safe-bash-command-mmdc/testdata/font-size-mermaid-12.json"), Default::default()).unwrap();
    let Value::Array(cases) = reference.get("cases").unwrap() else { panic!() };
    for case in cases {
        let source = string(case.get("source").unwrap());
        let output = render_mermaid(&source, 1_048_576).unwrap();
        let target = string(case.get("target").unwrap());
        let Value::Number(expected) = case.get("fontSize").unwrap() else { panic!() };
        let control = string(case.get("name").unwrap()) == "stroke control";
        let size = if control { 13. } else { *expected };
        assert!(text_sizes(&output.scene.nodes).contains(&(target, size)), "{source}");
        assert!(output.svg.contains(&format!("font-size=\"{size}\"")), "{source}");
        if control {
            assert!(output.svg.contains("stroke=\"#ff0000\""));
            assert!(output.svg.contains("stroke-width=\"3\""));
        }
    }
}

#[test]
fn font_size_precedence_and_multiline_layout() {
    let source = "flowchart TB\nA[\"Alpha<br/>Beta\"]:::large -->|Link| B\nclassDef default font-size:20px\nclassDef large font-size:30px\nstyle A font-size:40px,color:#ff0000\nlinkStyle default font-size:30px\nlinkStyle 0 font-size:24px";
    let output = render_mermaid(source, 1_048_576).unwrap();
    let texts = text_sizes(&output.scene.nodes);
    for (text, size) in [("Alpha", 40.), ("Beta", 40.), ("B", 20.), ("Link", 24.)] {
        assert!(texts.contains(&(text.into(), size)), "{texts:?}");
    }
    assert!(output.svg.contains("fill=\"#ff0000\""));
}

#[test]
fn font_size_validation_escaping_and_limits() {
    for value in ["-1px", "NaN", "Infinity", "1e300px", "", "30px\" onload=\"alert(1)", "30evil"] {
        assert!(render_mermaid(&format!("flowchart LR\nA\nstyle A font-size:{value}"), 1_048_576).is_err(), "{value}");
    }
    let output = render_mermaid("flowchart LR\nA[\"Alpha & Beta\"]\nstyle A font-size:30px", 1_048_576).unwrap();
    assert!(output.svg.contains("Alpha &amp; Beta"));
    assert!(render_mermaid("flowchart LR\nA\nstyle A font-size:30px", 100).is_err());
}
