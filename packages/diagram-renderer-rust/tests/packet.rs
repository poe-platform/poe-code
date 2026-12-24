use diagram_renderer_rust::render_mermaid;
use document_ast_rust::vector::{Node, NodeKind};
use mcp_protocol_rust::json::{self, Value};

fn text(nodes: &[Node], out: &mut Vec<String>) {
    for node in nodes {
        match &node.kind {
            NodeKind::Group(children) => text(children, out),
            NodeKind::Text(run) => out.push(run.text.clone()),
            NodeKind::Raster(_) => panic!("packet diagrams must remain vectors"),
            NodeKind::Path { .. } => {}
        }
    }
}

#[test]
fn recorded_mermaid_13_packet_acceptance_and_visible_fields() {
    let reference = json::parse(
        include_bytes!("../../safe-bash-command-mmdc/testdata/packet-mermaid-13.json"),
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
        let source = String::from_utf16_lossy(source);
        let output = render_mermaid(&source, 1_000_000);
        if case.get("accepted") == Some(&Value::Bool(false)) {
            assert!(output.unwrap_err().contains("E_SYNTAX"), "{source}");
            continue;
        }
        let output = output.unwrap_or_else(|error| panic!("{source}: {error}"));
        let mut actual = Vec::new();
        text(&output.scene.nodes, &mut actual);
        let Value::Array(expected) = case.get("text").unwrap() else {
            panic!("text")
        };
        for expected in expected {
            let Value::String(expected) = expected else {
                panic!("text")
            };
            let expected = String::from_utf16_lossy(expected);
            assert!(
                actual.contains(&expected),
                "{source}: missing {expected} in {actual:?}"
            );
        }
        assert!(output.svg.contains("<path") && output.svg.contains("<text"));
    }
}

#[test]
fn packet_expansion_is_bounded_and_labels_are_safe() {
    assert!(
        render_mermaid("packet\n+1000000000: \"Huge\"", 65536)
            .unwrap_err()
            .contains("E_LIMIT")
    );
    assert!(
        render_mermaid("packet\n+9007199254740992: \"Huge\"", 65536)
            .unwrap_err()
            .contains("E_SYNTAX")
    );
    assert!(
        render_mermaid("packet\n0: \"<script>bad</script>\"", 65536)
            .unwrap_err()
            .contains("E_UNSUPPORTED")
    );
}

#[test]
fn packet_rows_and_native_cancellation_are_retained() {
    use diagram_renderer_rust::{mermaid, theme};
    let source = "packet\n0-7: \"Header\"\n+64: \"Data\"";
    let mut metadata = mermaid::source::Metadata::frontmatter(&mut source.to_owned()).unwrap();
    let statements = mermaid::scanner::scan(source, &mut metadata, 65536).unwrap();
    let mut title = None;
    let mut description = None;
    assert!(
        mermaid::packet::Packet::parse(
            &statements,
            &mut title,
            &mut description,
            65536,
            &mut || Err("cancelled".into())
        )
        .is_err()
    );
    let packet = mermaid::packet::Packet::parse(
        &statements,
        &mut title,
        &mut description,
        65536,
        &mut || Ok(()),
    )
    .unwrap();
    let config = theme::Config::default();
    let theme = theme::theme_tokens(&config, &config, "light").unwrap();
    let mut pieces = 0;
    let error = packet
        .layout(&theme, 32., None, 65536, &mut || {
            pieces += 1;
            if pieces == 3 {
                Err("cancelled during row expansion".into())
            } else {
                Ok(())
            }
        })
        .err()
        .unwrap();
    assert_eq!(error, "cancelled during row expansion");
    let scene = packet
        .layout(&theme, 32., None, 65536, &mut || Ok(()))
        .unwrap();
    assert_eq!(scene.elements.len(), 4);
    for (element, (x, y, width)) in scene.elements.iter().zip([
        (32, 52, 256),
        (288, 52, 768),
        (32, 124, 1024),
        (32, 196, 256),
    ]) {
        assert!(
            element.contains(&format!("<rect x=\"{x}\" y=\"{y}\" width=\"{width}\"")),
            "{element}"
        );
    }
}
