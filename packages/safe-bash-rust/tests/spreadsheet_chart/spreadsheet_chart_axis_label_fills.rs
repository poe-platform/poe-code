use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 64 * 1024 * 1024;
const THEME: &str = r#"<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="test"><a:accent1><a:srgbClr val="4F81BD"/></a:accent1></a:clrScheme></a:themeElements></a:theme>"#;
fn source(category: &str, value: &str) -> String {
    format!(
        r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:cat><c:strLit><c:ptCount val="3"/><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B B</c:v></c:pt><c:pt idx="2"><c:v>CCC</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt><c:pt idx="2"><c:v>1</c:v></c:pt></c:numLit></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:lineChart><c:catAx><c:axId val="1"/><c:axPos val="b"/><c:spPr>{category}</c:spPr><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:min val="0"/><c:max val="2"/></c:scaling><c:majorUnit val="1"/><c:axPos val="l"/><c:spPr>{value}</c:spPr><c:crossAx val="1"/></c:valAx></c:plotArea></c:chart></c:chartSpace>"#
    )
}
fn attr<'a>(e: &'a Element, key: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}
fn render(chart: &str) -> Vec<Element> {
    let mut book = Spreadsheet::new();
    book.options.theme = Some(THEME.into());
    let before = book.to_json();
    let svg = book.render_chart(0, chart, [480., 288.], LIMIT).unwrap();
    assert_eq!(book.to_json(), before);
    let doc = xml::parse(&svg, None, None).unwrap();
    let Node::Element(root) = &doc.nodes[0] else {
        panic!("SVG root")
    };
    root.children
        .iter()
        .filter_map(|n| match n {
            Node::Element(e) => Some(e.clone()),
            _ => None,
        })
        .collect()
}
fn boxes(elements: &[Element]) -> Vec<(&Element, &Element)> {
    elements
        .windows(2)
        .filter(|p| attr(&p[0], "data-axis-label-fill").is_some())
        .map(|p| {
            assert_eq!(p[0].tag, "rect");
            assert_eq!(
                p[1].tag, "text",
                "Background immediately precedes its label"
            );
            (&p[0], &p[1])
        })
        .collect()
}
fn n(e: &Element, key: &str) -> f64 {
    attr(e, key).unwrap().parse().unwrap()
}

#[test]
fn axis_shape_fills_paint_each_tick_label_without_recoloring_text() {
    let nodes = render(&source(
        r#"<a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill>"#,
        r#"<a:solidFill><a:schemeClr val="accent1"/></a:solidFill>"#,
    ));
    let pairs = boxes(&nodes);
    assert_eq!(
        pairs.len(),
        6,
        "Three category and three value labels need backgrounds"
    );
    assert_eq!(
        pairs
            .iter()
            .filter(|(r, _)| attr(r, "fill") == Some("#FFFF00"))
            .count(),
        3
    );
    assert_eq!(
        pairs
            .iter()
            .filter(|(r, _)| attr(r, "fill") == Some("#4F81BD"))
            .count(),
        3
    );
    for (rect, text) in pairs {
        assert_eq!(attr(text, "fill"), Some("#000000"));
        assert!(n(rect, "width") > 0. && n(rect, "height") > 0.);
        assert!(n(rect, "y") < n(text, "y") && n(rect, "y") + n(rect, "height") > n(text, "y"));
        let expected = match attr(text, "text-anchor").unwrap() {
            "end" => n(text, "x") - n(rect, "width"),
            "middle" => n(text, "x") - n(rect, "width") / 2.,
            "start" => n(text, "x"),
            _ => panic!("Unexpected anchor"),
        };
        assert!((n(rect, "x") - expected).abs() < 0.001);
    }
}

#[test]
fn axis_fill_alpha_and_no_fill_are_independent_of_axis_line_paint() {
    let ink = r#"<a:ln w="19050"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln>"#;
    let chart = source(
        &format!("<a:noFill/>{ink}"),
        r#"<a:solidFill><a:schemeClr val="accent1"><a:alpha val="35000"/></a:schemeClr></a:solidFill>"#,
    );
    let nodes = render(&chart);
    let pairs = boxes(&nodes);
    assert_eq!(pairs.len(), 3);
    for (r, _) in pairs {
        assert_eq!(attr(r, "fill"), Some("#4F81BD"));
        assert_eq!(attr(r, "fill-opacity"), Some("0.350000"));
    }
    assert!(
        boxes(&render(&source(ink, ""))).is_empty(),
        "An axis line is not a label fill"
    );
}

#[test]
fn gradient_backgrounds_use_each_label_box_and_unique_paint_ids() {
    let gradient = r#"<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>"#;
    let nodes = render(&source(gradient, gradient));
    let pairs = boxes(&nodes);
    assert_eq!(pairs.len(), 6);
    let gradients: Vec<_> = nodes.iter().filter(|e| e.tag == "linearGradient").collect();
    assert_eq!(gradients.len(), 6);
    let mut ids = std::collections::BTreeSet::new();
    for (rect, _) in pairs {
        let paint = attr(rect, "fill").unwrap();
        let id = paint
            .strip_prefix("url(#")
            .unwrap()
            .strip_suffix(')')
            .unwrap();
        assert!(ids.insert(id));
        let gradient = gradients
            .iter()
            .find(|e| attr(e, "id") == Some(id))
            .unwrap();
        assert!((n(gradient, "x1") - n(rect, "x")).abs() < 0.001);
        assert!((n(gradient, "x2") - n(rect, "x") - n(rect, "width")).abs() < 0.001);
        assert!((n(gradient, "y1") - n(rect, "y") - n(rect, "height") / 2.).abs() < 0.001);
    }
}

#[test]
fn axis_label_background_width_includes_font_kerning() {
    let fill = r#"<a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill>"#;
    let chart = source(fill, "").replace("CCC", "11").replace("</c:catAx>",
        r#"<c:txPr><a:bodyPr/><a:p><a:pPr><a:defRPr sz="825"/></a:pPr></a:p></c:txPr></c:catAx>"#);
    let nodes = render(&chart);
    let (rect, _) = boxes(&nodes)
        .into_iter()
        .find(|(_, text)| {
            text.children
                .iter()
                .any(|n| matches!(n, Node::Text(s, _) if s == "11"))
        })
        .unwrap();
    // Liberation Sans: two 1139-unit advances plus the -152-unit kern pair,
    // at 11px and 2048 units/em. The former sum of advances gave 12.235px.
    assert!((n(rect, "width") - 11.419).abs() < 0.001);
}
