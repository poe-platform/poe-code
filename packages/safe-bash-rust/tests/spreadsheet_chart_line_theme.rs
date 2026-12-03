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
        assert_eq!(attr(path, "stroke-dasharray"), Some("1.333 1.333"));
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
            assert_eq!(attr(line(s), "stroke-dasharray"), Some("3.000 3.000"));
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
