use diagram_renderer_rust::{mermaid as m, theme};
use mcp_protocol_rust::json::{self, Value};

fn svg(source: &str) -> Result<String, String> {
    let limit = 1_000_000;
    let mut metadata = m::source::Metadata::frontmatter(&mut source.to_owned())?;
    let scanned = m::scanner::scan(source, &mut metadata, limit)?;
    let graph = m::parse(&scanned, &mut None, &mut None, 200., 13., limit)?;
    let config = theme::Config::default();
    let tokens = theme::theme_tokens(&config, &config, "light")?;
    Ok(m::layout(graph, &tokens, "", None, (56., 32.), 32., limit)?
        .elements
        .join(""))
}

fn opacity(svg: &str, target: &str) -> f64 {
    let tag = svg
        .split_once(&format!("<g class=\"{target}"))
        .unwrap()
        .1
        .split('>')
        .next()
        .unwrap();
    tag.split_once("opacity=\"").map_or(1., |(_, value)| {
        value.split('"').next().unwrap().parse().unwrap()
    })
}

#[test]
fn recorded_mermaid_opacity_reaches_native_command_svg() {
    let recorded = json::parse(
        include_bytes!("../../safe-bash-command-mmdc/testdata/opacity-mermaid-12.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(cases) = recorded.get("cases").unwrap() else {
        panic!()
    };
    for case in cases {
        let Value::String(source) = case.get("source").unwrap() else {
            panic!()
        };
        let Value::String(target) = case.get("target").unwrap() else {
            panic!()
        };
        let Value::Number(expected) = case.get("opacity").unwrap() else {
            panic!()
        };
        assert_eq!(
            opacity(
                &svg(&String::from_utf16_lossy(source)).unwrap(),
                &String::from_utf16_lossy(target)
            ),
            *expected
        );
    }
}

#[test]
fn classes_overrides_defaults_and_opacity_bounds() {
    for (source, target, expected) in [
        (
            "flowchart LR\nA[Alpha]:::faded\nclassDef faded opacity:0.25",
            "mmdc-node",
            0.25,
        ),
        (
            "flowchart LR\nA[Alpha]:::faded\nclassDef faded opacity:0.25\nstyle A opacity:0",
            "mmdc-node",
            0.,
        ),
        (
            "flowchart LR\nA --> B\nlinkStyle default opacity:0.25",
            "mmdc-edge",
            0.25,
        ),
        ("flowchart LR\nA\nstyle A opacity:-1", "mmdc-node", 0.),
        ("flowchart LR\nA\nstyle A opacity:2", "mmdc-node", 1.),
        ("flowchart LR\nA\nstyle A opacity:25%", "mmdc-node", 0.25),
    ] {
        assert_eq!(opacity(&svg(source).unwrap(), target), expected, "{source}");
    }
    for value in ["NaN", "Infinity", "0.25\" onload=\"alert(1)", ""] {
        assert!(
            svg(&format!("flowchart LR\nA\nstyle A opacity:{value}"))
                .unwrap_err()
                .contains("E_SYNTAX")
        );
    }
}
