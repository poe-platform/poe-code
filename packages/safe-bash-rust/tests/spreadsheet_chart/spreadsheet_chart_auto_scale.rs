use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;

fn source(values: [f64; 3], axis: &str, font: &str, kind: &str) -> String {
    let points = values.into_iter().enumerate().map(|(i, v)| format!(r#"<c:pt idx="{i}"><c:v>{v}</c:v></c:pt>"#)).collect::<String>();
    let (kind, options) = match kind {
        "bar" => ("barChart", r#"<c:barDir val="bar"/>"#),
        "column" => ("barChart", r#"<c:barDir val="col"/>"#),
        "percent" => ("lineChart", r#"<c:grouping val="percentStacked"/>"#),
        _ => ("lineChart", ""),
    };
    format!(r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:txPr><a:bodyPr/><a:p><a:pPr><a:defRPr {font}/></a:pPr></a:p></c:txPr><c:chart><c:plotArea><c:{kind}>{options}<c:ser><c:idx val="0"/><c:cat><c:strLit><c:ptCount val="3"/><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt><c:pt idx="2"><c:v>C</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:ptCount val="3"/>{points}</c:numLit></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:{kind}><c:catAx><c:axId val="1"/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:axPos val="l"/>{axis}<c:majorGridlines/><c:spPr><a:solidFill><a:srgbClr val="00AAFF"/></a:solidFill></c:spPr><c:crossAx val="1"/></c:valAx></c:plotArea></c:chart></c:chartSpace>"#)
}
fn attr<'a>(e: &'a Element, key: &str) -> Option<&'a str> { e.attrs.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str()) }
fn ticks(source: &str, size: [f64; 2]) -> Vec<f64> {
    let book = Spreadsheet::new(); let before = book.to_json();
    let svg = book.render_chart(0, source, size, LIMIT).unwrap();
    assert_eq!(book.to_json(), before);
    let doc = xml::parse(&svg, None, None).unwrap();
    let Node::Element(root) = &doc.nodes[0] else { panic!("SVG root") };
    let elements: Vec<_> = root.children.iter().filter_map(|n| if let Node::Element(e) = n {Some(e)} else {None}).collect();
    elements.windows(2).filter(|p| attr(p[0], "data-axis-label-fill") == Some("true") && attr(p[0], "fill") == Some("#00AAFF"))
        .map(|p| { assert_eq!(p[1].tag, "text"); let text: String = p[1].children.iter().filter_map(|n| if let Node::Text(s, _) = n {Some(s.as_str())} else {None}).collect();
            assert_ne!(text, "-0");
            text.trim_end_matches('%').parse::<f64>().unwrap() / if text.ends_with('%') {100.} else {1.} }).collect()
}
fn sequence(low: i32, high: i32, step: usize) -> Vec<f64> { (low..=high).step_by(step).map(f64::from).collect() }

#[test]
fn current_excel_reference_uses_500_unit_ticks_and_4000_upper_bound() {
    // Excel Online renders PhpSpreadsheet 32readwriteLineChart4.xlsx with these
    // ticks; the plotted maximum is3390 (the3430cell is not a plotted series).
    assert_eq!(ticks(&source([1180.,3390.,640.], "", "", "line"), [832.,438.]), sequence(0,4000,500));
}
#[test]
fn authored_bounds_participate_in_automatic_increment_selection() {
    for (axis, expected) in [
        (r#"<c:scaling><c:min val="100"/><c:max val="900"/></c:scaling>"#, sequence(100,900,100)),
        (r#"<c:scaling><c:max val="3500"/></c:scaling>"#, sequence(0,3500,500)),
        (r#"<c:scaling><c:min val="500"/></c:scaling>"#, sequence(500,4000,500)),
        (r#"<c:scaling><c:min val="100"/><c:max val="900"/></c:scaling><c:majorUnit val="200"/>"#, sequence(100,900,200)),
    ] {
        assert_eq!(ticks(&source([1180.,3390.,640.],axis,"","line"),[832.,438.]),expected,"{axis}");
    }
}
#[test]
fn automatic_density_accounts_for_axis_length_and_font_size() {
    assert_eq!(ticks(&source([1180.,3390.,640.],"","","line"),[832.,150.]),sequence(0,4000,1000));
    assert_eq!(ticks(&source([1180.,3390.,640.],"",r#"sz="9000""#,"line"),[832.,438.]),sequence(0,4000,2000));
    assert_eq!(ticks(&source([1180.,3390.,640.],"","","bar"),[832.,438.]),sequence(0,4000,500));
}
#[test]
fn narrow_line_ranges_preserve_detail_while_columns_keep_the_zero_baseline() {
    // LibreOffice ScaleAutomatism: expand narrow ranges halfway toward zero,
    // then round intervals and add space when values are within1/21of an edge.
    assert_eq!(ticks(&source([100.,102.,105.],"","","line"),[832.,438.]),sequence(97,106,1));
    assert_eq!(ticks(&source([-100.,-102.,-105.],"","","line"),[832.,438.]),sequence(-106,-97,1));
    assert_eq!(ticks(&source([100.,102.,105.],"","","column"),[832.,438.]),sequence(0,120,20));
}
#[test]
fn percent_scales_do_not_expand_past_one_hundred_percent() {
    assert_eq!(ticks(&source([1.,2.,3.],"","","percent"),[832.,438.]),(0..=10).map(|i|f64::from(i)/10.).collect::<Vec<_>>());
}
#[test]
fn constant_zero_and_authored_invalid_scales_remain_bounded() {
    assert_eq!(ticks(&source([7.;3],"","","line"),[832.,438.]),sequence(0,8,1));
    assert_eq!(ticks(&source([-7.;3],"","","line"),[832.,438.]),sequence(-8,0,1));
    // A zero-only series gets the temporary0..1domain; the original maximum0
    // is not close to its upper edge, so the scale does not add another step.
    assert_eq!(ticks(&source([0.;3],"","","line"),[832.,438.]),(0..=10).map(|i|f64::from(i)/10.).collect::<Vec<_>>());
    for axis in [r#"<c:scaling><c:min val="10"/><c:max val="0"/></c:scaling>"#, r#"<c:majorUnit val="1e-300"/>"#] {
        assert!(Spreadsheet::new().render_chart(0,&source([1.,2.,3.],axis,"","line"),[832.,438.],LIMIT).is_err());
    }
}

#[test]
fn scatter_tick_origin_follows_the_authored_minimum() {
    let mut xml = source([1.,2.,3.], "", "", "line").replace("lineChart", "scatterChart")
        .replace("<c:val>", "<c:yVal>").replace("</c:val>", "</c:yVal>")
        .replace("00AAFF", "112233");
    let start = xml.find("<c:cat>").unwrap();
    let end = xml.find("</c:cat>").unwrap() + "</c:cat>".len();
    xml.replace_range(start..end, r#"<c:xVal><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>0.3</c:v></c:pt><c:pt idx="1"><c:v>0.9</c:v></c:pt><c:pt idx="2"><c:v>1.3</c:v></c:pt></c:numLit></c:xVal>"#);
    xml = xml.replace("</c:catAx>", r#"<c:scaling><c:min val="0.3"/><c:max val="1.3"/></c:scaling><c:majorUnit val="0.2"/><c:spPr><a:solidFill><a:srgbClr val="00AAFF"/></a:solidFill></c:spPr></c:catAx>"#)
        .replace("catAx", "valAx");
    assert_eq!(ticks(&xml,[832.,438.]),vec![0.3,0.5,0.7,0.9,1.1,1.3]);
}
