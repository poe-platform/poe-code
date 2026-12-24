use diagram_renderer_rust::render_mermaid;
use document_ast_rust::vector::{Node, NodeKind};
use mcp_protocol_rust::json::{self, Value};

fn string(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("string")
    };
    String::from_utf16(value).unwrap()
}
fn texts(nodes: &[Node], output: &mut String) {
    for node in nodes {
        match &node.kind {
            NodeKind::Group(children) => texts(children, output),
            NodeKind::Text(run) => output.push_str(&run.text),
            _ => {}
        }
    }
}
fn compact(text: &str) -> String {
    text.chars().filter(|c| !c.is_whitespace()).collect()
}

#[test]
fn c4_visible_content_matches_recorded_mermaid_13() {
    let fixtures = json::parse(
        include_bytes!("fixtures/c4-mermaid-13.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(cases) = fixtures.get("cases").unwrap() else {
        panic!("cases")
    };
    for case in cases {
        let name = string(case.get("name").unwrap());
        assert_eq!(case.get("accepted"), Some(&Value::Bool(true)));
        let rendered = render_mermaid(&string(case.get("source").unwrap()), 1_000_000)
            .unwrap_or_else(|e| panic!("{name}: {e}"));
        let mut content = String::new();
        texts(&rendered.scene.nodes, &mut content);
        let Value::Array(expected) = case.get("text").unwrap() else {
            panic!("text")
        };
        for label in expected {
            let label = string(label);
            assert!(
                compact(&content).contains(&compact(&label)),
                "{name}: missing {label:?} in {content:?}"
            );
        }
        assert!(rendered.svg.contains("<path") && rendered.svg.contains("<text"));
        assert!(rendered.scene.width > 0. && rendered.scene.height > 0.);
    }
}

#[test]
fn c4_rejects_bad_calls_references_and_unclosed_boundaries() {
    for source in [
        "C4Context\nPerson(a)",
        "C4Context\nPerson(a, \"A\") garbage",
        "C4Context\nPerson(a, \"A\")\nRel(a, missing, \"Uses\")",
        "C4Context\nPerson(a, \"A\")\nPerson(a, \"Duplicate\")",
        "C4Context\nSystem_Boundary(b, \"Boundary\") {\nPerson(a, \"A\")",
        "C4Context\n}",
        "C4Context\nPerson(a, \"<script>bad</script>\")",
        "C4Context\nPerson(a, \"A\", $unknown=\"value\")",
    ] {
        let error = render_mermaid(source, 65536).unwrap_err();
        assert!(
            error.contains("E_SYNTAX") || error.contains("E_UNSUPPORTED"),
            "{source}: {error}"
        );
    }
}

#[test]
fn c4_node_edge_and_text_work_is_bounded() {
    for source in [
        format!(
            "C4Context\n{}",
            (0..100)
                .map(|i| format!("Person(p{i}, \"User\")\n"))
                .collect::<String>()
        ),
        format!(
            "C4Context\nPerson(a, \"A\")\nPerson(b, \"B\")\n{}",
            "Rel(a, b, \"Uses\")\n".repeat(100)
        ),
        format!("C4Context\nPerson(a, \"{}\")", "A<br>".repeat(100)),
    ] {
        assert!(source.len() < 8000);
        let error = render_mermaid(&source, 8000).unwrap_err();
        assert!(error.contains("E_LIMIT"), "{error}");
    }
}
