use diagram_renderer_rust::render_mermaid;
use terminal_png_rust::xml::{self, Element, Node};

fn label<'a>(root: &'a Element, text: &str) -> Option<&'a Element> {
    if root.name == "text" && root.text() == text {
        return Some(root);
    }
    root.children.iter().find_map(|node| match node {
        Node::Element(element) => label(element, text),
        _ => None,
    })
}

#[test]
fn recorded_mermaid_font_style_and_fill_control() {
    // Mermaid 12.2.0 / Chrome 155: computed label font-style=italic;
    // neighboring shape fill=rgb(18, 52, 86).
    for (declaration, expected) in [("font-style:italic", "italic"), ("fill:#123456", "normal")] {
        let output = render_mermaid(
            &format!("flowchart LR\nA[Alpha]\nstyle A {declaration}"),
            65536,
        )
        .unwrap();
        let root = xml::parse(&output.svg).unwrap();
        assert_eq!(
            label(&root, "Alpha")
                .unwrap()
                .attribute("font-style")
                .unwrap_or("normal"),
            expected
        );
        if expected == "normal" {
            assert!(output.svg.contains("#123456"));
        }
    }
}

#[test]
fn classes_node_overrides_and_link_labels_keep_font_style() {
    for declaration in [
        "classDef emphasis font-style:italic\nclass A emphasis",
        "classDef default font-style:italic",
        "style A font-style:italic\nstyle A fill:#123456",
    ] {
        let output =
            render_mermaid(&format!("flowchart LR\nA[Alpha]\n{declaration}"), 65536).unwrap();
        let root = xml::parse(&output.svg).unwrap();
        assert_eq!(
            label(&root, "Alpha").unwrap().attribute("font-style"),
            Some("italic")
        );
    }
    let source = "flowchart LR\nA[Alpha] -->|edge| B[Beta]\nclassDef default font-style:italic\nstyle A font-style:normal\nlinkStyle default font-style:italic\nlinkStyle 0 color:#123456";
    let output = render_mermaid(source, 65536).unwrap();
    let root = xml::parse(&output.svg).unwrap();
    for (text, expected) in [("Alpha", "normal"), ("Beta", "italic"), ("edge", "italic")] {
        assert_eq!(
            label(&root, text)
                .unwrap()
                .attribute("font-style")
                .unwrap_or("normal"),
            expected
        );
    }
}

#[test]
fn font_style_keeps_escaping_and_limits() {
    let source = "flowchart LR\nA[\"Alpha & Beta\"]\nstyle A font-style:italic";
    let output = render_mermaid(source, 65536).unwrap();
    let root = xml::parse(&output.svg).unwrap();
    assert!(label(&root, "Alpha & Beta").is_some());
    assert!(render_mermaid(source, 16).is_err());
    assert!(
        render_mermaid(
            "flowchart LR\nA[Alpha]\nstyle A font-style:italic\" onload=\"evil",
            65536
        )
        .is_err()
    );
}

#[test]
fn native_command_svg_retains_authored_font_style() {
    use diagram_renderer_rust::{mermaid as m, theme};
    let mut source = "flowchart LR\nA[Alpha] -->|edge| B[Beta]\nstyle A font-style:italic\nlinkStyle 0 font-style:italic".to_owned();
    let limit = 65536;
    let mut metadata = m::source::Metadata::frontmatter(&mut source).unwrap();
    let scanned = m::scanner::scan(&source, &mut metadata, limit).unwrap();
    let (mut title, config) = metadata.finish();
    let config = config.unwrap();
    let host = theme::Config::default();
    let theme = theme::theme_tokens(&host, &config, "light").unwrap();
    let mut description = None;
    let graph = m::parse(&scanned, &mut title, &mut description, 200., 13., limit).unwrap();
    let scene = m::layout(graph, &theme, "", title.as_deref(), (56., 32.), 32., limit).unwrap();
    let root = xml::parse(&format!("<svg>{}</svg>", scene.elements.join("\n"))).unwrap();
    for text in ["Alpha", "edge"] {
        assert_eq!(
            label(&root, text).unwrap().attribute("font-style"),
            Some("italic")
        );
    }
    assert_eq!(
        label(&root, "Beta")
            .unwrap()
            .attribute("font-style")
            .unwrap_or("normal"),
        "normal"
    );
}
