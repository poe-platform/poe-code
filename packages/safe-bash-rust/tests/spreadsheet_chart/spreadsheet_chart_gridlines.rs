use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 64 * 1024 * 1024;
fn attr<'a>(e: &'a Element, name: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.as_str())
}
fn grids(nodes: &[Node], out: &mut Vec<Element>) {
    for node in nodes {
        if let Node::Element(e) = node {
            if e.tag == "path" && attr(e, "d").is_some_and(|d| d.ends_with("h406.000")) {
                out.push(e.clone());
            }
            grids(&e.children, out);
        }
    }
}
// Reduced from PhpSpreadsheet samples/templates/32readwriteLineChart4.xlsx:
// its major gridline authors arrowheads but leaves paint and width automatic.
#[test]
fn major_gridlines_inherit_paint_without_losing_authored_line_properties() {
    for (line, paint, width, dash, cap) in [
        (
            r#"<a:headEnd type="triangle"/>"#,
            "var(--chart-line)",
            "1.000",
            "",
            "butt",
        ),
        (
            r#"<a:prstDash val="sysDot"/>"#,
            "var(--chart-line)",
            "2.000",
            "0.000 4.000",
            "round",
        ),
        (
            r#"<a:solidFill><a:srgbClr val="7030A0"><a:alpha val="40000"/></a:srgbClr></a:solidFill>"#,
            "#7030A0",
            "2.000",
            "",
            "round",
        ),
        ("<a:noFill/>", "none", "0.000", "", "butt"),
    ] {
        let attrs = if width == "2.000" {
            r#" w="19050" cap="rnd""#
        } else {
            ""
        };
        let source = format!(
            r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:plotArea>
<c:lineChart><c:ser><c:idx val="0"/><c:order val="0"/><c:val><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt></c:numLit></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:lineChart>
<c:catAx><c:axId val="1"/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx>
<c:valAx><c:axId val="2"/><c:scaling><c:min val="0"/><c:max val="2"/></c:scaling><c:axPos val="l"/><c:majorUnit val="1"/><c:majorGridlines><c:spPr><a:ln{attrs}>{line}</a:ln></c:spPr></c:majorGridlines><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:crossAx val="1"/></c:valAx>
</c:plotArea></c:chart></c:chartSpace>"#
        );
        let book = Spreadsheet::new();
        let before = book.to_json();
        let svg = book.render_chart(0, &source, [480., 288.], LIMIT).unwrap();
        let mut paths = Vec::new();
        grids(&xml::parse(&svg, None, None).unwrap().nodes, &mut paths);
        assert_eq!(paths.len(), 2, "{svg}");
        for path in paths {
            assert_eq!(attr(&path, "stroke"), Some(paint), "{line}");
            if paint == "none" {
                continue;
            }
            assert_eq!(attr(&path, "stroke-width"), Some(width), "{line}");
            assert_eq!(attr(&path, "stroke-dasharray"), Some(dash), "{line}");
            assert_eq!(attr(&path, "stroke-linecap"), Some(cap), "{line}");
            if paint == "#7030A0" {
                assert_eq!(attr(&path, "stroke-opacity"), Some("0.400000"));
            }
        }
        assert_eq!(book.to_json(), before);
    }
}

fn grid_chart(category: &str, value: &str, bar: bool, reversed: bool) -> String {
    let (kind, direction, xpos, ypos) = if bar {
        ("barChart", r#"<c:barDir val="bar"/>"#, "l", "b")
    } else {
        ("lineChart", "", "b", "l")
    };
    let orientation = if reversed { "maxMin" } else { "minMax" };
    format!(
        r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:plotArea>
<c:{kind}>{direction}<c:ser><c:idx val="0"/><c:order val="0"/><c:val><c:numLit><c:ptCount val="4"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt><c:pt idx="2"><c:v>3</c:v></c:pt><c:pt idx="3"><c:v>4</c:v></c:pt></c:numLit></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:{kind}>
<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="{orientation}"/></c:scaling><c:axPos val="{xpos}"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="none"/><c:crossAx val="2"/>{category}</c:catAx>
<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="{orientation}"/><c:min val="0"/><c:max val="4"/></c:scaling><c:axPos val="{ypos}"/><c:majorUnit val="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="none"/><c:crossAx val="1"/><c:crossBetween val="between"/>{value}</c:valAx>
</c:plotArea></c:chart></c:chartSpace>"#
    )
}
fn painted_paths(svg: &str, paint: &str) -> Vec<Element> {
    fn walk(nodes: &[Node], paint: &str, out: &mut Vec<Element>) {
        for node in nodes {
            if let Node::Element(e) = node {
                if e.tag == "path" && attr(e, "stroke") == Some(paint) {
                    out.push(e.clone());
                }
                walk(&e.children, paint, out);
            }
        }
    }
    let mut out = Vec::new();
    walk(&xml::parse(svg, None, None).unwrap().nodes, paint, &mut out);
    out
}
const CATEGORY_GRID: &str = r#"<c:majorGridlines><c:spPr><a:ln><a:solidFill><a:srgbClr val="7030A0"/></a:solidFill></a:ln></c:spPr></c:majorGridlines><c:minorGridlines><c:spPr><a:ln><a:solidFill><a:srgbClr val="123456"/></a:solidFill></a:ln></c:spPr></c:minorGridlines>"#;
const MINOR_GRID: &str = r#"<c:minorGridlines><c:spPr><a:ln cap="rnd"><a:solidFill><a:srgbClr val="FFC000"/></a:solidFill><a:prstDash val="sysDot"/></a:ln></c:spPr></c:minorGridlines>"#;
#[test]
fn major_grids_do_not_overpaint_the_crossing_axis() {
    // Excel's chart_crossing02 omits the grid at the interior category axis;
    // chart_crossing03 omits the top grid when the axis crosses at maximum.
    // chart_gridlines05/06 omit both grids coinciding with the visible axes.
    for bar in [false, true] {
        for reversed in [false, true] {
            for crossing in [r#"<c:crosses val="min"/>"#, r#"<c:crosses val="max"/>"#,
                             r#"<c:crossesAt val="2"/>"#] {
                let category = format!(r#"{CATEGORY_GRID}{crossing}<c:spPr><a:ln><a:solidFill><a:srgbClr val="112233"/></a:solidFill></a:ln></c:spPr>"#);
                let value = format!(r#"{crossing}<c:majorGridlines><c:spPr><a:ln><a:solidFill><a:srgbClr val="334455"/></a:solidFill><a:headEnd type="triangle"/></a:ln></c:spPr></c:majorGridlines><c:spPr><a:ln><a:solidFill><a:srgbClr val="556677"/></a:solidFill></a:ln></c:spPr>"#);
                let source = grid_chart(&category, &value, bar, reversed);
                let svg = Spreadsheet::new().render_chart(0, &source, [480., 288.], LIMIT).unwrap();
                for (grid_paint, axis_paint) in [("#334455", "#112233"), ("#7030A0", "#556677")] {
                    let grids = painted_paths(&svg, grid_paint);
                    let axes = painted_paths(&svg, axis_paint);
                    assert_eq!(axes.len(), 1);
                    let mut fraction = if crossing.contains("min") { 0. } else if crossing.contains("max") { 1. }
                        else if grid_paint == "#334455" { 0.5 } else { 0.25 };
                    if reversed { fraction = 1. - fraction; }
                    let expected_axis = if (grid_paint == "#334455") != bar {
                        format!("M56.000 {:.3}l406.000 0.000", 12. + (1. - fraction) * 236.)
                    } else { format!("M{:.3} 12.000l0.000 236.000", 56. + fraction * 406.) };
                    assert_eq!(attr(&axes[0], "d"), Some(expected_axis.as_str()), "axis must follow its cross-axis coordinates");
                    assert_eq!(grids.len(), 4, "bar={bar}, reversed={reversed}, crossing={crossing}, paint={grid_paint}");
                    let axis_start = attr(&axes[0], "d").unwrap().split('l').next().unwrap();
                    assert!(grids.iter().all(|grid| attr(grid, "d").unwrap().split(['h', 'v']).next().unwrap() != axis_start), "grid must not cover the axis or add arrowheads to it");
                }
            }
        }
    }
}

#[test]
fn hidden_or_unpainted_crossing_axes_keep_the_major_gridline() {
    // Excel chart_axis36/39 keep the zero grid for a noFill axis;
    // chart_axis49 keeps it for a deleted category axis as well.
    for hidden in [r#"<c:delete val="1"/>"#, r#"<c:spPr><a:ln><a:noFill/></a:ln></c:spPr>"#] {
        for bar in [false, true] {
            let source = grid_chart(&format!("{CATEGORY_GRID}{hidden}"),
                &format!(r#"{hidden}<c:majorGridlines><c:spPr><a:ln><a:solidFill><a:srgbClr val="334455"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>"#), bar, false);
            let svg = Spreadsheet::new().render_chart(0, &source, [480., 288.], LIMIT).unwrap();
            assert_eq!(painted_paths(&svg, "#334455").len(), 5);
            assert_eq!(painted_paths(&svg, "#7030A0").len(), 5);
        }
    }
}

#[test]
fn category_grids_follow_boundaries_independently_of_hidden_ticks_and_labels() {
    for bar in [false, true] {
        for reversed in [false, true] {
            for hidden in [false, true] {
                let hidden = if hidden { "<c:delete val=\"1\"/>" } else { "" };
                let source = grid_chart(
                    &format!("{CATEGORY_GRID}{hidden}<c:tickMarkSkip val=\"3\"/>"),
                    "",
                    bar,
                    reversed,
                );
                let svg = Spreadsheet::new()
                    .render_chart(0, &source, [480., 288.], LIMIT)
                    .unwrap();
                let major = painted_paths(&svg, "#7030A0");
                let minor = painted_paths(&svg, "#123456");
                assert_eq!(major.len(), 4);
                assert_eq!(minor.len(), 4);
                for (paths, offset) in [(&major, 0.), (&minor, 0.5)] {
                    for (i, p) in paths.iter().enumerate() {
                        let first = if offset == 0. && !reversed { 1. } else { 0. };
                        let fraction = (i as f64 + first + offset) / 4.;
                        let fraction = if reversed ^ bar {
                            1. - fraction
                        } else {
                            fraction
                        };
                        let expected = if bar {
                            format!("M56.000 {:.3}h406.000", 12. + fraction * 236.)
                        } else {
                            format!("M{:.3} 12.000v236.000", 56. + fraction * 406.)
                        };
                        assert_eq!(attr(p, "d"), Some(expected.as_str()));
                    }
                }
            }
        }
    }
}
#[test]
fn minor_value_grids_use_the_minor_unit_even_when_ticks_and_axis_are_hidden() {
    for hidden in ["", "<c:delete val=\"1\"/>"] {
        for bar in [false, true] {
            let source = grid_chart(
                "",
                &format!("{MINOR_GRID}{hidden}<c:minorUnit val=\"0.25\"/>"),
                bar,
                false,
            );
            let svg = Spreadsheet::new()
                .render_chart(0, &source, [480., 288.], LIMIT)
                .unwrap();
            let paths = painted_paths(&svg, "#FFC000");
            assert_eq!(paths.len(), 12);
            for (p, value) in paths
                .iter()
                .zip((1..16).filter(|i| i % 4 != 0).map(|i| i as f64 / 4.))
            {
                let expected = if bar {
                    format!("M{:.3} 12.000v236.000", 56. + value / 4. * 406.)
                } else {
                    format!("M56.000 {:.3}h406.000", 12. + (1. - value / 4.) * 236.)
                };
                assert_eq!(attr(p, "d"), Some(expected.as_str()));
                assert_eq!(attr(p, "stroke-linecap"), Some("round"));
                assert_eq!(attr(p, "stroke-dasharray"), Some("0.000 2.000"));
            }
        }
    }
    let source = grid_chart("", MINOR_GRID, false, false);
    assert_eq!(
        painted_paths(
            &Spreadsheet::new()
                .render_chart(0, &source, [480., 288.], LIMIT)
                .unwrap(),
            "#FFC000"
        )
        .len(),
        16
    );
    let source = source.replace(
        "</c:valAx>",
        "<c:minorUnit val=\"0.000000000001\"/></c:valAx>",
    );
    assert!(
        Spreadsheet::new()
            .render_chart(0, &source, [480., 288.], LIMIT)
            .is_err()
    );
}

#[test]
fn shared_axes_draw_each_grid_once_and_no_fill_keeps_it_invisible() {
    let source = grid_chart(CATEGORY_GRID, MINOR_GRID, false, false);
    let start = source.find("<c:lineChart>").unwrap();
    let end = source.find("</c:lineChart>").unwrap() + "</c:lineChart>".len();
    let combined = format!(
        "{}{}{}",
        &source[..end],
        &source[start..end],
        &source[end..]
    );
    let svg = Spreadsheet::new()
        .render_chart(0, &combined, [480., 288.], LIMIT)
        .unwrap();
    assert_eq!(painted_paths(&svg, "#7030A0").len(), 4);
    assert_eq!(painted_paths(&svg, "#123456").len(), 4);
    assert_eq!(painted_paths(&svg, "#FFC000").len(), 16);
    let hidden = source.replace(
        "<a:solidFill><a:srgbClr val=\"FFC000\"/></a:solidFill>",
        "<a:noFill/>",
    );
    assert!(
        painted_paths(
            &Spreadsheet::new()
                .render_chart(0, &hidden, [480., 288.], LIMIT)
                .unwrap(),
            "#FFC000"
        )
        .is_empty()
    );
}
#[test]
fn logarithmic_minor_grids_and_scatter_x_grids_follow_numeric_intervals() {
    let source = grid_chart("", MINOR_GRID, false, false).replace(
        "<c:min val=\"0\"/><c:max val=\"4\"/>",
        "<c:logBase val=\"10\"/><c:min val=\"1\"/><c:max val=\"100\"/>",
    );
    let svg = Spreadsheet::new()
        .render_chart(0, &source, [480., 288.], LIMIT)
        .unwrap();
    let paths = painted_paths(&svg, "#FFC000");
    assert_eq!(paths.len(), 16);
    for (p, value) in paths.iter().zip(
        [1., 10.]
            .into_iter()
            .flat_map(|base| (2..10).map(move |i| base * i as f64)),
    ) {
        let expected = format!(
            "M56.000 {:.3}h406.000",
            12. + (1. - value.log10() / 2.) * 236.
        );
        assert_eq!(attr(p, "d"), Some(expected.as_str()));
    }
    let source = grid_chart(
        &format!("{CATEGORY_GRID}<c:majorUnit val=\"1\"/>"),
        "",
        false,
        false,
    )
    .replace("lineChart", "scatterChart")
    .replace("catAx", "valAx")
    .replace("<c:val>", "<c:yVal>")
    .replace("</c:val>", "</c:yVal>")
    .replacen(
        "</c:scaling>",
        "<c:min val=\"0\"/><c:max val=\"4\"/></c:scaling>",
        1,
    );
    let svg = Spreadsheet::new()
        .render_chart(0, &source, [480., 288.], LIMIT)
        .unwrap();
    assert_eq!(painted_paths(&svg, "#7030A0").len(), 4);
    let paths = painted_paths(&svg, "#123456");
    assert_eq!(paths.len(), 16);
    for (p, i) in paths.iter().zip((1..20).filter(|i| i % 5 != 0)) {
        let expected = format!("M{:.3} 12.000v236.000", 56. + i as f64 / 20. * 406.);
        assert_eq!(attr(p, "d"), Some(expected.as_str()));
    }
}

fn elements(svg: &str, tag: &str) -> Vec<Element> {
    fn walk(nodes: &[Node], tag: &str, out: &mut Vec<Element>) {
        for node in nodes {
            if let Node::Element(e) = node {
                if e.tag == tag {
                    out.push(e.clone());
                }
                walk(&e.children, tag, out);
            }
        }
    }
    let mut out = Vec::new();
    walk(&xml::parse(svg, None, None).unwrap().nodes, tag, &mut out);
    out
}

#[test]
fn gridline_arrows_follow_both_endpoints_and_preserve_paint() {
    for bar in [false, true] {
        for (paint, expected, alpha) in [
            ("", "var(--chart-line)", "1.000000"),
            (
                r#"<a:solidFill><a:srgbClr val="7030A0"><a:alpha val="40000"/></a:srgbClr></a:solidFill>"#,
                "#7030A0",
                "0.400000",
            ),
        ] {
            let grids = format!(
                r#"<c:majorGridlines><c:spPr><a:ln>{paint}<a:headEnd type="triangle"/><a:tailEnd type="triangle"/></a:ln></c:spPr></c:majorGridlines>"#
            );
            let source = grid_chart("", &grids, bar, false).replace(
                r#"<c:tickLblPos val="none"/>"#,
                r#"<c:tickLblPos val="nextTo"/>"#,
            );
            let book = Spreadsheet::new();
            let before = book.to_json();
            let svg = book.render_chart(0, &source, [480., 288.], LIMIT).unwrap();
            let markers = elements(&svg, "marker");
            assert_eq!(markers.len(), 2, "{svg}");
            let mut marked = 0;
            for path in elements(&svg, "path") {
                let Some(start) = attr(&path, "marker-start") else {
                    continue;
                };
                marked += 1;
                assert_eq!(attr(&path, "stroke"), Some(expected));
                assert_eq!(attr(&path, "stroke-opacity"), Some(alpha));
                for (reference, marker, geometry) in [
                    (
                        start,
                        &markers[0],
                        "M8.000000 -4.000000L0.000000 0.000000L8.000000 4.000000Z",
                    ),
                    (
                        attr(&path, "marker-end").unwrap(),
                        &markers[1],
                        "M-8.000000 4.000000L0.000000 0.000000L-8.000000 -4.000000Z",
                    ),
                ] {
                    assert_eq!(reference, format!("url(#{})", attr(marker, "id").unwrap()));
                    assert_eq!(attr(marker, "orient"), Some("auto"));
                    assert_eq!(attr(marker, "markerUnits"), Some("userSpaceOnUse"));
                    assert_eq!(attr(marker, "overflow"), Some("visible"));
                    assert_eq!(attr(marker, "refX"), Some("0"));
                    assert_eq!(attr(marker, "refY"), Some("0"));
                    let Node::Element(arrow) = &marker.children[0] else {
                        panic!()
                    };
                    assert_eq!(attr(arrow, "d"), Some(geometry));
                    assert_eq!(attr(arrow, "fill"), Some(expected));
                    assert_eq!(attr(arrow, "fill-opacity"), Some(alpha));
                    assert_eq!(attr(arrow, "stroke"), Some("none"));
                }
            }
            assert_eq!(marked, 4);
            assert_eq!(book.to_json(), before);
        }
    }
}

#[test]
fn gridline_arrows_respect_open_shapes_sizes_and_invisible_lines() {
    for (line, count) in [
        (r#"<a:headEnd w="lg" len="sm"/><a:tailEnd type="none"/>"#, 0),
        (r#"<a:noFill/><a:headEnd type="triangle"/>"#, 0),
        (r#"<a:headEnd type="arrow" w="lg" len="sm"/>"#, 1),
    ] {
        let grids = format!(
            r#"<c:majorGridlines><c:spPr><a:ln cap="rnd"><a:prstDash val="sysDot"/>{line}</a:ln></c:spPr></c:majorGridlines>"#
        );
        let svg = Spreadsheet::new()
            .render_chart(
                0,
                &grid_chart("", &grids, false, false).replace(
                    r#"<c:tickLblPos val="none"/>"#,
                    r#"<c:tickLblPos val="nextTo"/>"#,
                ),
                [480., 288.],
                LIMIT,
            )
            .unwrap();
        let markers = elements(&svg, "marker");
        assert_eq!(markers.len(), count);
        if count == 1 {
            let Node::Element(arrow) = &markers[0].children[0] else {
                panic!()
            };
            assert_eq!(
                attr(arrow, "d"),
                Some("M5.333333 -6.666667L0.000000 0.000000L5.333333 6.666667")
            );
            assert_eq!(attr(arrow, "fill"), Some("none"));
            assert_eq!(attr(arrow, "stroke"), Some("var(--chart-line)"));
            assert_eq!(attr(arrow, "stroke-width"), Some("1.000"));
            assert_eq!(attr(arrow, "stroke-linecap"), Some("round"));
            assert_eq!(attr(arrow, "stroke-dasharray"), None);
        } else {
            assert!(!svg.contains("marker-start=") && !svg.contains("marker-end="));
        }
    }
}
