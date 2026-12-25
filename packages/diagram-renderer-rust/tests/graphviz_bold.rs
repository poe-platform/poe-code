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
fn bold_node_outlines_preserve_penwidth_and_label_weight() {
    // Recorded Graphviz 16.1.3 widths for native SVG and editable scenes.
    for shape in ["box", "ellipse"] {
        for (attributes, width) in [
            ("style=bold", "2"),
            ("style=\"filled, bold, dashed\"", "2"),
            ("style=bold,penwidth=0.5", "0.5"),
            ("style=bold,penwidth=3", "3"),
        ] {
            let source = format!(
                "digraph {{ node [{attributes}]; a [shape={shape},label=\"Label\",fixedsize=true,width=1,height=.5,fillcolor=red] }}"
            );
            for svg in [
                String::from_utf8(render_dot_svg(&source, &[], &[], &[]).unwrap()).unwrap(),
                render_graphviz(&source, 1_048_576).unwrap().svg,
            ] {
                let root = xml::parse(&svg).unwrap();
                let all = elements(&root);
                let outline = all
                    .iter()
                    .find(|e| {
                        matches!(e.name.as_str(), "rect" | "polygon" | "ellipse" | "path")
                            && e.attribute("stroke").is_some_and(|s| s != "none")
                    })
                    .unwrap();
                assert_eq!(
                    outline.attribute("stroke-width").unwrap_or("1"),
                    width,
                    "{shape} {attributes}"
                );
                if attributes.contains("dashed") {
                    assert_eq!(
                        outline
                            .attribute("stroke-dasharray")
                            .unwrap()
                            .replace(',', " "),
                        "5 3"
                    );
                }
                let label = all
                    .iter()
                    .find(|e| e.name == "text" && e.text() == "Label")
                    .unwrap();
                assert!(
                    ["normal", "400"].contains(&label.attribute("font-weight").unwrap_or("normal"))
                );
            }
        }
    }
}

#[test]
fn plain_and_zero_width_nodes_keep_their_widths() {
    for (attributes, width) in [("", "0.938"), ("style=bold,penwidth=0", "0")] {
        let source = format!("digraph {{ a [shape=box,{attributes}] }}");
        let svg = String::from_utf8(render_dot_svg(&source, &[], &[], &[]).unwrap()).unwrap();
        let root = xml::parse(&svg).unwrap();
        let all = elements(&root);
        let outline = all
            .iter()
            .find(|e| e.name == "rect" && e.attribute("stroke").is_some())
            .unwrap();
        assert_eq!(outline.attribute("stroke-width"), Some(width));
    }
}
