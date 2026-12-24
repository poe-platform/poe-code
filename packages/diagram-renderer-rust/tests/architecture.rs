use diagram_renderer_rust::render_mermaid;
use mcp_protocol_rust::json::{self, Value};

#[test]
fn architecture_matches_recorded_mermaid_13_visible_content() {
    let reference = json::parse(
        include_bytes!("../../safe-bash-command-mmdc/testdata/architecture-mermaid-13.json"),
        Default::default(),
    )
    .unwrap();
    for fixture in array(reference.get("cases").unwrap()) {
        let source = string(fixture.get("source").unwrap());
        let result = render_mermaid(&source, 16 * 1024 * 1024);
        if fixture.get("accepted") == Some(&Value::Bool(false)) {
            assert!(result.unwrap_err().contains("E_SYNTAX"));
            continue;
        }
        let result = result.unwrap_or_else(|e| panic!("{source}\n{e}"));
        for label in array(fixture.get("text").unwrap()) {
            assert!(result.svg.contains(&string(label)), "{}", result.svg);
        }
        assert!(result.scene.width > 0. && result.scene.height > 0.);
        assert!(!result.scene.nodes.is_empty());
    }
}

#[test]
fn architecture_rejects_invalid_references_and_obeys_limits() {
    for body in [
        "service a\nservice a",
        "service a in missing",
        "group a in a",
        "service a\na:R -- L:missing",
        "junction a[Label]",
    ] {
        assert!(
            render_mermaid(&format!("architecture-beta\n{body}"), 1_000_000)
                .unwrap_err()
                .contains("E_SYNTAX")
        );
    }
    let source = format!(
        "architecture-beta\n{}",
        (0..10)
            .map(|i| format!("service s{i}[Service]\n"))
            .collect::<String>()
    );
    assert!(
        render_mermaid(&source, 1024)
            .unwrap_err()
            .to_lowercase()
            .contains("limit")
    );
}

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

#[test]
fn architecture_renders_every_pair_of_named_sides() {
    let baseline = render_mermaid(
        "architecture-beta\nservice a(server)[A]\nservice b(server)[B]",
        1_000_000,
    )
    .unwrap()
    .svg
    .matches("<path")
    .count();
    for from in ['L', 'R', 'T', 'B'] {
        for to in ['L', 'R', 'T', 'B'] {
            let source = format!(
                "architecture-beta\nservice a(server)[A]\nservice b(server)[B]\na:{from} --> {to}:b"
            );
            let result =
                render_mermaid(&source, 1_000_000).unwrap_or_else(|e| panic!("{source}: {e}"));
            assert!(result.svg.matches("<path").count() > baseline);
        }
    }
}
