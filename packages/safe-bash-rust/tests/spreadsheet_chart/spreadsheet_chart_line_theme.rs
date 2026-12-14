use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 64 * 1024 * 1024;
const THEME: &str = r#"<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="Office"><a:accent1><a:srgbClr val="4F81BD"/></a:accent1><a:accent2><a:srgbClr val="C0504D"/></a:accent2></a:clrScheme><a:fmtScheme name="Office"><a:lnStyleLst><a:ln w="9525" cap="flat"><a:solidFill><a:schemeClr val="phClr"><a:shade val="95000"/><a:satMod val="105000"/></a:schemeClr></a:solidFill><a:prstDash val="solid"/></a:ln></a:lnStyleLst></a:fmtScheme></a:themeElements></a:theme>"#;
fn source(style: u32, line: &str) -> String {
    let mut series = String::new();
    for i in 0..2 {
        series.push_str(&format!(r#"<c:ser><c:idx val="{i}"/><c:order val="{i}"/><c:spPr>{line}</c:spPr><c:val><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>3</c:v></c:pt><c:pt idx="2"><c:v>2</c:v></c:pt></c:numLit></c:val></c:ser>"#));
    }
    format!(
        r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:style val="{style}"/><c:chart><c:plotArea><c:lineChart>{series}<c:marker val="1"/></c:lineChart></c:plotArea><c:legend><c:legendPos val="r"/></c:legend></c:chart></c:chartSpace>"#
    )
}
fn attr<'a>(e: &'a Element, key: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}
fn elements<'a>(nodes: &'a [Node], key: &str, result: &mut Vec<&'a Element>) {
    for node in nodes {
        if let Node::Element(e) = node {
            if attr(e, key).is_some() {
                result.push(e);
            }
            elements(&e.children, key, result);
        }
    }
}
fn render(theme: &str, xml: &str) -> Vec<Node> {
    let mut book = Spreadsheet::new();
    book.options.theme = Some(theme.into());
    let before = book.to_json();
    let svg = book.render_chart(0, xml, [480., 288.], LIMIT).unwrap();
    assert_eq!(book.to_json(), before);
    xml::parse(&svg, None, None).unwrap().nodes
}
fn line(series: &Element) -> &Element {
    series
        .children
        .iter()
        .find_map(|n| match n {
            Node::Element(e) if e.tag == "path" => Some(e),
            _ => None,
        })
        .unwrap()
}

#[test]
fn themed_automatic_series_lines_keep_marker_fills_and_use_the_transformed_border_color() {
    // These exact paints and 3px lines were observed in Excel Online for
    // PhpSpreadsheet 32readwriteLineChart4.xlsx (style2 / c14:style102).
    let nodes = render(THEME, &source(2, ""));
    let mut series = Vec::new();
    elements(&nodes, "data-series", &mut series);
    assert_eq!(series.len(), 2);
    let svg = nodes
        .iter()
        .find_map(|n| {
            if let Node::Element(e) = n {
                Some(e)
            } else {
                None
            }
        })
        .unwrap();
    let svg = svg.children.iter().find_map(|n| match n {
        Node::Element(e) if attr(e, "data-legend-layout").is_some() => Some(e), _ => None,
    }).unwrap();
    let keys: Vec<_> = svg
        .children
        .iter()
        .filter_map(|n| match n {
            Node::Element(e) if e.tag == "path" && attr(e, "stroke-width") == Some("3.000") => {
                Some(e)
            }
            _ => None,
        })
        .collect();
    assert_eq!(keys.len(), 2);
    assert_eq!(attr(keys[0], "stroke"), Some("#4A7EBB"));
    assert_eq!(attr(keys[1], "stroke"), Some("#BE4B48"));
    let mut all_markers = Vec::new();
    elements(&nodes, "data-marker", &mut all_markers);
    assert_eq!(all_markers.len(), 8); // Six data markers and two legend markers.

    for (s, (paint, fill)) in series
        .iter()
        .zip([("#4A7EBB", "#4F81BD"), ("#BE4B48", "#C0504D")])
    {
        assert_eq!(attr(line(s), "stroke"), Some(paint));
        assert_eq!(attr(line(s), "stroke-width"), Some("3.000"));
        let mut markers = Vec::new();
        elements(&s.children, "data-marker", &mut markers);
        assert_eq!(markers.len(), 3);
        for marker in markers {
            let paths: Vec<_> = marker
                .children
                .iter()
                .filter_map(|n| match n {
                    Node::Element(e) if e.tag == "path" => Some(e),
                    _ => None,
                })
                .collect();
            assert_eq!(attr(paths[0], "fill"), Some(fill));
            assert_eq!(attr(paths[1], "stroke"), Some(paint));
            assert_eq!(attr(paths[1], "stroke-width"), Some("1.000"));
            assert_eq!(attr(paths[1], "stroke-linejoin"), Some("round"));
        }
    }
}

#[test]
fn authored_line_properties_override_the_theme_without_recoloring_automatic_markers() {
    let authored = r#"<a:ln w="12700" cap="rnd"><a:solidFill><a:srgbClr val="10253F"><a:alpha val="50000"/></a:srgbClr></a:solidFill><a:prstDash val="sysDot"/></a:ln>"#;
    let nodes = render(THEME, &source(2, authored));
    let mut series = Vec::new();
    elements(&nodes, "data-series", &mut series);
    for (s, (fill, border)) in series
        .iter()
        .zip([("#4F81BD", "#4A7EBB"), ("#C0504D", "#BE4B48")])
    {
        let path = line(s);
        assert_eq!(attr(path, "stroke"), Some("#10253F"));
        assert_eq!(attr(path, "stroke-opacity"), Some("0.500000"));
        assert_eq!(attr(path, "stroke-width"), Some("1.333"));
        assert_eq!(attr(path, "stroke-linecap"), Some("round"));
        assert_eq!(attr(path, "stroke-dasharray"), Some("0.000 2.667"));
        let mut markers = Vec::new();
        elements(&s.children, "data-marker", &mut markers);
        assert_eq!(markers.len(), 3);
        for marker in markers {
            let paths: Vec<_> = marker
                .children
                .iter()
                .filter_map(|n| match n {
                    Node::Element(e) if e.tag == "path" => Some(e),
                    _ => None,
                })
                .collect();
            assert_eq!(attr(paths[0], "fill"), Some(fill));
            assert_eq!(attr(paths[1], "stroke"), Some(border));
        }
    }
    let nodes = render(THEME, &source(2, "<a:ln><a:noFill/></a:ln>"));
    let mut series = Vec::new();
    elements(&nodes, "data-series", &mut series);
    for s in series {
        assert_eq!(attr(line(s), "stroke"), Some("none"));
        let mut markers = Vec::new();
        elements(&s.children, "data-marker", &mut markers);
        assert_eq!(markers.len(), 3);
    }
}

#[test]
fn automatic_width_uses_the_theme_and_the_chart_style_multiplier() {
    for (style, width) in [
        (2, "6.000"),
        (10, "10.000"),
        (18, "10.000"),
        (26, "14.000"),
        (34, "10.000"),
        (42, "10.000"),
    ] {
        let nodes = render(&THEME.replace("9525", "19050"), &source(style, ""));
        let mut series = Vec::new();
        elements(&nodes, "data-series", &mut series);
        for s in series {
            assert_eq!(attr(line(s), "stroke-width"), Some(width));
        }
    }
}

#[test]
fn partial_overrides_inherit_theme_paint_and_width_for_scatter_and_line() {
    for scatter in [false, true] {
        let mut chart = source(2, r#"<a:ln cap="rnd"><a:prstDash val="sysDot"/></a:ln>"#);
        if scatter {
            chart = chart
                .replace("lineChart", "scatterChart")
                .replace("c:val>", "c:yVal>");
        }
        let nodes = render(THEME, &chart);
        let mut series = Vec::new();
        elements(&nodes, "data-series", &mut series);
        for (s, paint) in series.iter().zip(["#4A7EBB", "#BE4B48"]) {
            assert_eq!(attr(line(s), "stroke"), Some(paint));
            assert_eq!(attr(line(s), "stroke-width"), Some("3.000"));
            assert_eq!(attr(line(s), "stroke-linecap"), Some("round"));
            assert_eq!(attr(line(s), "stroke-dasharray"), Some("0.000 6.000"));
        }
    }
}

#[test]
fn missing_line_matrix_retains_the_existing_width() {
    let theme =
        THEME.split("<a:fmtScheme").next().unwrap().to_owned() + "</a:themeElements></a:theme>";
    let nodes = render(&theme, &source(2, ""));
    let mut series = Vec::new();
    elements(&nodes, "data-series", &mut series);
    assert_eq!(series.len(), 2);
    for (s, paint) in series.iter().zip(["#4F81BD", "#C0504D"]) {
        assert_eq!(attr(line(s), "stroke"), Some(paint));
        assert_eq!(attr(line(s), "stroke-width"), Some("2.000"));
    }
}

#[test]
fn authored_marker_outlines_override_series_point_and_legend_defaults() {
    let marker = r#"<c:marker><c:symbol val="square"/><c:spPr><a:ln w="38100" cap="rnd"><a:solidFill><a:srgbClr val="008800"/></a:solidFill><a:prstDash val="sysDot"/></a:ln></c:spPr></c:marker>"#;
    let point = r#"<c:dPt><c:idx val="1"/><c:marker><c:spPr><a:ln w="12700"><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill></a:ln></c:spPr></c:marker></c:dPt>"#;
    let nodes = render(
        THEME,
        &source(2, "").replace("<c:val>", &format!("{marker}{point}<c:val>")),
    );
    let mut series = Vec::new();
    elements(&nodes, "data-series", &mut series);
    for s in series {
        let mut markers = Vec::new();
        elements(&s.children, "data-marker", &mut markers);
        assert_eq!(markers.len(), 3);
        for (i, marker) in markers.into_iter().enumerate() {
            let paths: Vec<_> = marker
                .children
                .iter()
                .filter_map(|n| match n {
                    Node::Element(e) if e.tag == "path" => Some(e),
                    _ => None,
                })
                .collect();
            let outline = paths[1];
            assert_eq!(
                attr(outline, "stroke-width"),
                Some(if i == 1 { "1.333" } else { "4.000" })
            );
            assert_eq!(
                attr(outline, "stroke"),
                Some(if i == 1 { "#0000FF" } else { "#008800" })
            );
            assert_eq!(attr(outline, "stroke-linecap"), Some("round"));
            assert_eq!(
                attr(outline, "stroke-dasharray"),
                Some(if i == 1 { "0.000 2.667" } else { "0.000 8.000" })
            );
        }
    }
    let svg = nodes
        .iter()
        .find_map(|n| match n {
            Node::Element(e) => Some(e),
            _ => None,
        })
        .unwrap();
    let svg = svg.children.iter().find_map(|n| match n {
        Node::Element(e) if attr(e, "data-legend-layout").is_some() => Some(e), _ => None,
    }).unwrap();
    let keys: Vec<_> = svg
        .children
        .iter()
        .filter_map(|n| match n {
            Node::Element(e) if attr(e, "data-marker").is_some() => Some(e),
            _ => None,
        })
        .collect();
    assert_eq!(keys.len(), 2);
    for marker in keys {
        let paths: Vec<_> = marker
            .children
            .iter()
            .filter_map(|n| match n {
                Node::Element(e) if e.tag == "path" => Some(e),
                _ => None,
            })
            .collect();
        assert_eq!(attr(paths[1], "stroke-width"), Some("4.000"));
        assert_eq!(attr(paths[1], "stroke"), Some("#008800"));
    }
}

#[test]
fn hidden_marker_borders_leave_fills_and_authored_widths_are_validated() {
    let marker = r#"<c:marker><c:symbol val="square"/><c:spPr><a:ln w="38100"><a:noFill/></a:ln></c:spPr></c:marker>"#;
    let nodes = render(
        THEME,
        &source(2, "").replace("<c:val>", &format!("{marker}<c:val>")),
    );
    let mut markers = Vec::new();
    elements(&nodes, "data-marker", &mut markers);
    assert_eq!(markers.len(), 8);
    for marker in markers {
        let paths: Vec<_> = marker
            .children
            .iter()
            .filter_map(|n| match n {
                Node::Element(e) if e.tag == "path" => Some(e),
                _ => None,
            })
            .collect();
        assert_ne!(attr(paths[0], "fill"), Some("none"));
        assert_eq!(attr(paths[1], "stroke"), Some("none"));
    }
    for width in ["-1", "NaN", "1e30"] {
        let mut book = Spreadsheet::new();
        book.options.theme = Some(THEME.into());
        let before = book.to_json();
        let marker = format!(
            r#"<c:marker><c:symbol val="square"/><c:spPr><a:ln w="{width}"/></c:spPr></c:marker>"#
        );
        assert!(book
            .render_chart(
                0,
                &source(2, "").replace("<c:val>", &format!("{marker}<c:val>")),
                [480., 288.],
                LIMIT
            )
            .is_err());
        assert_eq!(book.to_json(), before);
    }
}

#[test]
fn gradient_marker_borders_span_each_data_point_and_legend_key() {
    let marker = r#"<c:marker><c:symbol val="square"/><c:size val="12"/><c:spPr><a:ln w="19050"><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill></a:ln></c:spPr></c:marker>"#;
    let point = r#"<c:dPt><c:idx val="1"/><c:marker><c:size val="9"/></c:marker></c:dPt>"#;
    let nodes = render(
        THEME,
        &source(2, "").replace("<c:val>", &format!("{marker}{point}<c:val>")),
    );
    let mut markers = Vec::new();
    elements(&nodes, "data-marker", &mut markers);
    assert_eq!(markers.len(), 8);
    let mut ids = std::collections::BTreeSet::new();
    for marker in markers {
        let mut gradients = Vec::new();
        elements(&marker.children, "gradientUnits", &mut gradients);
        assert_eq!(gradients.len(), 1);
        let gradient = gradients[0];
        let id = attr(gradient, "id").unwrap();
        assert!(ids.insert(id));
        assert_eq!(attr(gradient, "gradientUnits"), Some("userSpaceOnUse"));
        let paths: Vec<_> = marker
            .children
            .iter()
            .filter_map(|n| match n {
                Node::Element(e) if e.tag == "path" => Some(e),
                _ => None,
            })
            .collect();
        assert_eq!(attr(paths[1], "stroke").unwrap(), format!("url(#{id})"));
        let coordinates: Vec<f64> = attr(paths[1], "d")
            .unwrap()
            .split(|c: char| c.is_ascii_alphabetic() || c.is_ascii_whitespace())
            .filter(|s| !s.is_empty())
            .map(|s| s.parse().unwrap())
            .collect();
        let left = coordinates
            .as_chunks::<2>()
            .0
            .iter()
            .map(|p| p[0])
            .fold(f64::INFINITY, f64::min);
        let right = coordinates
            .as_chunks::<2>()
            .0
            .iter()
            .map(|p| p[0])
            .fold(f64::NEG_INFINITY, f64::max);
        let top = coordinates
            .as_chunks::<2>()
            .0
            .iter()
            .map(|p| p[1])
            .fold(f64::INFINITY, f64::min);
        let bottom = coordinates
            .as_chunks::<2>()
            .0
            .iter()
            .map(|p| p[1])
            .fold(f64::NEG_INFINITY, f64::max);
        for (key, expected) in [
            ("x1", left),
            ("x2", right),
            ("y1", (top + bottom) / 2.),
            ("y2", (top + bottom) / 2.),
        ] {
            let actual: f64 = attr(gradient, key).unwrap().parse().unwrap();
            assert!(
                (actual - expected).abs() < 0.001,
                "{id} {key}: {actual} vs {expected}"
            );
        }
    }
}
