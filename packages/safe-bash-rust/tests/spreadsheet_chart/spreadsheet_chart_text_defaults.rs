use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 64 * 1024 * 1024;
const THEME: &str = r#"<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="test"><a:dk1><a:srgbClr val="123456"/></a:dk1><a:lt1><a:srgbClr val="F0E0D0"/></a:lt1></a:clrScheme><a:fontScheme name="test"><a:majorFont><a:latin typeface="Georgia"/></a:majorFont><a:minorFont><a:latin typeface="Courier New"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>"#;

fn text_properties(attributes: &str, children: &str) -> String {
    format!(r#"<c:txPr><a:bodyPr/><a:p><a:pPr><a:defRPr {attributes}>{children}</a:defRPr></a:pPr></a:p></c:txPr>"#)
}
fn chart(style: &str, global: &str, category: &str, legend: &str, labels: &str) -> String {
    format!(r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c14="http://schemas.microsoft.com/office/drawing/2007/8/2/chart">{style}{global}<c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:tx><c:strLit><c:ptCount val="1"/><c:pt idx="0"><c:v>Forecast</c:v></c:pt></c:strLit></c:tx><c:cat><c:strLit><c:ptCount val="3"/><c:pt idx="0"><c:v>Alpha</c:v></c:pt><c:pt idx="1"><c:v>Beta</c:v></c:pt><c:pt idx="2"><c:v>Gamma</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt><c:pt idx="2"><c:v>1</c:v></c:pt></c:numLit></c:val><c:dLbls><c:showVal val="1"/>{labels}</c:dLbls></c:ser><c:axId val="1"/><c:axId val="2"/></c:lineChart><c:catAx><c:axId val="1"/><c:axPos val="b"/>{category}<c:spPr><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></c:spPr><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:min val="0"/><c:max val="2"/></c:scaling><c:majorUnit val="1"/><c:axPos val="l"/><c:crossAx val="1"/></c:valAx></c:plotArea><c:legend><c:legendPos val="r"/>{legend}</c:legend></c:chart></c:chartSpace>"#)
}
fn render(source: &str, theme: Option<&str>) -> Element {
    let mut book = Spreadsheet::new();
    book.options.theme = theme.map(str::to_owned);
    let before = book.to_json();
    let svg = book.render_chart(0, source, [600., 360.], LIMIT).unwrap();
    assert_eq!(book.to_json(), before);
    let doc = xml::parse(&svg, None, None).unwrap();
    let Node::Element(root) = &doc.nodes[0] else { panic!("SVG root") };
    root.clone()
}
fn attr<'a>(e: &'a Element, name: &str) -> Option<&'a str> {
    e.attrs.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
}
fn elements(e: &Element) -> impl Iterator<Item = &Element> {
    e.children.iter().filter_map(|n| if let Node::Element(e) = n { Some(e) } else { None })
}
fn texts<'a>(e: &'a Element, into: &mut Vec<&'a Element>) {
    if e.tag == "text" { into.push(e); }
    for e in elements(e) { texts(e, into); }
}
fn content(e: &Element) -> String {
    e.children.iter().map(|n| match n {
        Node::Text(s, _) => s.clone(), Node::Element(e) => content(e), _ => String::new(),
    }).collect()
}
fn labelled<'a>(root: &'a Element, value: &str) -> &'a Element {
    let mut labels = Vec::new();
    texts(root, &mut labels);
    labels.into_iter().find(|e| content(e) == value).unwrap()
}

#[test]
fn automatic_axes_legend_and_data_labels_use_minor_font_ten_points_and_theme_ink() {
    let root = render(&chart("", "", "", "", ""), Some(THEME));
    let mut labels = Vec::new(); texts(&root, &mut labels);
    assert_eq!(labels.len(), 10);
    assert_eq!(content(labelled(&root, "Forecast")), "Forecast");
    for e in labels {
        assert_eq!(attr(e, "font-family"), Some(r#""Courier New",Courier New,monospace"#), "{}", content(e));
        assert_eq!(attr(e, "font-size"), Some("13.333"));
        assert_eq!(attr(e, "font-weight"), Some("normal"));
        assert_eq!(attr(e, "fill"), Some("#123456"));
    }
    let alpha = elements(&root).collect::<Vec<_>>();
    let i = alpha.iter().position(|e| e.tag == "text" && content(e) == "Alpha").unwrap();
    let rect = alpha[i - 1];
    assert_eq!(attr(rect, "data-axis-label-fill"), Some("true"));
    assert!((attr(rect, "width").unwrap().parse::<f64>().unwrap() - 40.).abs() < 0.001);
}

#[test]
fn chart_global_properties_and_partial_object_overrides_inherit_independently() {
    let global = text_properties(r#"sz="1500" b="1" i="1""#, r#"<a:latin typeface="Courier New"/><a:solidFill><a:srgbClr val="ABCDEF"><a:alpha val="70000"/></a:srgbClr></a:solidFill>"#);
    let category = text_properties(r#"b="0""#, r#"<a:latin typeface="+mj-lt"/>"#);
    // The category overrides only family and bold; size, italic and paint stay global.
    let legend = text_properties(r#"sz="1800" i="0""#, "<a:noFill/>");
    let labels = text_properties(r#"sz="900""#, "");
    let root = render(&chart("", &global, &category, &legend, &labels), Some(THEME));
    for (name, size, family, bold, italic, ink) in [
        ("Alpha", "20.000", r#""Georgia",Times New Roman,serif"#, "normal", "italic", "#ABCDEF"),
        ("0", "20.000", r#""Courier New",Courier New,monospace"#, "bold", "italic", "#ABCDEF"),
        ("Forecast", "24.000", r#""Courier New",Courier New,monospace"#, "bold", "normal", "none"),
    ] {
        let e = labelled(&root, name);
        for (key, expected) in [("font-size", size), ("font-family", family), ("font-weight", bold), ("font-style", italic), ("fill", ink)] {
            assert_eq!(attr(e, key), Some(expected), "{name}: {key}");
        }
        assert_eq!(attr(e, "fill-opacity"), (ink != "none").then_some("0.700000"));
    }
    let mut labels = Vec::new();
    for group in elements(&root).filter(|e| attr(e, "data-label").is_some()) { texts(group, &mut labels); }
    assert_eq!(labels.len(), 3);
    for e in labels {
        assert_eq!(attr(e, "font-size"), Some("12.000"));
        assert_eq!(attr(e, "font-family"), Some(r#""Courier New",Courier New,monospace"#));
        assert_eq!(attr(e, "font-weight"), Some("bold"));
        assert_eq!(attr(e, "fill-opacity"), Some("0.700000"));
    }
}

#[test]
fn automatic_text_color_follows_chart_style_and_extended_style_precedence() {
    for (style, ink) in [
        (r#"<c:style val="40"/>"#, "#123456"),
        (r#"<c:style val="41"/>"#, "#F0E0D0"),
        (r#"<c:style val="48"/>"#, "#F0E0D0"),
        (r#"<c:style val="2"/><c14:style val="142"/>"#, "#F0E0D0"),
        (r#"<c:style val="44"/><c14:style val="102"/>"#, "#123456"),
    ] {
        let root = render(&chart(style, "", "", "", ""), Some(THEME));
        let mut labels = Vec::new(); texts(&root, &mut labels);
        assert_eq!(labels.len(), 10);
        assert!(labels.iter().all(|e| attr(e, "fill") == Some(ink)), "{style}");
    }
}

#[test]
fn missing_theme_keeps_automatic_size_and_black_or_white_text() {
    for (style, ink) in [("", "#000000"), (r#"<c:style val="41"/>"#, "#FFFFFF")] {
        let root = render(&chart(style, "", "", "", ""), None);
        let mut labels = Vec::new(); texts(&root, &mut labels);
        assert_eq!(labels.len(), 10);
        for e in labels {
            assert_eq!(attr(e, "font-family"), Some("Arial,sans-serif"));
            assert_eq!(attr(e, "font-size"), Some("13.333"));
            assert_eq!(attr(e, "fill"), Some(ink));
        }
    }
}
