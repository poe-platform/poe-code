use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;
fn attr<'a>(e: &'a Element, key: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}
fn paths(nodes: &[Node], out: &mut Vec<String>) {
    for n in nodes {
        if let Node::Element(e) = n {
            if e.tag == "path" {
                out.push(attr(e, "d").unwrap().to_owned());
            }
            paths(&e.children, out);
        }
    }
}
fn render(kind: &str, settings: &str, values: &[f64]) -> Vec<String> {
    let points: String = values
        .iter()
        .enumerate()
        .map(|(i, v)| format!(r#"<c:pt idx="{i}"><c:v>{v}</c:v></c:pt>"#))
        .collect();
    let source = format!(
        r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:{kind}><c:ser><c:idx val="0"/><c:order val="0"/>{settings}<c:val><c:numLit><c:ptCount val="{}"/>{points}</c:numLit></c:val></c:ser><c:firstSliceAng val="0"/></c:{kind}></c:plotArea></c:chart></c:chartSpace>"#,
        values.len()
    );
    let svg = Spreadsheet::new()
        .render_chart(0, &source, [480., 288.], LIMIT)
        .unwrap();
    let mut result = Vec::new();
    paths(&xml::parse(&svg, None, None).unwrap().nodes, &mut result);
    result
}
fn geometry(path: &str, start: f64) -> ([f64; 2], f64) {
    let (first, arcs) = path.strip_prefix('M').unwrap().split_once('A').unwrap();
    let xy: Vec<f64> = first
        .split_whitespace()
        .map(|n| n.parse().unwrap())
        .collect();
    let radius: f64 = arcs.split_whitespace().next().unwrap().parse().unwrap();
    (
        [xy[0] - radius * start.cos(), xy[1] - radius * start.sin()],
        radius,
    )
}
fn near(a: f64, b: f64) {
    assert!((a - b).abs() < 0.003, "{a} != {b}");
}
#[test]
fn individual_pie_explosion_tracks_the_live_wedge_bisector() {
    for values in [[0.37, 0.63], [0.75, 0.25]] {
        let base = render("pieChart", "", &values);
        let (center, _) = geometry(&base[0], -std::f64::consts::FRAC_PI_2);
        let exploded = render(
            "pieChart",
            r#"<c:dPt><c:idx val="0"/><c:explosion val="28"/></c:dPt>"#,
            &values,
        );
        let (point, radius) = geometry(&exploded[0], -std::f64::consts::FRAC_PI_2);
        let mid = std::f64::consts::PI * (values[0] - 0.5);
        near(point[0], center[0] + radius * 0.28 * mid.cos());
        near(point[1], center[1] + radius * 0.28 * mid.sin());
        let (other, _) = geometry(
            &exploded[1],
            std::f64::consts::TAU * values[0] - std::f64::consts::FRAC_PI_2,
        );
        near(other[0], center[0]);
        near(other[1], center[1]);
        assert!(radius < geometry(&base[0], -std::f64::consts::FRAC_PI_2).1);
    }
}
#[test]
fn point_explosion_overrides_the_series_including_explicit_zero_for_pie_and_doughnut() {
    for kind in ["pieChart", "doughnutChart"] {
        let base = render(kind, "", &[1., 1., 1., 1.]);
        let (center, _) = geometry(&base[0], -std::f64::consts::FRAC_PI_2);
        let output = render(
            kind,
            r#"<c:explosion val="20"/><c:dPt><c:idx val="1"/><c:explosion val="0"/></c:dPt><c:dPt><c:idx val="2"/><c:explosion val="40"/></c:dPt>"#,
            &[1., 1., 1., 1.],
        );
        for (i, path) in output.iter().enumerate() {
            let start = (i as f64 - 1.) * std::f64::consts::FRAC_PI_2;
            let (point, radius) = geometry(path, start);
            let separation = [0.2, 0., 0.4, 0.2][i];
            let mid = start + std::f64::consts::FRAC_PI_4;
            near(point[0], center[0] + radius * separation * mid.cos());
            near(point[1], center[1] + radius * separation * mid.sin());
            assert!(point[0] - radius >= 0. && point[0] + radius <= 480.);
            assert!(point[1] - radius >= 0. && point[1] + radius <= 288.);
        }
    }
}

#[test]
fn full_pies_and_doughnuts_close_their_contours_without_a_radial_stroke() {
    for values in [&[1.][..], &[0., 1.][..], &[1., 0.][..]] {
        for (kind, contours) in [("pieChart", 1), ("doughnutChart", 2)] {
            let paths = render(kind, "", values);
            assert_eq!(paths.len(), 1);
            assert!(
                !paths[0].contains('L'),
                "A full circle must not stroke a radius: {}",
                paths[0]
            );
            assert_eq!(paths[0].matches('M').count(), contours);
            assert_eq!(paths[0].matches('Z').count(), contours);
        }
    }
    // A partial wedge still needs its two radial edges.
    assert!(
        render("pieChart", "", &[1., 1.])
            .iter()
            .all(|p| p.contains('L'))
    );
}
