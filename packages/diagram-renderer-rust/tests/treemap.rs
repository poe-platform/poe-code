use diagram_renderer_rust::render_mermaid;
use document_ast_rust::vector::NodeKind;

const SOURCE: &str = "treemap-beta\n \"Root\"\n  \"A\": 5\n  \"B\": 3";

#[test]
fn treemap_contains_visible_labels_and_proportional_nested_rectangles() {
    let output = render_mermaid(SOURCE, 65536).unwrap();
    for label in ["Root", "A", "B", "8", "5", "3"] {
        assert!(output.svg.contains(&format!(">{label}<")), "{}", output.svg);
    }
    let NodeKind::Group(nodes) = &output.scene.nodes[0].kind else {
        panic!("scene")
    };
    let boxes: Vec<_> = nodes
        .iter()
        .filter(|n| matches!(&n.kind, NodeKind::Path { fill: Some(_), .. }))
        .skip(1)
        .collect();
    assert_eq!(boxes.len(), 3);
    let [root, a, b] = boxes.as_slice() else {
        panic!("boxes")
    };
    assert!(a.bounds[0] >= root.bounds[0] && a.bounds[1] > root.bounds[1]);
    assert!(b.bounds[0] + b.bounds[2] <= root.bounds[0] + root.bounds[2]);
    assert!(
        ((a.bounds[2] - 1.) * (a.bounds[3] - 1.) / ((b.bounds[2] - 1.) * (b.bounds[3] - 1.))
            - 5. / 3.)
            .abs()
            < 1e-9
    );
}

#[test]
fn recorded_mermaid_13_treemaps_preserve_acceptance_and_text() {
    use mcp_protocol_rust::json::{self, Value};
    let reference = json::parse(
        include_bytes!("../../safe-bash-command-mmdc/src/treemap-mermaid-13.json"),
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
        let source = String::from_utf16(source).unwrap();
        let result = render_mermaid(&source, 65536);
        if case.get("accepted") == Some(&Value::Bool(false)) {
            assert!(result.unwrap_err().contains("E_SYNTAX"), "{source}");
            continue;
        }
        let output = result.unwrap_or_else(|e| panic!("{source}: {e}"));
        let NodeKind::Group(nodes) = &output.scene.nodes[0].kind else {
            panic!("scene")
        };
        let Value::Array(texts) = case.get("texts").unwrap() else {
            panic!("texts")
        };
        for text in texts {
            let Value::String(text) = text else {
                panic!("text")
            };
            let text = String::from_utf16(text).unwrap();
            assert!(
                nodes
                    .iter()
                    .any(|n| matches!(&n.kind, NodeKind::Text(t) if t.text == text)),
                "{source}: {text}"
            );
        }
    }
}

#[test]
fn treemap_rejects_excessive_depth_nodes_and_output() {
    let deep = format!(
        "treemap\n{}",
        (0..70)
            .map(|i| format!("{}\"Node\"\n", " ".repeat(i)))
            .collect::<String>()
    );
    let wide = format!("treemap\n{}", "\"Leaf\": 1\n".repeat(5000));
    for source in [deep, wide] {
        assert!(
            render_mermaid(&source, 1_000_000)
                .unwrap_err()
                .contains("E_LIMIT")
        );
    }
    assert!(render_mermaid(SOURCE, 200).is_err());
    assert!(
        render_mermaid("treemap\n\"<script>\": 1", 65536)
            .unwrap_err()
            .contains("E_UNSUPPORTED")
    );
}

#[test]
fn treemap_checks_cancellation_inside_parse_and_layout() {
    use diagram_renderer_rust::{
        mermaid::{scanner, source::Metadata, treemap::Treemap},
        theme,
    };
    let mut source = SOURCE.to_owned();
    let mut metadata = Metadata::frontmatter(&mut source).unwrap();
    let statements = scanner::scan(&source, &mut metadata, 65536).unwrap();
    let chart = Treemap::parse(&statements, 65536, &mut || Ok(())).unwrap();
    let config = theme::Config::default();
    let theme = theme::theme_tokens(&config, &config, "light").unwrap();
    for parse in [true, false] {
        let mut calls = 0;
        let mut check = || {
            calls += 1;
            if calls == 3 {
                Err("cancel treemap".into())
            } else {
                Ok(())
            }
        };
        let error = if parse {
            Treemap::parse(&statements, 65536, &mut check)
                .err()
                .unwrap()
        } else {
            chart.layout(&theme, 32., 65536, &mut check).err().unwrap()
        };
        assert_eq!(error, "cancel treemap");
        assert_eq!(calls, 3);
    }
}
