use diagram_renderer_rust::render_dot_svg;
use terminal_png_rust::xml::{self, Element, Node};

fn elements<'a>(element: &'a Element, name: &str) -> Vec<&'a Element> {
    let mut result = Vec::new();
    if element.name == name {
        result.push(element);
    }
    for child in &element.children {
        if let Node::Element(child) = child {
            result.extend(elements(child, name));
        }
    }
    result
}

#[test]
fn node_url_wraps_shape_and_label_with_tooltip() {
    // Recorded Graphviz 16.1.3 link semantics; geometry and namespace prefixes
    // are intentionally not compared, and no reference process is launched.
    let svg = render_dot_svg(
        r#"digraph G{a[label="link",URL="https://example.invalid/node",tooltip="A & B"]}"#,
        &[],
        &[],
        &[],
    )
    .unwrap();
    let root = xml::parse(std::str::from_utf8(&svg).unwrap()).unwrap();
    let anchors = elements(&root, "a");
    assert_eq!(anchors.len(), 1);
    let anchor = anchors[0];
    assert_eq!(
        anchor.attribute("href"),
        Some("https://example.invalid/node")
    );
    assert_eq!(elements(anchor, "title")[0].text(), "A & B");
    assert!(anchor.children.iter().any(|child| matches!(child,
        Node::Element(element) if matches!(element.name.as_str(), "rect" | "ellipse" | "polygon" | "path")
    )));
    assert_eq!(elements(anchor, "text")[0].text(), "link");
    assert_eq!(anchor.attribute("target"), None);
}

#[test]
fn link_aliases_defaults_and_xml_escaping_survive_rendering() {
    for attribute in ["URL", "href", "url"] {
        let source = format!(
            r##"digraph {{node[{attribute}="https://example.invalid/?a=1&b=\"<two>\"",target="frame\"<&>",tooltip="A \"quote\" <tag> & B"]; a[shape=record,label="left|right"]; b[{attribute}="#local",target="",tooltip=""]; c[{attribute}=""]; d[style=invis]}}"##
        );
        let svg = render_dot_svg(&source, &[], &[], &[]).unwrap();
        let root = xml::parse(std::str::from_utf8(&svg).unwrap()).unwrap();
        let anchors = elements(&root, "a");
        assert_eq!(anchors.len(), 2, "{attribute}");
        assert_eq!(
            anchors[0].attribute("href"),
            Some("https://example.invalid/?a=1&b=\"<two>\"")
        );
        assert_eq!(anchors[0].attribute("target"), Some("frame\"<&>"));
        assert_eq!(
            elements(anchors[0], "title")[0].text(),
            "A \"quote\" <tag> & B"
        );
        assert_eq!(elements(anchors[0], "text").len(), 2);
        assert_eq!(anchors[1].attribute("href"), Some("#local"));
        assert_eq!(anchors[1].attribute("target"), None);
        assert!(elements(anchors[1], "title").is_empty());
        assert_eq!(elements(&root, "text").len(), 4);
    }
}

#[test]
fn command_node_defaults_and_href_precedence_match_typescript_renderer() {
    let svg = render_dot_svg(
        r#"digraph {a[URL="/url",href="/href"];b[href=""];c}"#,
        &[],
        &[("URL", "/default"), ("target", "_blank")],
        &[],
    )
    .unwrap();
    let root = xml::parse(std::str::from_utf8(&svg).unwrap()).unwrap();
    let anchors = elements(&root, "a");
    assert_eq!(anchors.len(), 2);
    assert_eq!(anchors[0].attribute("href"), Some("/href"));
    assert_eq!(anchors[1].attribute("href"), Some("/default"));
    for anchor in anchors {
        assert_eq!(anchor.attribute("target"), Some("_blank"));
    }
}

#[test]
fn tooltip_and_target_without_url_do_not_create_links() {
    let svg = render_dot_svg(
        r#"digraph {a[tooltip="Only a tooltip",target="_blank"];b[URL=""]}"#,
        &[],
        &[],
        &[],
    )
    .unwrap();
    let root = xml::parse(std::str::from_utf8(&svg).unwrap()).unwrap();
    assert!(elements(&root, "a").is_empty());
    assert_eq!(elements(&root, "text").len(), 2);
}
