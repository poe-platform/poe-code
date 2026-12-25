use diagram_renderer_rust::{
    mermaid as m,
    theme::{self, Config},
};
use mcp_protocol_rust::json::{self, Value};

// Exercise the native mmdc SVG path, including its measured layout.
fn render_mmdc(source: &str, limit: usize) -> Result<String, String> {
    let mut source = source.to_owned();
    let mut metadata = m::source::Metadata::frontmatter(&mut source)?;
    let scanned = m::scanner::scan(&source, &mut metadata, limit)?;
    let (mut title, config) = metadata.finish();
    let config = config?;
    let host = Config::default();
    let theme = theme::theme_tokens(&host, &config, "light")?;
    let graph = m::parse(&scanned, &mut title, &mut None, 200., 13., limit)?;
    let scene = m::layout(graph, &theme, "", title.as_deref(), (56., 32.), 32., limit)?;
    Ok(scene.elements.join("\n"))
}

#[test]
fn recorded_mermaid_font_weight_and_unchanged_control() {
    let fixture = json::parse(
        include_bytes!("../../safe-bash-command-mmdc/testdata/font-weight.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(cases) = fixture.get("cases").unwrap() else {
        panic!()
    };
    for case in cases {
        let Value::String(source) = case.get("source").unwrap() else {
            panic!()
        };
        let Value::Number(weight) = case.get("weight").unwrap() else {
            panic!()
        };
        let svg = render_mmdc(&String::from_utf16_lossy(source), 65536).unwrap();
        assert!(svg.contains(&format!("font-weight=\"{weight}\"")), "{svg}");
        if let Some(Value::Number(width)) = case.get("strokeWidth") {
            assert!(svg.contains(&format!("stroke-width=\"{width}\"")));
        }
    }
}

#[test]
fn classes_and_edge_labels_preserve_authored_weight() {
    for source in [
        "flowchart LR\nA[Alpha]\nclassDef heavy font-weight:900\nclass A heavy",
        "flowchart LR\nA[Alpha]\nstyle A font-size:30px,font-weight:900",
        "flowchart LR\nA -->|Wide heavy label| B\nlinkStyle 0 font-size:24px,font-weight:900",
        "flowchart LR\nA[Alpha]\nclassDef default font-weight:900",
        "flowchart LR\nA[Alpha]\nclassDef heavy font-weight:bold\nclass A heavy\nstyle A font-weight:900",
        "flowchart LR\nA -->|Wide heavy label| B\nlinkStyle 0 font-weight:900",
        "flowchart LR\nA -->|Wide heavy label| B\nlinkStyle default font-weight:900",
    ] {
        let svg = render_mmdc(source, 65536).unwrap();
        assert!(svg.contains("font-weight=\"900\""), "{svg}");
    }
}

#[test]
fn css_weights_are_bounded_and_cannot_inject_svg() {
    for (value, expected) in [
        ("normal", "400"),
        ("bold", "700"),
        ("500", "500"),
        ("600", "600"),
        ("650.5", "650.5"),
        ("1", "1"),
        ("1000", "1000"),
    ] {
        let svg = render_mmdc(
            &format!("flowchart LR\nA[Alpha]\nstyle A font-weight:{value}"),
            65536,
        )
        .unwrap();
        assert!(
            svg.contains(&format!("font-weight=\"{expected}\"")),
            "{svg}"
        );
    }
    for value in [
        "0x384",        "0",
        "1001",
        "-1",
        "Infinity",
        "NaN",
        "900px",
        "900\" onload=\"bad",
    ] {
        let result = render_mmdc(
            &format!("flowchart LR\nA[Alpha]\nstyle A font-weight:{value}"),
            65536,
        );
        assert!(result.is_err(), "accepted {value}");
    }
}
