use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 64 * 1024 * 1024;

fn chart(axis: &str, font: &str, horizontal: bool) -> String {
    let categories = (0..12).map(|i| format!(r#"<c:pt idx="{i}"><c:v>L{}</c:v></c:pt>"#, i + 1)).collect::<String>();
    let values = (0..12).map(|i| format!(r#"<c:pt idx="{i}"><c:v>1</c:v></c:pt>"#)).collect::<String>();
    let (kind, direction) = if horizontal { ("barChart", r#"<c:barDir val="bar"/>"#) } else { ("lineChart", "") };
    format!(r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:txPr><a:bodyPr/><a:p><a:pPr><a:defRPr {font}><a:latin typeface="Courier New"/></a:defRPr></a:pPr></a:p></c:txPr><c:chart><c:plotArea><c:{kind}>{direction}<c:ser><c:idx val="0"/><c:cat><c:strLit><c:ptCount val="12"/>{categories}</c:strLit></c:cat><c:val><c:numLit><c:ptCount val="12"/>{values}</c:numLit></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:{kind}><c:catAx><c:axId val="1"/><c:axPos val="b"/>{axis}<c:spPr><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></c:spPr><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:axPos val="l"/><c:tickLblPos val="none"/><c:crossAx val="1"/></c:valAx></c:plotArea></c:chart></c:chartSpace>"#)
}
fn render(source: &str, canvas: [f64; 2]) -> Element {
    let book = Spreadsheet::new();
    let before = book.to_json();
    let svg = book.render_chart(0, source, canvas, LIMIT).unwrap();
    assert_eq!(book.to_json(), before);
    let document = xml::parse(&svg, None, None).unwrap();
    let Node::Element(root) = &document.nodes[0] else { panic!("SVG root") };
    root.clone()
}
fn attr<'a>(e: &'a Element, name: &str) -> Option<&'a str> {
    e.attrs.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
}
fn children(root: &Element) -> impl Iterator<Item = &Element> {
    root.children.iter().filter_map(|n| if let Node::Element(e) = n { Some(e) } else { None })
}
fn labels(root: &Element) -> Vec<String> {
    children(root).filter(|e| e.tag == "text").map(|e| e.children.iter().filter_map(|n| if let Node::Text(s, _) = n { Some(s.as_str()) } else { None }).collect::<String>()).filter(|s| s.starts_with('L')).collect()
}
fn expected(skip: usize) -> Vec<String> { (1..=12).step_by(skip).map(|i| format!("L{i}")).collect() }
fn nonoverlapping(root: &Element, horizontal: bool) {
    let number = |e: &Element, key| attr(e, key).unwrap().parse::<f64>().unwrap();
    let mut bounds: Vec<_> = children(root).filter(|e| attr(e, "data-axis-label-fill") == Some("true"))
        .map(|e| { let start = number(e, if horizontal { "y" } else { "x" });
            (start, start + number(e, if horizontal { "height" } else { "width" })) }).collect();
    bounds.sort_by(|a, b| a.0.total_cmp(&b.0));
    assert!(bounds.windows(2).all(|p| p[0].1 <= p[1].0), "Label boxes overlap: {bounds:?}");
}

#[test]
fn short_category_labels_are_all_visible_when_they_fit() {
    let root = render(&chart("", "", false), [700., 438.]);
    assert_eq!(labels(&root), expected(1));
    nonoverlapping(&root, false);
}

#[test]
fn authored_label_skip_is_independent_of_tick_skip_and_automatic_density() {
    for skip in [1, 3, 20] {
        let source = chart(&format!(r#"<c:tickLblSkip val="{skip}"/><c:tickMarkSkip val="2"/>"#), r#"sz="4500""#, false);
        assert_eq!(labels(&render(&source, [480., 288.])), expected(skip));
    }
}

#[test]
fn automatic_spacing_uses_font_bounds_and_axis_direction() {
    for horizontal in [false, true] {
        for reverse in [false, true] {
            let axis = if reverse { r#"<c:scaling><c:orientation val="maxMin"/></c:scaling>"# } else { "" };
            let small = render(&chart(axis, r#"sz="750""#, horizontal), [700., 438.]);
            let large = render(&chart(axis, r#"sz="4500""#, horizontal), [700., 438.]);
            assert_eq!(labels(&small), expected(1));
            assert!(labels(&large).len() < labels(&small).len());
            nonoverlapping(&small, horizontal);
            nonoverlapping(&large, horizontal);
        }
    }
}

#[test]
fn small_work_limits_remain_respected() {
    assert!(Spreadsheet::new().render_chart(0, &chart("", "", false), [700., 438.], 128).is_err());
}
