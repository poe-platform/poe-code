use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;
macro_rules! fixture {
    ($name:literal) => {
        include_bytes!(concat!("../fixtures/charts/", $name, ".xlsx")).as_slice()
    };
}
fn book(bytes: &[u8]) -> Spreadsheet {
    Spreadsheet::import_xlsx(bytes, LIMIT).unwrap()
}
fn source(book: &Spreadsheet) -> &str {
    book.options.drawings[&0].charts.values().next().unwrap()
}
fn render(book: &Spreadsheet) -> String {
    book.render_chart(0, source(book), [480., 288.], LIMIT)
        .unwrap()
}
fn attr<'a>(e: &'a Element, key: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}
fn elements(nodes: &[Node]) -> impl Iterator<Item = &Element> {
    let mut pending: Vec<_> = nodes.iter().rev().collect();
    std::iter::from_fn(move || {
        loop {
            let Node::Element(e) = pending.pop()? else {
                continue;
            };
            pending.extend(e.children.iter().rev());
            return Some(e);
        }
    })
}
fn legend_colors(svg: &str) -> Vec<String> {
    let nodes = xml::parse(svg, None, None).unwrap().nodes;
    let legend = elements(&nodes)
        .find(|e| attr(e, "data-legend-layout").is_some())
        .expect("chart legend");
    legend
        .children
        .iter()
        .filter_map(|n| {
            let Node::Element(e) = n else { return None };
            if e.tag == "rect" {
                attr(e, "fill").map(str::to_owned)
            } else if e.tag == "path" {
                // Line/scatter legends use the authored line style, not a box.
                attr(e, "stroke").map(str::to_owned)
            } else {
                None
            }
        })
        .collect()
}
fn series_paints(svg: &str, tag: &str, property: &str) -> Vec<String> {
    let nodes = xml::parse(svg, None, None).unwrap().nodes;
    let series = elements(&nodes)
        .find(|e| attr(e, "data-series") == Some("0"))
        .unwrap();
    elements(&series.children)
        .filter(|e| e.tag == tag)
        .filter_map(|e| attr(e, property).map(str::to_owned))
        .collect()
}
// Original XlsxWriter comparison cases; see fixtures/charts/README.md.
#[test]
fn line_legend_uses_the_authored_stroke_and_preserves_custom_markers() {
    let line = render(&book(fixture!("chart_format02")));
    assert_eq!(series_paints(&line, "path", "stroke")[0], "#FF0000");
    assert_eq!(legend_colors(&line)[0], "#FF0000");
    let markers = render(&book(fixture!("chart_format07")));
    assert_eq!(
        series_paints(&markers, "path", "fill")
            .iter()
            .filter(|s| s.as_str() == "#FF0000")
            .count(),
        5
    );
    assert_eq!(
        series_paints(&markers, "path", "stroke")
            .iter()
            .filter(|s| s.as_str() == "#FFFF00")
            .count(),
        5
    );
}
#[test]
fn pie_point_colors_match_the_legend() {
    let pie = render(&book(fixture!("chart_points03")));
    let expected = ["#FF0000", "#CC0000", "#990000"];
    assert_eq!(series_paints(&pie, "path", "fill"), expected);
    assert_eq!(legend_colors(&pie), expected);
}
#[test]
fn original_point_overrides_render_for_columns_lines_and_scatter() {
    let bars = render(&book(fixture!("chart_points06")));
    let colors = series_paints(&bars, "rect", "fill");
    assert_eq!(colors[0], "#FF0000");
    assert_ne!(colors[1], "#FF0000");
    let line = render(&book(fixture!("chart_points05")));
    assert_eq!(
        series_paints(&line, "path", "fill")
            .iter()
            .filter(|s| s.as_str() == "#FF0000")
            .count(),
        1
    );
    let scatter = render(&book(fixture!("chart_points04")));
    let colors = series_paints(&scatter, "path", "fill");
    assert!(colors.contains(&"#FF0000".to_owned()));
    assert!(colors.contains(&"#FFFF00".to_owned()));
    assert!(colors.iter().filter(|s| s.as_str() != "none").count() >= 5);
}
