use diagram_renderer_rust::render_mermaid;
use document_ast_rust::vector::{Node, NodeKind};
use mcp_protocol_rust::json::{self, Value};

fn text(nodes: &[Node], out: &mut Vec<String>) {
    for node in nodes {
        match &node.kind {
            NodeKind::Group(children) => text(children, out),
            NodeKind::Text(run) => out.push(run.text.clone()),
            NodeKind::Raster(_) => panic!("info diagrams must remain vectors"),
            NodeKind::Path { .. } => {}
        }
    }
}

#[test]
fn recorded_mermaid_13_info_acceptance_and_visible_fields() {
    let reference = json::parse(
        include_bytes!("../../safe-bash-command-mmdc/testdata/info-mermaid-13.json"),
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
        assert!(output.svg.contains(">v13.0.0</text>"));
        assert_eq!(output.scene.width, 300.);
        assert_eq!(output.scene.height, 75.);
    }
}

#[test]
fn info_limits_and_cancellation() {
    use diagram_renderer_rust::{mermaid, theme};
    let source = "info\naccTitle: Version\naccDescr {\nInstalled version\n}";
    let mut metadata = mermaid::source::Metadata::frontmatter(&mut source.to_owned()).unwrap();
    let statements = mermaid::scanner::scan(source, &mut metadata, 65536).unwrap();
    let (mut title, mut description) = (None, None);
    assert_eq!(
        mermaid::info::parse(
            &statements,
            &mut title,
            &mut description,
            65536,
            &mut || Err("cancelled".into())
        )
        .unwrap_err(),
        "cancelled"
    );
    assert!(
        mermaid::info::parse(&statements, &mut title, &mut description, 1, &mut || Ok(()))
            .unwrap_err()
            .contains("E_LIMIT")
    );
    mermaid::info::parse(
        &statements,
        &mut title,
        &mut description,
        65536,
        &mut || Ok(()),
    )
    .unwrap();
    assert_eq!(title.as_deref(), Some("Version"));
    assert_eq!(description.as_deref(), Some("Installed version"));
    let config = theme::Config::default();
    let theme = theme::theme_tokens(&config, &config, "light").unwrap();
    assert_eq!(
        mermaid::info::layout(&theme, 65536, &mut || Err("cancelled".into()))
            .err()
            .unwrap(),
        "cancelled"
    );
    assert!(
        mermaid::info::layout(&theme, 100, &mut || Ok(()))
            .err()
            .unwrap()
            .contains("E_LIMIT")
    );
    assert!(
        render_mermaid("info\naccTitle: <script>bad</script>", 65536)
            .unwrap_err()
            .contains("E_UNSUPPORTED")
    );
}
