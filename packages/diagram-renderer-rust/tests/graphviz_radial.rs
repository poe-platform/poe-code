use diagram_renderer_rust::render_dot_svg;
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
fn render(attributes: &str) -> Element {
    let source = format!("digraph {{ a [shape=ellipse,label=\"\",style=radial,{attributes}] }}");
    let svg = render_dot_svg(&source, &[], &[], &[]).unwrap();
    xml::parse(std::str::from_utf8(&svg).unwrap()).unwrap()
}

// Recorded SVG semantics from Graphviz 16.1.3; no reference process in tests.
#[test]
fn radial_nodes_paint_the_first_two_colors_without_weighted_stops() {
    for colors in ["red:blue", "red;0.3:blue", "red:blue;0.3", "red:blue:green"] {
        let root = render(&format!("fillcolor=\"{colors}\""));
        let all = elements(&root);
        let gradient = all
            .iter()
            .find(|e| e.name == "radialGradient")
            .expect("radial gradient");
        for (key, value) in [
            ("cx", "50%"),
            ("cy", "50%"),
            ("r", "75%"),
            ("fx", "50%"),
            ("fy", "50%"),
        ] {
            assert_eq!(gradient.attribute(key), Some(value));
        }
        let stops: Vec<_> = all.iter().filter(|e| e.name == "stop").collect();
        assert_eq!(stops.len(), 2);
        for (stop, (offset, color)) in stops.iter().zip([("0", "#ff0000"), ("1", "#0000ff")]) {
            assert_eq!(stop.attribute("offset"), Some(offset));
            assert_eq!(stop.attribute("stop-color"), Some(color));
            assert_eq!(stop.attribute("stop-opacity"), Some("1"));
        }
        let ellipse = all.iter().find(|e| e.name == "ellipse").unwrap();
        let fill = format!("url(#{})", gradient.attribute("id").unwrap());
        assert_eq!(ellipse.attribute("fill"), Some(fill.as_str()));
    }
}

#[test]
fn radial_focus_follows_graphviz_angles() {
    for (angle, x, y) in [
        (0, 50, 50),
        (45, 85, 15),
        (90, 50, 0),
        (180, 0, 50),
        (270, 50, 100),
        (360, 100, 50),
        (-90, 50, 50),
    ] {
        let root = render(&format!("fillcolor=\"red:blue\",gradientangle={angle}"));
        let all = elements(&root);
        let gradient = all.iter().find(|e| e.name == "radialGradient").unwrap();
        assert_eq!(gradient.attribute("fx"), Some(format!("{x}%").as_str()));
        assert_eq!(gradient.attribute("fy"), Some(format!("{y}%").as_str()));
    }
}

#[test]
fn radial_transparency_and_solid_fallbacks() {
    let root = render("fillcolor=\"#ff000080:transparent\"");
    let all = elements(&root);
    let stops: Vec<_> = all.iter().filter(|e| e.name == "stop").collect();
    assert_eq!(stops.len(), 2);
    assert_eq!(stops[0].attribute("stop-color"), Some("#ff0000"));
    assert_eq!(stops[0].attribute("stop-opacity"), Some("0.502"));
    assert_eq!(stops[1].attribute("stop-opacity"), Some("0"));
    for (attrs, color) in [("fillcolor=red", "red"), ("", "#ffffff")] {
        let root = render(attrs);
        assert_eq!(
            elements(&root)
                .iter()
                .find(|e| e.name == "ellipse")
                .unwrap()
                .attribute("fill"),
            Some(color)
        );
    }
}
