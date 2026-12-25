use diagram_renderer_rust::{graphviz::{Options, render_legacy}, render_graphviz};
use document_ast_rust::vector::{NodeKind, PathSegment};
use terminal_png_rust::xml::{self, Element, Node};

fn elements<'a>(element: &'a Element, name: &str) -> Vec<&'a Element> {
    let mut out = vec![];
    if element.name == name { out.push(element); }
    for child in &element.children {
        if let Node::Element(child) = child { out.extend(elements(child, name)); }
    }
    out
}

#[test]
fn diagonal_marks_survive_legacy_svg_and_retained_scene() {
    for shape in ["box", "rect", "rectangle", "ellipse", "oval", "circle"] {
        let source = format!("digraph {{ a [shape={shape},label=\"\",fixedsize=true,width=1,height=.5,style=\"diagonals,filled,dashed\",fillcolor=red,color=blue,penwidth=2] }}");
        let elliptic = ["ellipse", "oval", "circle"].contains(&shape);
        let count = if elliptic { 2 } else { 4 };
        let (bytes, _, _) = render_legacy(&source, "svg", "dot", &Options::default()).unwrap();
        let svg = xml::parse(std::str::from_utf8(&bytes).unwrap()).unwrap();
        let marks = elements(&svg, "polyline");
        assert_eq!(marks.len(), count, "{shape} legacy SVG");
        for mark in marks {
            assert_eq!(mark.attribute("fill"), Some("none"));
            assert_eq!(mark.attribute("stroke"), Some("blue"));
            assert_eq!(mark.attribute("stroke-width"), Some("2"));
            assert_eq!(mark.attribute("stroke-dasharray"), Some("5,3"));
        }
        let rendered = render_graphviz(&source, 1_000_000).unwrap();
        let group = rendered.scene.nodes.iter().find(|n| n.id.as_deref() == Some("node-a")).unwrap();
        let NodeKind::Group(children) = &group.kind else { panic!("node group"); };
        assert_eq!(children.len(), count + 1, "{shape} retained scene");
        let [left, top, width, height] = group.bounds;
        for child in &children[1..] {
            let NodeKind::Path { path, fill, stroke } = &child.kind else { panic!("mark path"); };
            assert_eq!(*fill, None);
            let stroke = stroke.as_ref().unwrap();
            assert_eq!(stroke.color, [0, 0, 255, 255]);
            assert_eq!(stroke.width, 2.);
            assert_eq!(stroke.dash, vec![5., 3.]);
            let [PathSegment::MoveTo([x1, y1]), PathSegment::LineTo([x2, y2])] = path.segments.as_slice() else { panic!("open two-point mark"); };
            if elliptic {
                assert_eq!(y1, y2);
                assert!(((y1 - top - height / 2.).abs() - height * 3. / 8.).abs() < 0.001);
                for x in [x1, x2] {
                    assert!((((x - left - width / 2.) / (width / 2.)).powi(2) + ((y1 - top - height / 2.) / (height / 2.)).powi(2) - 1.).abs() < 0.001);
                }
            } else {
                assert_eq!((x1 - x2).abs(), 12.);
                assert_eq!((y1 - y2).abs(), 12.);
            }
        }
    }
}

#[test]
fn plain_and_invisible_nodes_have_no_diagonal_marks() {
    for attributes in ["shape=box", "shape=ellipse", "shape=none,style=diagonals", "shape=plaintext,style=diagonals", "shape=box,style=\"invis,diagonals\""] {
        let source = format!("digraph {{ a [label=\"\",{attributes}] }}");
        let (bytes, _, _) = render_legacy(&source, "svg", "dot", &Options::default()).unwrap();
        assert!(!String::from_utf8(bytes).unwrap().contains("<polyline"));
        let rendered = render_graphviz(&source, 1_000_000).unwrap();
        for node in rendered.scene.nodes {
            if let NodeKind::Group(children) = node.kind { assert!(children.len() <= 1); }
        }
    }
}

#[test]
fn diagonals_keep_small_boxes_unfilled_and_override_rounded_corners() {
    let source = "digraph { a [shape=box,label=\"\",fixedsize=true,width=.1,height=.5,style=\"rounded,diagonals\",fillcolor=red] }";
    let (bytes, _, _) = render_legacy(source, "svg", "dot", &Options::default()).unwrap();
    let svg = xml::parse(std::str::from_utf8(&bytes).unwrap()).unwrap();
    let outline = elements(&svg, "rect").into_iter().find(|e| e.attribute("stroke").is_some()).unwrap();
    assert_eq!(outline.attribute("fill"), Some("none"));
    assert_eq!(outline.attribute("rx"), None);
    let marks = elements(&svg, "polyline");
    assert_eq!(marks.len(), 4);
    for mark in marks {
        assert_eq!(mark.attribute("fill"), Some("none"));
        let points = mark.attribute("points").unwrap().split([' ', ',']).map(|n| n.parse::<f64>().unwrap()).collect::<Vec<_>>();
        assert!(((points[0] - points[2]).abs() - 2.4).abs() < 0.001);
        assert!(((points[1] - points[3]).abs() - 2.4).abs() < 0.001);
    }
    let rendered = render_graphviz(source, 1_000_000).unwrap();
    let group = rendered.scene.nodes.iter().find(|n| n.id.as_deref() == Some("node-a")).unwrap();
    let NodeKind::Group(children) = &group.kind else { panic!("node group"); };
    assert_eq!(children.len(), 5);
    assert!(children.iter().all(|n| matches!(&n.kind, NodeKind::Path { fill: None, .. })));
}
