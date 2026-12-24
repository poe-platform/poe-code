use diagram_renderer_rust::render_mermaid;
use document_ast_rust::vector::NodeKind;

#[test]
fn quadrant_renders_the_reported_fixture_as_editable_geometry() {
    let diagram = render_mermaid(
        "quadrantChart\n title Test\n x-axis Low --> High\n y-axis Low --> High\n A: [0.3, 0.6]",
        65536,
    )
    .unwrap();
    let NodeKind::Group(nodes) = &diagram.scene.nodes[0].kind else {
        panic!("diagram group")
    };
    for expected in ["Test", "Low", "High", "A"] {
        assert!(
            nodes
                .iter()
                .any(|node| matches!(&node.kind, NodeKind::Text(t) if t.text == expected))
        );
        assert!(diagram.svg.contains(expected));
    }
    assert!(
        nodes
            .iter()
            .filter(|node| matches!(node.kind, NodeKind::Path { .. }))
            .count()
            >= 5
    );
}

use mcp_protocol_rust::json::{self, Value};
fn string(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("string")
    };
    String::from_utf16(value).unwrap()
}
fn array(value: &Value) -> &[Value] {
    let Value::Array(value) = value else {
        panic!("array")
    };
    value
}
fn number(value: &Value) -> f64 {
    let Value::Number(value) = value else {
        panic!("number")
    };
    *value
}

#[test]
fn recorded_mermaid_13_labels_and_normalized_point_positions() {
    let fixtures = json::parse(
        include_bytes!("fixtures/quadrant-mermaid13.json"),
        Default::default(),
    )
    .unwrap();
    for fixture in array(fixtures.get("cases").unwrap()) {
        let name = string(fixture.get("name").unwrap());
        let source = string(fixture.get("source").unwrap());
        let output = render_mermaid(&source, 1_000_000);
        if fixture.get("accepted") == Some(&Value::Bool(false)) {
            assert!(output.unwrap_err().contains("E_SYNTAX"), "{name}");
            continue;
        }
        let output = output.unwrap_or_else(|e| panic!("{name}: {e}"));
        let NodeKind::Group(nodes) = &output.scene.nodes[0].kind else {
            panic!("group")
        };
        let mut labels: Vec<_> = nodes
            .iter()
            .filter_map(|node| match &node.kind {
                NodeKind::Text(t) => Some(t.text.clone()),
                _ => None,
            })
            .collect();
        let mut expected: Vec<_> = array(fixture.get("text").unwrap())
            .iter()
            .map(string)
            .collect();
        labels.sort();
        expected.sort();
        assert_eq!(labels, expected, "{name}");
        let paths: Vec<_> = nodes
            .iter()
            .filter(|n| matches!(n.kind, NodeKind::Path { .. }))
            .collect();
        assert_eq!(
            paths.len(),
            5 + array(fixture.get("points").unwrap()).len(),
            "background, four quadrants, and points: {name}"
        );
        let [left, top, half_w, half_h] = paths[2].bounds;
        let (left, top, half_w, half_h) = (left + 0.5, top + 0.5, half_w - 1., half_h - 1.); // upper left quadrant
        let reference_rect = array(&array(fixture.get("quadrants").unwrap())[1]);
        for (point, recorded) in paths[5..]
            .iter()
            .zip(array(fixture.get("points").unwrap()).iter().rev())
        {
            let [x, y, w, h] = point.bounds;
            let actual = [
                ((x + w / 2.) - left) / (half_w * 2.),
                1. - ((y + h / 2.) - top) / (half_h * 2.),
            ];
            let reference = [
                (number(recorded.get("cx").unwrap()) - number(&reference_rect[0]))
                    / (2. * number(&reference_rect[2])),
                1. - (number(recorded.get("cy").unwrap()) - number(&reference_rect[1]))
                    / (2. * number(&reference_rect[3])),
            ];
            for (actual, expected) in actual.into_iter().zip(reference) {
                assert!(
                    (actual - expected).abs() < 1e-9,
                    "{name}: {actual} != {expected}"
                );
            }
        }
    }
}

#[test]
fn quadrant_rejects_invalid_or_active_content_and_enforces_limits() {
    for body in [
        "Bad: [NaN, 0]",
        "Bad: [0.5, infinity]",
        "Bad: [0.5]",
        "Bad: [0.5, 0.5] junk",
        "x-axis --> High",
        "Bad: [0.5, 0.5] radius: 8",
        "classDef red color: #f00",
        "\"<script>bad</script>\": [0, 1]",
    ] {
        assert!(
            render_mermaid(&format!("quadrantChart\n{body}"), 65536).is_err(),
            "{body}"
        );
    }
    let source = format!("quadrantChart\n{}", "A: [0, 1]\n".repeat(65));
    assert!(
        render_mermaid(&source, 65536)
            .unwrap_err()
            .contains("point limit")
    );
    assert!(
        render_mermaid("quadrantChart\nA: [0, 1]", 100)
            .unwrap_err()
            .contains("limit")
    );
    assert!(render_mermaid("quadrantChart", 512).is_err());
}

#[test]
fn quadrant_escapes_labels_and_keeps_boundary_labels_inside_the_scene() {
    let output = render_mermaid(
        "quadrantChart\n\"A & B < C\": [1, 1]\nBottom: [0, 0]",
        65536,
    )
    .unwrap();
    assert!(output.svg.contains("A &amp; B &lt; C"));
    let NodeKind::Group(nodes) = &output.scene.nodes[0].kind else {
        panic!("group")
    };
    for node in nodes {
        let [x, y, w, h] = node.bounds;
        assert!(
            x >= 0.
                && y >= 0.
                && x + w <= output.scene.width / 0.75
                && y + h <= output.scene.height / 0.75
        );
    }
}
