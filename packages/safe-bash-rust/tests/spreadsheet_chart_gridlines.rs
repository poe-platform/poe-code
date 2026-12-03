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
            "2.000 2.000",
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
        assert_eq!(paths.len(), 3, "{svg}");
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
