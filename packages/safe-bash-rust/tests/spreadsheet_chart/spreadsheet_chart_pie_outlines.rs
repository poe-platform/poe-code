use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;
fn attr<'a>(e: &'a Element, key: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}
fn paths(nodes: &[Node], out: &mut Vec<Element>) {
    for node in nodes {
        if let Node::Element(e) = node {
            if e.tag == "path" {
                out.push(e.clone());
            }
            paths(&e.children, out);
        }
    }
}
#[test]
fn pie_and_doughnut_use_point_outlines_and_inherit_the_series_line_independently_of_fill() {
    for kind in ["pieChart", "doughnutChart"] {
        let source = format!(
            r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:plotArea><c:{kind}><c:ser><c:idx val="0"/><c:order val="0"/>
<c:spPr><a:ln w="38100"><a:solidFill><a:srgbClr val="FF0000"><a:alpha val="50000"/></a:srgbClr></a:solidFill><a:prstDash val="dash"/></a:ln></c:spPr>
<c:dPt><c:idx val="0"/><c:spPr><a:ln w="19050"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln></c:spPr></c:dPt>
<c:dPt><c:idx val="1"/><c:spPr><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></c:spPr></c:dPt>
<c:dPt><c:idx val="2"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr></c:dPt>
<c:val><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>1</c:v></c:pt><c:pt idx="2"><c:v>1</c:v></c:pt></c:numLit></c:val>
</c:ser></c:{kind}></c:plotArea></c:chart></c:chartSpace>"#
        );
        let svg = Spreadsheet::new()
            .render_chart(0, &source, [480., 288.], LIMIT)
            .unwrap();
        let mut pieces = Vec::new();
        paths(&xml::parse(&svg, None, None).unwrap().nodes, &mut pieces);
        assert_eq!(pieces.len(), 3);
        assert_eq!(attr(&pieces[0], "stroke"), Some("#FFFFFF"));
        assert_eq!(attr(&pieces[0], "stroke-width"), Some("2.000"));
        assert_eq!(attr(&pieces[1], "fill"), Some("#00FF00"));
        assert_eq!(attr(&pieces[1], "stroke"), Some("#FF0000"));
        assert_eq!(attr(&pieces[1], "stroke-width"), Some("4.000"));
        assert_eq!(attr(&pieces[1], "stroke-opacity"), Some("0.500000"));
        assert!(!attr(&pieces[1], "stroke-dasharray").unwrap().is_empty());
        assert_eq!(attr(&pieces[2], "stroke"), Some("none"));
    }
}
