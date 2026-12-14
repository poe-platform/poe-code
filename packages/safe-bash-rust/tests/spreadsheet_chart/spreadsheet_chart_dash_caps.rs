use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;

fn attr<'a>(e: &'a Element, key: &str) -> Option<&'a str> {
    e.attrs.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
}
fn grids(nodes: &[Node], result: &mut Vec<Element>) {
    for node in nodes { if let Node::Element(e) = node {
        if e.tag == "path" && attr(e, "stroke") == Some("#2455DD") { result.push(e.clone()); }
        grids(&e.children, result);
    } }
}
fn render(cap: &str, dash: &str, theme: Option<&str>) -> Vec<Element> {
    let mut book = Spreadsheet::new(); book.options.theme = theme.map(str::to_string);
    let before = book.to_json();
    // Keep all three gridlines visible by hiding the crossing axis stroke.
    let source = format!(r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:val><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt></c:numLit></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:lineChart><c:catAx><c:axId val="1"/><c:axPos val="b"/><c:crossAx val="2"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:min val="0"/><c:max val="2"/></c:scaling><c:axPos val="l"/><c:majorUnit val="1"/><c:majorGridlines><c:spPr><a:ln w="19050" {cap}><a:solidFill><a:srgbClr val="2455DD"/></a:solidFill>{dash}</a:ln></c:spPr></c:majorGridlines><c:crossAx val="1"/></c:valAx></c:plotArea></c:chart></c:chartSpace>"#);
    let svg = book.render_chart(0, &source, [480.,288.], LIMIT).unwrap();
    assert_eq!(book.to_json(),before);
    let mut paths = Vec::new(); grids(&xml::parse(&svg,None,None).unwrap().nodes,&mut paths);
    assert_eq!(paths.len(),3); paths
}
fn check(paths: Vec<Element>, expected: &str, cap: &str) {
    for path in paths {
        assert_eq!(attr(&path,"stroke-dasharray"),Some(expected));
        assert_eq!(attr(&path,"stroke-linecap"),Some(cap));
        assert_eq!(attr(&path,"stroke-width"),Some("2.000"));
    }
}
#[test]
fn preset_dash_lengths_include_round_and_square_caps() {
    // Office includes caps in preset dash lengths. LibreOffice documents this
    // in oox/source/drawingml/lineproperties.cxx468–480. SVG adds caps, so a
    // two-pixel sysDot becomes a zero-length round/square dash every4px.
    for (preset,flat,extended) in [
        ("sysDot","2.000 2.000","0.000 4.000"),
        ("dot","2.000 6.000","0.000 8.000"),
        ("dash","8.000 6.000","6.000 8.000"),
        ("sysDash","6.000 2.000","4.000 4.000"),
        ("lgDash","16.000 6.000","14.000 8.000"),
        ("dashDot","8.000 6.000 2.000 6.000","6.000 8.000 0.000 8.000"),
        ("sysDashDotDot","6.000 2.000 2.000 2.000 2.000 2.000","4.000 4.000 0.000 4.000 0.000 4.000"),
        ("solid","",""),
    ] {
        for (cap,name,expected) in [("flat","butt",flat),("rnd","round",extended),("sq","square",extended)] {
            check(render(&format!(r#"cap="{cap}""#),&format!(r#"<a:prstDash val="{preset}"/>"#),None),expected,name);
        }
    }
}
#[test]
fn custom_dash_lengths_include_round_caps_but_add_square_caps() {
    let dash = r#"<a:custDash><a:ds d="300000" sp="200000"/><a:ds d="100000" sp="100000"/></a:custDash>"#;
    for (cap,name,expected) in [("flat","butt","6.000 4.000 2.000 2.000"),("rnd","round","4.000 6.000 0.000 4.000"),("sq","square","6.000 4.000 2.000 2.000")] {
        check(render(&format!(r#"cap="{cap}""#),dash,None),expected,name);
    }
    // A cap cannot be shortened beyond a dot; pre-existing zero/sub-width
    // custom lengths stay representable and do not create negative lengths.
    check(render(r#"cap="rnd""#,r#"<a:custDash><a:ds d="0" sp="200000"/><a:ds d="50000" sp="200000"/></a:custDash>"#,None),"0.000 4.000 1.000 4.000","round");
}
#[test]
fn inherited_caps_and_authored_overrides_choose_the_same_dash_rule() {
    let theme = r#"<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fmtScheme name="Caps"><a:lnStyleLst><a:ln w="9525" cap="rnd"><a:prstDash val="sysDot"/></a:ln></a:lnStyleLst></a:fmtScheme></a:themeElements></a:theme>"#;
    check(render("","",Some(theme)),"0.000 4.000","round");
    check(render(r#"cap="flat""#,"",Some(theme)),"2.000 2.000","butt");
    check(render(r#"cap="sq""#,r#"<a:custDash><a:ds d="300000" sp="200000"/></a:custDash>"#,Some(theme)),"6.000 4.000","square");
}
