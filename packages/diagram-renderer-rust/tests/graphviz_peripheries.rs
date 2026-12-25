use diagram_renderer_rust::{render_dot_svg, render_graphviz};
use terminal_png_rust::xml::{self, Element, Node};

fn elements(element: &Element) -> Vec<&Element> {
    let mut result = vec![element];
    for child in &element.children {
        if let Node::Element(child) = child {
            result.extend(elements(child));
        }
    }
    result
}

#[test]
fn peripheries_preserve_fill_labels_and_outline_styles() {
    // Recorded Graphviz 16.1.3 outline counts and fill semantics.
    for shape in [
        "ellipse",
        "oval",
        "circle",
        "doublecircle",
        "box",
        "diamond",
    ] {
        for count in 0..=3 {
            for filled in [false, true] {
                let style = if filled { "dashed,filled" } else { "dashed" };
                let source = format!(
                    "digraph {{ node [peripheries={count}]; a [shape={shape},label=\"Label\",fixedsize=true,width=1,height=.5,color=purple,penwidth=2,style=\"{style}\",fillcolor=red] }}"
                );
                for svg in [
                    String::from_utf8(render_dot_svg(&source, &[], &[], &[]).unwrap()).unwrap(),
                    render_graphviz(&source, 1_048_576).unwrap().svg,
                ] {
                    let root = xml::parse(&svg).unwrap();
                    let all = elements(&root);
                    let shapes: Vec<_> = all
                        .iter()
                        .filter(|e| {
                            matches!(e.name.as_str(), "ellipse" | "rect" | "polygon" | "path")
                        })
                        .collect();
                    let outlines: Vec<_> = shapes
                        .iter()
                        .filter(|e| e.attribute("stroke").is_some_and(|s| s != "none"))
                        .collect();
                    assert_eq!(outlines.len(), count, "{shape} {count} filled={filled}");
                    assert_eq!(
                        shapes
                            .iter()
                            .filter(|e| matches!(e.attribute("fill"), Some("red" | "#ff0000")))
                            .count(),
                        usize::from(filled)
                    );
                    assert!(all.iter().any(|e| e.name == "text" && e.text() == "Label"));
                    for outline in outlines {
                        assert_eq!(outline.attribute("stroke-width"), Some("2"));
                        assert_eq!(
                            outline
                                .attribute("stroke-dasharray")
                                .unwrap()
                                .replace(',', " "),
                            "5 3"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn doublecircle_defaults_can_be_overridden() {
    for (attributes, count) in [
        ("", 2),
        ("peripheries=0", 0),
        ("peripheries=1", 1),
        ("peripheries=3", 3),
    ] {
        let source = format!("graph {{ a [shape=doublecircle,label=\"\",{attributes}] }}");
        let svg = String::from_utf8(render_dot_svg(&source, &[], &[], &[]).unwrap()).unwrap();
        let root = xml::parse(&svg).unwrap();
        assert_eq!(
            elements(&root)
                .iter()
                .filter(|e| e.name == "ellipse" && e.attribute("stroke") != Some("none"))
                .count(),
            count
        );
    }
}

#[test]
fn excessive_outlines_are_rejected() {
    let source = "graph { a [peripheries=1000000000] }";
    assert!(
        render_dot_svg(source, &[], &[], &[])
            .unwrap_err()
            .contains("256 peripheries")
    );
    assert!(
        render_graphviz(source, 65536)
            .unwrap_err()
            .contains("256 peripheries")
    );
}
