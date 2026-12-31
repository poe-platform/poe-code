use diagram_renderer_rust::render_mermaid_svg;

fn slices(svg: &str) -> Vec<&str> {
    svg.split('<')
        .filter(|element| element.contains("class=\"mmdc-pie-slice\""))
        .collect()
}

fn path(slice: &str) -> &str {
    assert!(slice.starts_with("path "), "expected an SVG arc path");
    slice
        .split(" d=\"")
        .nth(1)
        .unwrap()
        .split('"')
        .next()
        .unwrap()
}

fn assert_path(actual: &str, expected: &str) {
    let actual: Vec<_> = actual.split_whitespace().collect();
    let expected: Vec<_> = expected.split_whitespace().collect();
    assert_eq!(actual.len(), expected.len());
    for (actual, expected) in actual.iter().zip(expected) {
        if let Ok(expected) = expected.parse::<f64>() {
            let actual = actual.parse::<f64>().unwrap();
            assert!((actual - expected).abs() < 1e-10, "{actual} != {expected}");
        } else {
            assert_eq!(*actual, expected);
        }
    }
}

#[test]
fn pie_arcs_preserve_large_slice_geometry_and_clockwise_order() {
    let svg = render_mermaid_svg("pie\n\"Large\": 3\n\"Small\": 1", 65536).unwrap();
    let slices = slices(&svg);
    assert_eq!(slices.len(), 2);
    assert_path(
        path(slices[0]),
        "M 152 152 L 152 32 A 120 120 0 1 1 32 152 Z",
    );
    assert_path(
        path(slices[1]),
        "M 152 152 L 32 152 A 120 120 0 0 1 152 32 Z",
    );
    assert!(slices[0].contains("fill=\"#4e79a7\""));
    assert!(slices[1].contains("fill=\"#f28e2b\""));
}

#[test]
fn pie_semicircles_use_exact_radius_and_endpoints() {
    let svg = render_mermaid_svg("pie\n\"A\": 1\n\"B\": 1", 65536).unwrap();
    let slices = slices(&svg);
    assert_path(
        path(slices[0]),
        "M 152 152 L 152 32 A 120 120 0 0 1 152 272 Z",
    );
    assert_path(
        path(slices[1]),
        "M 152 152 L 152 272 A 120 120 0 0 1 152 32 Z",
    );
}

#[test]
fn pie_full_circle_uses_two_arcs_and_keeps_zero_slices() {
    for source in [
        "pie\n\"Full\": 1",
        "pie\n\"Zero\": 0\n\"Full\": 1\n\"Zero\": 0",
    ] {
        let svg = render_mermaid_svg(source, 65536).unwrap();
        let slices = slices(&svg);
        let full = if slices.len() == 1 { 0 } else { 1 };
        assert_eq!(slices.len(), source.lines().count() - 1);
        assert_path(
            path(slices[full]),
            "M 152 152 L 152 32 A 120 120 0 0 1 152 272 A 120 120 0 0 1 152 32 Z",
        );
        if full == 1 {
            assert_path(path(slices[0]), "M 152 152 L 152 32 Z");
            assert_path(path(slices[2]), "M 152 152 L 152 32 Z");
            assert!(slices[1].contains("fill=\"#f28e2b\""));
            assert!(slices[2].contains("fill=\"#e15759\""));
        }
    }
}

#[test]
fn pie_svg_geometry_stays_compact() {
    let svg = render_mermaid_svg("pie\n\"A\": 2\n\"B\": 1", 65536).unwrap();
    let geometry_bytes: usize = slices(&svg).iter().map(|slice| slice.len()).sum();
    assert!(
        geometry_bytes < 512,
        "pie geometry uses {geometry_bytes} bytes"
    );
}
