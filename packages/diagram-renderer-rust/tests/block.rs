use diagram_renderer_rust::{mermaid, render_mermaid, theme};

#[test]
fn block_grid_renders_visible_nodes_and_relations() {
    for source in [
        "block-beta\n columns 2\n a b",
        "block\ncolumns 3\na[\"Start\"] b(\"Middle\") c{\"End\"}\na --> b\nb --> c",
        "block-beta\ncolumns 4\na:2 space b\nc d e f\na --> c",
        "block-beta\ncolumns 2\nblock:group\ncolumns 2\na b\nend\nc\na --> c",
    ] {
        let output = render_mermaid(source, 1_000_000).unwrap();
        assert!(output.svg.contains("<text") && output.svg.contains("<path"));
        let mut metadata = mermaid::source::Metadata::frontmatter(&mut source.to_owned()).unwrap();
        let statements = mermaid::scanner::scan(source, &mut metadata, 1_000_000).unwrap();
        let graph =
            mermaid::parse(&statements, &mut None, &mut None, 200., 13., 1_000_000).unwrap();
        let config = theme::Config::default();
        let tokens = theme::theme_tokens(&config, &config, "light").unwrap();
        let scene = mermaid::layout(graph, &tokens, "", None, (56., 32.), 32., 1_000_000).unwrap();
        assert!(scene.elements.iter().any(|s| s.contains("data-id=\"a\"")));
        assert_eq!(
            scene
                .elements
                .iter()
                .filter(|s| s.contains("class=\"mmdc-edge\""))
                .count(),
            source.matches("-->").count()
        );
    }
}

fn text(nodes: &[document_ast_rust::vector::Node], out: &mut Vec<(String, [f64; 4])>) {
    use document_ast_rust::vector::NodeKind;
    for node in nodes {
        match &node.kind {
            NodeKind::Group(children) => text(children, out),
            NodeKind::Text(run) => out.push((run.text.clone(), node.bounds)),
            NodeKind::Raster(_) => panic!("Block diagrams must remain editable vectors"),
            _ => {}
        }
    }
}

#[test]
fn recorded_mermaid_13_block_content() {
    use mcp_protocol_rust::json::{self, Value};
    fn string(value: &Value) -> String {
        let Value::String(value) = value else {
            panic!("string")
        };
        String::from_utf16_lossy(value)
    }
    fn array(value: &Value) -> &[Value] {
        let Value::Array(value) = value else {
            panic!("array")
        };
        value
    }
    let recorded = json::parse(
        include_bytes!("fixtures/block-mermaid-13.json"),
        Default::default(),
    )
    .unwrap();
    for case in array(recorded.get("cases").unwrap()) {
        let source = string(case.get("source").unwrap());
        let output = render_mermaid(&source, 1_000_000);
        if case.get("accepted") == Some(&Value::Bool(false)) {
            assert!(output.unwrap_err().contains("E_SYNTAX"));
            continue;
        }
        let output = output.unwrap_or_else(|e| panic!("{source}: {e}"));
        let mut actual = Vec::new();
        text(&output.scene.nodes, &mut actual);
        for expected in array(case.get("text").unwrap()) {
            let expected = string(expected);
            assert!(
                actual.iter().any(|(label, _)| label == &expected),
                "missing {expected} in {actual:?}"
            );
        }
        let mut metadata = mermaid::source::Metadata::frontmatter(&mut source.clone()).unwrap();
        let statements = mermaid::scanner::scan(&source, &mut metadata, 1_000_000).unwrap();
        let graph =
            mermaid::parse(&statements, &mut None, &mut None, 200., 13., 1_000_000).unwrap();
        let config = theme::Config::default();
        let tokens = theme::theme_tokens(&config, &config, "light").unwrap();
        let scene = mermaid::layout(graph, &tokens, "", None, (56., 32.), 32., 1_000_000).unwrap();
        for node in array(case.get("nodes").unwrap()) {
            let id = string(node.get("id").unwrap());
            assert!(
                scene
                    .elements
                    .iter()
                    .any(|el| el.contains(&format!("data-id=\"{id}\""))),
                "missing {id}"
            );
        }
        assert_eq!(
            scene
                .elements
                .iter()
                .filter(|el| el.contains("class=\"mmdc-edge\""))
                .count(),
            array(case.get("relations").unwrap()).len()
        );
        if source.contains("style a") {
            assert!(output.svg.contains("#ff0000"));
        }
    }
}

#[test]
fn columns_spans_spaces_and_rows_control_geometry() {
    let mut labels = Vec::new();
    let output = render_mermaid("block-beta\ncolumns 4\na:2 space b\nc d e f", 1_000_000).unwrap();
    text(&output.scene.nodes, &mut labels);
    let at = |id| labels.iter().find(|(label, _)| label == id).unwrap().1;
    assert_eq!(at("a")[1], at("b")[1]);
    assert!(at("c")[1] > at("a")[1]);
    assert!(at("a")[0] > at("c")[0] && at("a")[0] < at("d")[0]);
    assert!((at("b")[0] + at("b")[2] / 2. - at("f")[0] - at("f")[2] / 2.).abs() < 0.01);
    assert!(at("b")[0] > at("e")[0]);
    assert!(labels.iter().all(|(label, _)| label != "space"));
    for source in [
        "block-beta\ncolumns 1\nblock:g\ncolumns 2\nblock:h\na b\nend\nc\nend\nd",
        "block-beta\ncolumns 2\na b c d\na --> d\nb --> c",
    ] {
        render_mermaid(source, 1_000_000).unwrap();
    }
}

#[test]
fn block_limits_and_malformed_input_fail_explicitly() {
    for source in [
        "block-beta\ncolumns 0\na",
        "block-beta\ncolumns -1\na",
        "block-beta\na:0",
        "block-beta\nend",
        "block-beta\nblock:g\na",
        "block-beta\na[\"<script>bad</script>\"]",
        "block-beta\na -->",
    ] {
        assert!(render_mermaid(source, 65536).is_err(), "{source}");
    }
    for source in [
        "block-beta\ncolumns 999999999999999999\na".to_owned(),
        "block-beta\na:999999999999999999".to_owned(),
        format!("block-beta\n{}", "space ".repeat(20)),
        format!(
            "block-beta\n{}",
            (0..20).map(|i| format!("n{i} ")).collect::<String>()
        ),
        format!("block-beta\na b\n{}", "a --> b\n".repeat(20)),
    ] {
        assert!(
            render_mermaid(&source, 2048)
                .unwrap_err()
                .contains("E_LIMIT")
        );
    }
}

#[test]
fn adjacent_block_connections_attach_on_facing_sides() {
    for (declarations, horizontal) in [("columns 2\na b", true), ("columns 1\na b", false)] {
        let source = format!("block-beta\n{declarations}\na --> b");
        let mut metadata = mermaid::source::Metadata::frontmatter(&mut source.clone()).unwrap();
        let stmts = mermaid::scanner::scan(&source, &mut metadata, 1_000_000).unwrap();
        let graph = mermaid::parse(&stmts, &mut None, &mut None, 200., 13., 1_000_000).unwrap();
        let config = theme::Config::default();
        let theme = theme::theme_tokens(&config, &config, "light").unwrap();
        let scene = mermaid::layout(graph, &theme, "", None, (56., 32.), 32., 1_000_000).unwrap();
        let edge = scene
            .elements
            .iter()
            .find(|el| el.contains("class=\"mmdc-edge\""))
            .unwrap();
        let path = edge
            .split_once("<path d=\"")
            .unwrap()
            .1
            .split('"')
            .next()
            .unwrap();
        let coords: Vec<f64> = path
            .split_ascii_whitespace()
            .filter_map(|v| v.parse().ok())
            .collect();
        assert!(coords.len() >= 4);
        let (a, b) = (&coords[..2], &coords[coords.len() - 2..]);
        if horizontal {
            assert_eq!(a[1], b[1]);
            assert!(a[0] < b[0]);
        } else {
            assert_eq!(a[0], b[0]);
            assert!(a[1] < b[1]);
        }
    }
}
