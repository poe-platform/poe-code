use diagram_renderer_rust::render_mermaid;
use mcp_protocol_rust::json::{self, Value};

fn svg(source: &str) -> String {
    use diagram_renderer_rust::{mermaid as m, theme};
    let limit = 1_048_576;
    let mut metadata = m::source::Metadata::frontmatter(&mut source.to_owned()).unwrap();
    let scanned = m::scanner::scan(source, &mut metadata, limit).unwrap();
    let graph = m::parse(&scanned, &mut None, &mut None, 200., 13., limit).unwrap();
    let config = theme::Config::default();
    let tokens = theme::theme_tokens(&config, &config, "light").unwrap();
    m::layout(graph, &tokens, "", None, (56., 32.), 32., limit).unwrap().elements.join("")
}

fn opacity(source: &str, target: &str) -> f64 {
    let output = svg(source);
    let shape = output.split_once(&format!("class=\"mmdc-{target}")).unwrap().1
        .split_once("stroke=\"").unwrap().1.split('>').next().unwrap();
    shape.split_once("stroke-opacity=\"").map_or(1., |(_, rest)| rest.split('"').next().unwrap().parse().unwrap())
}

#[test]
fn recorded_mermaid_stroke_opacity() {
    let reference = json::parse(include_bytes!("../../safe-bash-command-mmdc/testdata/stroke-opacity-mermaid-12.json"), Default::default()).unwrap();
    let Value::Array(cases) = reference.get("cases").unwrap() else { panic!() };
    for case in cases {
        let Value::String(source) = case.get("source").unwrap() else { panic!() };
        let Value::Number(expected) = case.get("opacity").unwrap() else { panic!() };
        assert_eq!(opacity(&String::from_utf16_lossy(source), "node"), *expected);
    }
}

#[test]
fn classes_links_bounds_and_invalid_values() {
    for (source, target, expected) in [
        ("flowchart LR\nA:::faded\nclassDef faded stroke-opacity:0.25", "node", 0.25),
        ("flowchart LR\nA:::faded\nclassDef faded stroke-opacity:0.25\nstyle A stroke-opacity:0", "node", 0.),
        ("flowchart LR\nA --> B\nlinkStyle default stroke-opacity:0.25", "edge", 0.25),
        ("flowchart LR\nA --> B\nlinkStyle default stroke-opacity:0.25\nlinkStyle 0 stroke-opacity:0", "edge", 0.),
        ("flowchart LR\nA\nstyle A stroke-opacity:25%", "node", 0.25),
        ("flowchart LR\nA\nstyle A stroke-opacity:-1", "node", 0.),
        ("flowchart LR\nA\nstyle A stroke-opacity:2", "node", 1.),
    ] {
        assert_eq!(opacity(source, target), expected, "{source}");
    }
    for value in ["", "NaN", "Infinity", "0.25\" onload=\"alert(1)"] {
        assert!(render_mermaid(&format!("flowchart LR\nA\nstyle A stroke-opacity:{value}"), 1_048_576).unwrap_err().contains("E_SYNTAX"));
    }
    assert!(render_mermaid("flowchart LR\nA\nstyle A stroke-opacity:0.25", 100).is_err());
}

#[test]
fn native_vector_stroke_alpha_preserves_fill_and_text() {
    use document_ast_rust::vector::{Node, NodeKind};
    fn colors(nodes: &[Node]) -> Vec<([u8; 4], Option<[u8; 4]>)> {
        nodes.iter().flat_map(|node| match &node.kind {
            NodeKind::Group(children) => colors(children),
            NodeKind::Path { stroke: Some(stroke), fill, .. } if stroke.color[0] == 255 && stroke.color[1] == 0 => vec![(stroke.color, *fill)],
            _ => vec![],
        }).collect()
    }
    for source in ["flowchart LR\nA[Alpha]\nstyle A", "flowchart LR\nA --- B\nlinkStyle 0"] {
        let normal = render_mermaid(&format!("{source} stroke:rgba(255,0,0,0.8)"), 1_048_576).unwrap();
        let faded = render_mermaid(&format!("{source} stroke:rgba(255,0,0,0.8),stroke-opacity:0.25"), 1_048_576).unwrap();
        let normal = colors(&normal.scene.nodes);
        let faded = colors(&faded.scene.nodes);
        assert!(!normal.is_empty());
        assert_eq!(normal.len(), faded.len());
        for ((normal_stroke, normal_fill), (faded_stroke, faded_fill)) in normal.into_iter().zip(faded) {
            assert_eq!(normal_stroke, [255, 0, 0, 204]);
            assert_eq!(faded_stroke, [255, 0, 0, 51]);
            assert_eq!(normal_fill, faded_fill);
        }
    }
}
