use diagram_renderer_rust::render_dot_svg;
use terminal_png_rust::xml::{self, Element, Node};

fn elements<'a>(element: &'a Element, name: &str) -> Vec<&'a Element> {
    let mut result = Vec::new();
    if element.name == name { result.push(element); }
    for child in &element.children {
        if let Node::Element(child) = child { result.extend(elements(child, name)); }
    }
    result
}

#[test]
fn two_color_gradients_follow_graphviz_angles() {
    for angle in [0, 45, 90, 180, 270] {
        let source = format!("digraph {{a[shape=box,style=filled,fillcolor=\"red:blue\",gradientangle={angle},label=\"\"]}}");
        let svg = render_dot_svg(&source, &[], &[], &[]).unwrap();
        let svg = xml::parse(std::str::from_utf8(&svg).unwrap()).unwrap();
        let gradients = elements(&svg, "linearGradient");
        assert_eq!(gradients.len(), 1, "angle {angle}");
        let g = gradients[0];
        let rect = *elements(&svg, "rect").last().unwrap();
        assert_eq!(g.attribute("gradientUnits"), Some("userSpaceOnUse"));
        assert_eq!(rect.attribute("fill"), Some(format!("url(#{})", g.attribute("id").unwrap()).as_str()));
        let num = |e: &Element, key| e.attribute(key).unwrap().parse::<f64>().unwrap();
        let cx = num(rect, "x") + num(rect, "width") / 2.;
        let cy = num(rect, "y") + num(rect, "height") / 2.;
        let radians = f64::from(angle).to_radians();
        let dx = num(rect, "width") / 2. * radians.cos();
        let dy = num(rect, "height") / 2. * radians.sin();
        for (key, expected) in [("x1", cx-dx), ("y1", cy+dy), ("x2", cx+dx), ("y2", cy-dy)] {
            assert!((num(g, key) - expected).abs() < 0.01);
        }
        let stops = elements(g, "stop");
        assert_eq!(stops.len(), 2);
        assert_eq!(stops[0].attribute("offset"), Some("0"));
        assert_eq!(stops[0].attribute("stop-color"), Some("red"));
        assert_eq!(stops[1].attribute("offset"), Some("1"));
        assert_eq!(stops[1].attribute("stop-color"), Some("blue"));
    }
}

#[test]
fn gradient_ids_are_distinct_and_solid_fills_are_preserved() {
    let svg = render_dot_svg("digraph {node[shape=box];a[style=filled,fillcolor=\"red:blue\"];b[style=filled,fillcolor=\"blue:red\"];c[style=filled,fillcolor=gold];d[style=solid,fillcolor=\"red:blue\"]}", &[], &[], &[]).unwrap();
    let svg = xml::parse(std::str::from_utf8(&svg).unwrap()).unwrap();
    let gradients = elements(&svg, "linearGradient");
    assert_eq!(gradients.len(), 2);
    assert_ne!(gradients[0].attribute("id"), gradients[1].attribute("id"));
    let rects = elements(&svg, "rect");
    assert_eq!(rects[rects.len() - 2].attribute("fill"), Some("gold"));
    assert_eq!(rects[rects.len() - 1].attribute("fill"), Some("none"));
}

#[test]
fn only_two_gradient_stops_are_rendered() {
    let source = format!("digraph {{a[style=filled,fillcolor=\"red:blue{}\"]}}", ":green".repeat(1000));
    let svg = render_dot_svg(&source, &[], &[], &[]).unwrap();
    let svg = xml::parse(std::str::from_utf8(&svg).unwrap()).unwrap();
    assert_eq!(elements(&svg, "stop").len(), 2);
}
