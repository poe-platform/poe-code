use diagram_renderer_rust::{render_dot_svg, render_graphviz};
use document_ast_rust::vector::NodeKind;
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
fn striped_nodes_preserve_weights_and_outlines_in_svg_and_vector_scenes() {
    // Recorded Graphviz 16.1.3 stripe fractions; the last explicit color fills the remainder.
    for (fill, weights) in [
        ("red:blue", vec![0.5, 0.5]),
        ("red;.25:blue", vec![0.25, 0.75]),
        ("red:blue;.2:green", vec![0.4, 0.2, 0.4]),
        ("red;.2:blue;.3", vec![0.2, 0.8]),
        ("red;0:blue", vec![0.5, 0.5]),
        ("red;.8:blue;.8:green", vec![0.8, 0.2]),
        ("red;1.2:blue", vec![1.]),
        ("red", vec![1.]),
        ("red;-1:blue", vec![]),
        ("red;nan:blue", vec![]),
    ] {
        let source = format!("digraph {{a[shape=box,label=\"\",fixedsize=true,width=1,height=.5,style=\"striped,filled,rounded,dashed\",color=purple,penwidth=4,fillcolor=\"{fill}\"]}}");
        let svg = render_dot_svg(&source, &[], &[], &[]).unwrap();
        let root = xml::parse(std::str::from_utf8(&svg).unwrap()).unwrap();
        let group = elements(&root).into_iter().find(|e| e.attribute("class") == Some("node")).unwrap();
        let mut shapes: Vec<_> = elements(group).into_iter().filter(|e| matches!(e.name.as_str(), "rect" | "path" | "polygon")).collect();
        let outline = shapes.pop().unwrap();
        assert_eq!(shapes.len(), weights.len(), "{fill}");
        let width: f64 = outline.attribute("width").unwrap().parse().unwrap();
        let mut left: f64 = outline.attribute("x").unwrap().parse().unwrap();
        for (i, stripe) in shapes.iter().enumerate() {
            assert_eq!(stripe.attribute("fill"), Some(["red", "blue", "green"][i]));
            let x: f64 = stripe.attribute("x").unwrap().parse().unwrap();
            let w: f64 = stripe.attribute("width").unwrap().parse().unwrap();
            assert!((x - left).abs() < 0.001);
            assert!((w - width * weights[i]).abs() < 0.001);
            assert_eq!(stripe.attribute("stroke"), Some("purple"));
            assert_eq!(stripe.attribute("stroke-width"), Some("0.5"));
            left += w;
        }
        assert_eq!(outline.attribute("fill"), Some("none"));
        assert_eq!(outline.attribute("stroke-width"), Some("4"));
        assert_eq!(outline.attribute("stroke-dasharray"), Some("5,3"));
        assert_eq!(outline.attribute("rx"), None);

        let rendered = render_graphviz(&source, 1_048_576).unwrap();
        let group = rendered.scene.nodes.iter().find(|n| n.id.as_deref() == Some("node-a")).unwrap();
        let NodeKind::Group(children) = &group.kind else { panic!("node group") };
        assert_eq!(children.len(), weights.len() + 1, "{fill}");
        for (i, child) in children.iter().take(weights.len()).enumerate() {
            let NodeKind::Path { fill, stroke, .. } = &child.kind else { panic!("stripe path") };
            assert_eq!(*fill, Some([[255, 0, 0, 255], [0, 0, 255, 255], [0, 128, 0, 255]][i]));
            let stroke = stroke.as_ref().unwrap();
            assert_eq!(stroke.width, 0.5);
            assert!((child.bounds[2] - stroke.width - group.bounds[2] * weights[i]).abs() < 0.001);
        }
        let NodeKind::Path { fill, stroke, .. } = &children.last().unwrap().kind else { panic!("outline path") };
        assert_eq!(*fill, None);
        assert_eq!(stroke.as_ref().unwrap().width, 4.);
    }
}

#[test]
fn stripes_only_apply_to_rectangular_polygon_nodes() {
    for shape in ["box", "rect", "rectangle", "square", "ellipse", "record", "Mrecord"] {
        let source = format!("digraph {{a[shape={shape},label=\"\",style=striped,fillcolor=\"red:blue\"]}}");
        let svg = render_dot_svg(&source, &[], &[], &[]).unwrap();
        let root = xml::parse(std::str::from_utf8(&svg).unwrap()).unwrap();
        let count = elements(&root).into_iter().filter(|e| matches!(e.attribute("fill"), Some("red" | "blue"))).count();
        assert_eq!(count, if matches!(shape, "box" | "rect" | "rectangle" | "square") { 2 } else { 0 }, "{shape}");
    }
}
