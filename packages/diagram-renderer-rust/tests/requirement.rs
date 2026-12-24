use diagram_renderer_rust::{mermaid, render_mermaid, theme};
use document_ast_rust::vector::{Node, NodeKind};
use mcp_protocol_rust::json::{self, Value};

fn string(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("expected string")
    };
    String::from_utf16_lossy(value)
}
fn array(value: &Value) -> &[Value] {
    let Value::Array(value) = value else {
        panic!("expected array")
    };
    value
}
fn text(nodes: &[Node], out: &mut Vec<String>) {
    for node in nodes {
        match &node.kind {
            NodeKind::Group(children) => text(children, out),
            NodeKind::Text(run) => out.push(run.text.clone()),
            NodeKind::Raster(_) => panic!("requirement diagrams must remain vectors"),
            NodeKind::Path { .. } => {}
        }
    }
}

#[test]
fn recorded_mermaid_13_requirement_acceptance_and_visible_content() {
    let reference = json::parse(
        include_bytes!("fixtures/requirement-mermaid-13.json"),
        Default::default(),
    )
    .unwrap();
    for case in array(reference.get("cases").unwrap()) {
        let source = string(case.get("source").unwrap());
        let name = string(case.get("name").unwrap());
        let output = render_mermaid(&source, 1_000_000);
        if case.get("accepted") == Some(&Value::Bool(false)) {
            assert!(output.unwrap_err().contains("E_SYNTAX"), "{name}");
            continue;
        }
        let output = output.unwrap_or_else(|error| panic!("{name}: {error}"));
        let mut actual = Vec::new();
        text(&output.scene.nodes, &mut actual);
        for expected in array(case.get("text").unwrap()) {
            let expected = string(expected);
            assert!(
                actual.join(" ").contains(&expected),
                "{name}: missing {expected} in {actual:?}"
            );
        }
        assert!(output.svg.contains("<path") && output.svg.contains("<text"));
        // Exercise the native command's shared graph path and its edge styles too.
        let mut metadata = mermaid::source::Metadata::frontmatter(&mut source.clone()).unwrap();
        let scanned = mermaid::scanner::scan(&source, &mut metadata, 1_000_000).unwrap();
        let graph = mermaid::parse(&scanned, &mut None, &mut None, 200., 13., 1_000_000).unwrap();
        let config = theme::Config::default();
        let tokens = theme::theme_tokens(&config, &config, "light").unwrap();
        let scene = mermaid::layout(graph, &tokens, "", None, (56., 32.), 32., 1_000_000).unwrap();
        let edges: Vec<_> = scene
            .elements
            .iter()
            .filter(|s| s.contains("class=\"mmdc-edge\""))
            .collect();
        let expected = array(case.get("relations").unwrap());
        assert_eq!(edges.len(), expected.len(), "{name}");
        for (edge, expected) in edges.iter().zip(expected) {
            assert_eq!(
                edge.contains("stroke-dasharray"),
                expected.get("dashed") == Some(&Value::Bool(true)),
                "{name}"
            );
        }
    }
}

#[test]
fn requirement_limits_and_invalid_input_are_explicit() {
    for source in [
        "requirementDiagram\nrequirement a {\nverifymethod: guess\n}",
        "requirementDiagram\nrequirement a {\ntype: wrong\n}",
        "requirementDiagram\nrequirement a {\ntext: ok\n}\na - satisfies -> missing",
        "requirementDiagram\n}",
        "requirementDiagram\nrequirement a {\ntext: <script>bad</script>\n}",
    ] {
        assert!(render_mermaid(source, 65536).is_err(), "{source}");
    }
    let many = format!(
        "requirementDiagram\n{}",
        (0..20)
            .map(|i| format!("requirement r{i} {{\n}}\n"))
            .collect::<String>()
    );
    assert!(render_mermaid(&many, 2048).unwrap_err().contains("E_LIMIT"));
    let repeated_edges = format!(
        "requirementDiagram\nrequirement a {{\n}}\n{}",
        "a-traces->a\n".repeat(20)
    );
    assert!(
        render_mermaid(&repeated_edges, 2048)
            .unwrap_err()
            .contains("E_LIMIT")
    );
}

#[test]
fn requirement_direction_moves_the_destination_along_the_requested_axis() {
    for direction in ["TB", "BT", "LR", "RL"] {
        let source = format!(
            "requirementDiagram\ndirection {direction}\nrequirement source {{\ntext: First\n}}\nrequirement target {{\ntext: Second\n}}\nsource - derives -> target"
        );
        let output = render_mermaid(&source, 65536).unwrap();
        let NodeKind::Group(nodes) = &output.scene.nodes[0].kind else {
            panic!("scene group")
        };
        let position = |name| {
            nodes
                .iter()
                .find_map(|node| match &node.kind {
                    NodeKind::Text(run) if run.text == name => Some(run.baseline),
                    _ => None,
                })
                .unwrap()
        };
        let axis = usize::from(matches!(direction, "TB" | "BT"));
        assert_eq!(
            position("target")[axis] > position("source")[axis],
            matches!(direction, "TB" | "LR"),
            "{direction}"
        );
    }
}
