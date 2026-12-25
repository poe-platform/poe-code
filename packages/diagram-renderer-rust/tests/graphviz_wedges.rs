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
fn wedged_ellipses_keep_colors_outline_and_label() {
    // Compact recorded Graphviz 16.1.3 colors and outline semantics.
    for (fill, colors) in [
        ("red:blue", vec!["red", "blue"]),
        ("red;0.25:blue", vec!["red", "blue"]),
        ("red;0.2:blue", vec!["red", "blue"]),
        ("red;0.2:green:blue", vec!["red", "green", "blue"]),
        ("red;0.2:blue;0.3", vec!["red", "blue"]),
        ("red;0:blue", vec!["red", "blue"]),
        ("red;1:blue", vec!["red"]),
    ] {
        let source = format!("digraph {{a[shape=ellipse,label=\"Label\",fixedsize=true,width=1,height=.5,style=\"filled,wedged\",fillcolor=\"{fill}\",color=purple,penwidth=3]}}");
        let svg = String::from_utf8(render_dot_svg(&source, &[], &[], &[]).unwrap()).unwrap();
        let root = xml::parse(&svg).unwrap();
        let all = elements(&root);
        let paths: Vec<_> = all.iter().filter(|e| e.name == "path").collect();
        assert_eq!(paths.iter().map(|e| e.attribute("fill").unwrap()).collect::<Vec<_>>(), colors, "{fill}");
        assert!(paths.iter().all(|e| e.attribute("stroke") == Some("purple") && e.attribute("stroke-width") == Some("0.5")));
        let outline = all.iter().find(|e| e.name == "ellipse").unwrap();
        assert_eq!(outline.attribute("fill"), Some("none"));
        assert_eq!(outline.attribute("stroke-width"), Some("3"));
        assert!(all.iter().any(|e| e.name == "text" && e.text() == "Label"));
        if fill == "red;0.2:blue" {
            let end: Vec<f64> = paths[0].attribute("d").unwrap().split_whitespace().last().unwrap()
                .trim_end_matches('Z').split(',').map(|v| v.parse().unwrap()).collect();
            let x: f64 = outline.attribute("cx").unwrap().parse().unwrap();
            let y: f64 = outline.attribute("cy").unwrap().parse().unwrap();
            assert!((end[0] - x - 5.77).abs() < 0.005);
            assert!((end[1] - y + 17.77).abs() < 0.005);
        }

        // The editable scene uses the same wedge geometry as command SVG output.
        let scene = render_graphviz(&source, 65536).unwrap();
        let root = xml::parse(&scene.svg).unwrap();
        let all = elements(&root);
        let fills: Vec<_> = all.iter().filter_map(|e| e.attribute("fill")).collect();
        for color in &colors {
            let hex = match *color { "red" => "#ff0000", "green" => "#008000", _ => "#0000ff" };
            assert!(fills.contains(&hex), "{fill}: missing {hex}");
        }
    }
}

#[test]
fn wedge_style_does_not_require_filled() {
    for shape in ["ellipse", "oval", "circle", "doublecircle"] {
        let source = format!("graph {{a[shape={shape},style=wedged,fillcolor=\"red:blue\"]}}");
        let svg = String::from_utf8(render_dot_svg(&source, &[], &[], &[]).unwrap()).unwrap();
        assert!(svg.contains("fill=\"red\""), "{shape}");
        assert!(svg.contains("fill=\"blue\""), "{shape}");
        let root = xml::parse(&svg).unwrap();
        let all = elements(&root);
        let inner = all.iter().filter(|e| e.name == "ellipse")
            .min_by(|a, b| a.attribute("rx").unwrap().parse::<f64>().unwrap().total_cmp(&b.attribute("rx").unwrap().parse::<f64>().unwrap())).unwrap();
        let path = all.iter().find(|e| e.name == "path").unwrap().attribute("d").unwrap();
        let start: f64 = path.split('L').nth(1).unwrap().split(',').next().unwrap().parse().unwrap();
        let right = inner.attribute("cx").unwrap().parse::<f64>().unwrap() + inner.attribute("rx").unwrap().parse::<f64>().unwrap();
        assert!((start - right).abs() < 0.001, "{shape}: wedge must reach the inner outline");
        assert!(render_graphviz(&source, 65536).unwrap().svg.contains("#ff0000"));
    }
}
