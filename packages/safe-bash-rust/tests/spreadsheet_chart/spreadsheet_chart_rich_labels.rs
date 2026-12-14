use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 64 * 1024 * 1024;
// Derived from the original XlsxWriter chart_data_labels28.xlsx (see
// fixtures/charts/README.md and LICENSE.XlsxWriter), changing only the first
// label's rich text to exercise DrawingML run, field, paragraph and list defaults.
const INPUT: &[u8] = include_bytes!("../fixtures/charts/chart_mixed_labels.xlsx");

fn attr<'a>(e: &'a Element, name: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, v)| v.as_str())
}
fn content(e: &Element) -> String {
    e.children
        .iter()
        .map(|n| match n {
            Node::Text(s, _) | Node::Cdata(s) => s.clone(),
            Node::Element(e) => content(e),
            _ => String::new(),
        })
        .collect()
}
fn walk(e: &Element) -> Vec<&Element> {
    let mut result = vec![e];
    for n in &e.children {
        if let Node::Element(e) = n {
            result.extend(walk(e));
        }
    }
    result
}

#[test]
fn rich_label_runs_keep_independent_fonts_colors_opacity_and_lines() {
    let mut book = Spreadsheet::import_xlsx(INPUT, LIMIT).unwrap();
    for stage in 0..3 {
        let before = book.to_json();
        let source = book.options.drawings[&0].charts.values().next().unwrap();
        let svg = book.render_chart(0, source, [600., 400.], LIMIT).unwrap();
        assert_eq!(book.to_json(), before);
        let parsed = xml::parse(&svg, None, None).unwrap();
        let Node::Element(root) = &parsed.nodes[0] else {
            panic!()
        };
        let labels = walk(root);
        let first = labels
            .iter()
            .find(|e| attr(e, "data-label") == Some("0"))
            .unwrap();
        let elements = walk(first);
        let run = |value| {
            *elements
                .iter()
                .find(|e| e.tag == "text" && content(e) == value)
                .unwrap_or_else(|| panic!("Missing run {value}, stage {stage}: {svg}"))
        };
        let revenue = run("Revenue ");
        assert_eq!(attr(revenue, "font-size"), Some("24.000"));
        assert_eq!(attr(revenue, "font-weight"), Some("bold"));
        assert_eq!(attr(revenue, "font-style"), Some("normal"));
        assert_eq!(attr(revenue, "fill"), Some("#C93434"));
        let amount = run("€42");
        assert_eq!(attr(amount, "font-size"), Some("32.000"));
        assert_eq!(attr(amount, "font-weight"), Some("normal"));
        assert_eq!(attr(amount, "font-style"), Some("italic"));
        assert!(attr(amount, "font-family").unwrap().contains("Courier New"));
        assert_eq!(attr(amount, "fill"), Some("#2760C5"));
        assert_eq!(attr(amount, "fill-opacity"), Some("0.650000"));
        let net = run(" net");
        assert_eq!(attr(net, "font-size"), Some("13.333"));
        assert_eq!(attr(net, "font-weight"), Some("bold"));
        assert_eq!(attr(net, "font-style"), Some("italic"));
        assert_eq!(attr(net, "fill"), Some("#117799"));
        assert_eq!(
            attr(run("<forecast> & actual"), "font-weight"),
            Some("normal")
        );
        assert_eq!(attr(run("Updated today"), "font-size"), Some("10.667"));
        assert_eq!(attr(run("Updated today"), "fill"), Some("#448844"));
        let position = |e: &Element| {
            let span = walk(e).into_iter().find(|e| e.tag == "tspan").unwrap();
            ["x", "y"].map(|name| attr(span, name).unwrap().parse::<f64>().unwrap())
        };
        let [x, y] = position(revenue);
        assert!(position(amount)[0] > x);
        assert_eq!(position(amount)[1], y);
        assert_eq!(position(net)[1], y);
        assert!(position(run("<forecast> & actual"))[1] > y);
        assert!(position(run("Updated today"))[1] > position(run("<forecast> & actual"))[1]);
        if stage == 0 {
            book = Spreadsheet::from_json(&before, LIMIT).unwrap();
        } else if stage == 1 {
            book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        }
    }
}

#[test]
fn list_levels_empty_lines_and_run_breaks_keep_their_own_metrics() {
    let book = Spreadsheet::import_xlsx(INPUT, LIMIT).unwrap();
    let source = book.options.drawings[&0].charts.values().next().unwrap();
    let start = source.find("<c:rich>").unwrap();
    let end = start + source[start..].find("</c:rich>").unwrap() + "</c:rich>".len();
    let body = r#"<c:rich><a:bodyPr/><a:lstStyle>
      <a:defPPr><a:defRPr sz="1000" b="1"/></a:defPPr>
      <a:lvl2pPr><a:defRPr sz="1500" i="1"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:defRPr></a:lvl2pPr>
    </a:lstStyle><a:p><a:pPr lvl="1"/><a:r><a:t>First</a:t></a:r><a:br/><a:br/>
    <a:r><a:rPr b="0"/><a:t>Second&#10;Third</a:t></a:r></a:p>
    <a:p><a:pPr><a:defRPr sz="3000"/></a:pPr></a:p>
    <a:p><a:r><a:t>Last</a:t></a:r></a:p></c:rich>"#;
    let source = format!("{}{}{}", &source[..start], body, &source[end..]);
    let svg = book.render_chart(0, &source, [600., 400.], LIMIT).unwrap();
    let parsed = xml::parse(&svg, None, None).unwrap();
    let Node::Element(root) = &parsed.nodes[0] else {
        panic!()
    };
    let elements = walk(root);
    let run = |value| {
        *elements
            .iter()
            .find(|e| e.tag == "text" && content(e) == value)
            .unwrap()
    };
    assert_eq!(attr(run("First"), "font-size"), Some("20.000"));
    assert_eq!(attr(run("First"), "font-weight"), Some("bold"));
    assert_eq!(attr(run("First"), "font-style"), Some("italic"));
    assert_eq!(attr(run("First"), "fill"), Some("#4F81BD"));
    assert_eq!(attr(run("Second"), "font-weight"), Some("normal"));
    assert_eq!(attr(run("Last"), "font-size"), Some("13.333"));
    assert_eq!(attr(run("Last"), "font-style"), Some("normal"));
    let y = |value| {
        walk(run(value))
            .into_iter()
            .find(|e| e.tag == "tspan")
            .and_then(|e| attr(e, "y"))
            .unwrap()
            .parse::<f64>()
            .unwrap()
    };
    let normal = y("Third") - y("Second");
    assert!((y("Second") - y("First") - 2. * normal).abs() < 0.003);
    assert!(y("Last") - y("Third") > normal * 2.);
    assert!(book.render_chart(0, &source, [600., 400.], 128).is_err());
}

#[test]
fn visible_runs_override_paragraph_default_line_metrics() {
    let book = Spreadsheet::import_xlsx(INPUT, LIMIT).unwrap();
    let source = book.options.drawings[&0].charts.values().next().unwrap();
    let start = source.find("<c:rich>").unwrap();
    let end = start + source[start..].find("</c:rich>").unwrap() + "</c:rich>".len();
    let rich = r#"<c:rich><a:bodyPr/><a:p><a:pPr><a:defRPr sz="3000"/></a:pPr>
      <a:r><a:rPr sz="1000"><a:latin typeface="Arial"/></a:rPr><a:t>Small</a:t></a:r></a:p></c:rich>"#;
    let source = format!("{}{}{}", &source[..start], rich, &source[end..]);
    let svg = book.render_chart(0, &source, [600., 400.], LIMIT).unwrap();
    let parsed = xml::parse(&svg, None, None).unwrap();
    let Node::Element(root) = &parsed.nodes[0] else {
        panic!()
    };
    let elements = walk(root);
    let label = elements
        .iter()
        .find(|e| attr(e, "data-label") == Some("0"))
        .unwrap();
    let rect = walk(label).into_iter().find(|e| e.tag == "rect").unwrap();
    let height = attr(rect, "height").unwrap().parse::<f64>().unwrap();
    // Independent Arial 10pt metrics, plus 4px border padding.
    assert!((height - 18.895833333).abs() < 0.002, "{height}");
}
