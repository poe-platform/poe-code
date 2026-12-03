use diagram_renderer_rust::{render_mermaid_with_config, theme::Config};
use document_ast_rust::vector::NodeKind;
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
fn number(value: &Value) -> f64 {
    let Value::Number(value) = value else {
        panic!("expected number")
    };
    *value
}
#[test]
fn shared_typescript_rust_layout_contract() {
    let fixtures = json::parse(
        include_bytes!("../../safe-bash-command-mmdc/testdata/renderer-parity.json"),
        Default::default(),
    )
    .unwrap();
    for fixture in array(&fixtures) {
        let name = string(fixture.get("name").unwrap());
        let source = string(fixture.get("source").unwrap());
        for expected in array(fixture.get("scenes").unwrap()) {
            let mode = string(expected.get("theme").unwrap());
            let mut config = Config::default();
            config.theme = Some(mode.clone());
            let output = render_mermaid_with_config(&source, 16 * 1024 * 1024, &config).unwrap();
            assert_eq!(
                output.scene.width / 0.75,
                number(expected.get("width").unwrap()),
                "{name} {mode} width"
            );
            assert_eq!(
                output.scene.height / 0.75,
                number(expected.get("height").unwrap()),
                "{name} {mode} height"
            );
            let NodeKind::Group(nodes) = &output.scene.nodes[0].kind else {
                panic!()
            };
            let mut text: Vec<_> = nodes
                .iter()
                .filter_map(|n| {
                    if let NodeKind::Text(t) = &n.kind {
                        Some(t)
                    } else {
                        None
                    }
                })
                .collect();
            text.sort_by(|a, b| {
                a.text
                    .cmp(&b.text)
                    .then_with(|| a.baseline[0].total_cmp(&b.baseline[0]))
                    .then_with(|| a.baseline[1].total_cmp(&b.baseline[1]))
            });
            let rows = array(expected.get("text").unwrap());
            assert_eq!(text.len(), rows.len(), "{name} {mode} text count");
            for (actual, row) in text.into_iter().zip(rows) {
                let row = array(row);
                assert_eq!(actual.text, string(&row[0]), "{name} {mode}");
                for (i, n) in [
                    actual.baseline[0],
                    actual.baseline[1],
                    actual.width,
                    actual.font_size,
                ]
                .into_iter()
                .enumerate()
                {
                    assert_eq!(
                        (n * 100. + 0.5).floor() / 100.,
                        number(&row[i + 1]),
                        "{name} {mode}: {} metric {i}",
                        actual.text
                    );
                }
                assert_eq!(
                    Value::Bool(actual.bold),
                    row[5],
                    "{name}: {} weight",
                    actual.text
                );
                let colors: Vec<_> = array(&row[6]).iter().map(|v| number(v) as u8).collect();
                assert_eq!(
                    actual.color.as_slice(),
                    colors,
                    "{name}: {} color",
                    actual.text
                );
            }
        }
    }
}

#[test]
fn command_svg_uses_the_shared_text_metrics() {
    use diagram_renderer_rust::{mermaid as m, theme};
    let fixtures = json::parse(
        include_bytes!("../../safe-bash-command-mmdc/testdata/renderer-parity.json"),
        Default::default(),
    )
    .unwrap();
    let limit = 16 * 1024 * 1024;
    for fixture in array(&fixtures) {
        let name = string(fixture.get("name").unwrap());
        let mut source = string(fixture.get("source").unwrap());
        let mut metadata = m::source::Metadata::frontmatter(&mut source).unwrap();
        let scanned = m::scanner::scan(&source, &mut metadata, limit).unwrap();
        let (mut title, config) = metadata.finish();
        let config = config.unwrap();
        let host = Config::default();
        let theme = theme::theme_tokens(&host, &config, "light").unwrap();
        let mut description = None;
        let scene = match scanned[0].text.split_ascii_whitespace().next().unwrap() {
            "pie" => m::pie::Pie::parse(&scanned, limit)
                .unwrap()
                .layout(&theme, 32., limit),
            "gantt" => m::gantt::Gantt::parse(&scanned, &mut title, limit)
                .unwrap()
                .layout(&theme, 32., title.as_deref(), limit),
            "sequenceDiagram" => m::sequence::Sequence::parse(&scanned, limit)
                .unwrap()
                .layout(&theme, 32., "", title.as_deref(), limit),
            _ => {
                let graph =
                    m::parse(&scanned, &mut title, &mut description, 200., 13., limit).unwrap();
                m::layout(graph, &theme, "", title.as_deref(), (56., 32.), 32., limit)
            }
        }
        .unwrap();
        let svg = scene.elements.join("\n");
        let expected = &array(fixture.get("scenes").unwrap())[0];
        assert_eq!(
            svg.matches("<text ").count(),
            array(expected.get("text").unwrap()).len(),
            "{name}: paint each label once"
        );
        if name == "sequence" {
            assert!(
                svg.find("height=\"28\" rx=\"7\"").unwrap() > svg.find("rx=\"2\"").unwrap(),
                "sequence header must cover activation bars"
            );
        }
        assert!(
            !svg.contains("letter-spacing"),
            "{name}: command SVG must use measured text widths"
        );
        assert_eq!(
            svg.matches("<text ").count(),
            svg.matches("textLength=").count(),
            "{name}: every label needs a measured width"
        );
        assert!(
            !svg.contains("font-weight=\"500\"") && !svg.contains("font-weight=\"600\""),
            "{name}: command SVG weights must match the vector renderer"
        );
    }
}
