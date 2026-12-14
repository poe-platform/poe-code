use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 64 * 1024 * 1024;

fn render(names: &[&str], points: u32, position: &str, width: f64, overlay: bool) -> String {
    let series = names.iter().enumerate().map(|(i, name)| format!(r#"<c:ser><c:idx val="{i}"/><c:order val="{i}"/><c:tx><c:v>{name}</c:v></c:tx><c:val><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt></c:numLit></c:val></c:ser>"#)).collect::<String>();
    let source = format!(r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:plotArea><c:lineChart>{series}</c:lineChart></c:plotArea><c:legend><c:legendPos val="{position}"/><c:overlay val="{}"/><c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="{}"><a:latin typeface="Arial"/></a:defRPr></a:pPr></a:p></c:txPr><c:spPr><a:noFill/></c:spPr></c:legend></c:chart></c:chartSpace>"#, u8::from(overlay), points * 100);
    Spreadsheet::new().render_chart(0, &source, [width, 400.], LIMIT).unwrap()
}
fn all<'a>(nodes: &'a [Node], tag: &str) -> Vec<&'a Element> {
    let mut found = Vec::new();
    for n in nodes {
        if let Node::Element(e) = n {
            if e.tag == tag { found.push(e); }
            found.extend(all(&e.children, tag));
        }
    }
    found
}
fn attr<'a>(e: &'a Element, key: &str) -> Option<&'a str> {
    e.attrs.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
}
fn number(e: &Element, key: &str) -> f64 { attr(e, key).unwrap().parse().unwrap() }
fn plot_width(svg: &str) -> f64 {
    let nodes = xml::parse(svg, None, None).unwrap().nodes;
    let clip = all(&nodes, "clipPath")[0];
    number(all(&clip.children, "rect")[0], "width")
}
fn labels(svg: &str) -> Vec<(String, f64, f64)> {
    let nodes = xml::parse(svg, None, None).unwrap().nodes;
    all(&nodes, "text").into_iter().filter_map(|e| {
        let value = e.children.iter().filter_map(|n| if let Node::Text(s, _) = n { Some(s.as_str()) } else { None }).collect::<String>();
        value.starts_with("Legend").then(|| (value, number(e, "x"), number(e, "y")))
    }).collect()
}

#[test]
fn automatic_legend_reserves_measured_text_width_and_respects_overlay() {
    for position in ["l", "r"] {
        let narrow = render(&["iiiiiiii"], 10, position, 900., false);
        let wide = render(&["WWWWWWWW"], 10, position, 900., false);
        assert!(plot_width(&narrow) > plot_width(&wide) + 50., "legend reservation must follow measured text");
        let large = render(&["WWWWWWWW"], 20, position, 900., false);
        assert!(plot_width(&large) < plot_width(&wide) - 80., "authored font size must affect the legend box");
        let a = render(&["iiiiiiii"], 10, position, 900., true);
        let b = render(&["WWWWWWWW"], 20, position, 900., true);
        assert_eq!(plot_width(&a), plot_width(&b), "overlay legends must not reserve plot width");
    }
}

#[test]
fn automatic_legend_keeps_complete_labels_when_they_fit() {
    let name = "Legend North American Operations";
    for position in ["l", "r", "t", "b", "tr"] {
        let svg = render(&[name], 10, position, 1200., false);
        assert!(svg.contains(&format!(">{name}</text>")), "{position}: a fitting label must not be cut to a fixed character count");
    }
}

#[test]
fn automatic_legend_rows_follow_authored_font_height() {
    let svg = render(&["Legend One", "Legend Two", "Legend Three"], 24, "r", 1200., false);
    let texts = labels(&svg);
    assert_eq!(texts.len(), 3);
    for pair in texts.windows(2) {
        assert!(pair[1].2 - pair[0].2 >= 32., "24pt legend rows must not overlap: {texts:?}");
    }
}

#[test]
fn horizontal_legend_wraps_entries_into_the_available_width() {
    let names = ["Legend North", "Legend South", "Legend East", "Legend West"];
    for position in ["t", "b"] {
        let svg = render(&names, 12, position, 320., false);
        let texts = labels(&svg);
        assert_eq!(texts.len(), names.len());
        assert!(texts.iter().any(|(_, _, y)| *y > texts[0].2 + 15.), "horizontal entries must use another row when they do not fit: {texts:?}");
        assert!(texts.iter().all(|(_, x, _)| *x >= 0.));
    }
}

#[test]
fn narrow_legend_wraps_words_without_losing_text() {
    for name in ["Legend North American Operations", "Legend WWWWWWWWWWWWW", "Legend first\nsecond line"] {
        let svg = render(&[name], 10, "r", 300., false);
        let nodes = xml::parse(&svg, None, None).unwrap().nodes;
        let legend = all(&nodes, "svg").into_iter().find(|e| attr(e, "data-legend-layout") == Some("automatic")).unwrap();
        assert!(number(legend, "width") <= 100.001);
        let texts = all(&legend.children, "text");
        assert!(texts.len() > 1);
        let content = texts.iter().flat_map(|e| &e.children).filter_map(|n| if let Node::Text(s, _) = n { Some(s.as_str()) } else { None }).collect::<String>();
        let letters = |s: &str| s.chars().filter(|c| !c.is_whitespace()).collect::<String>();
        assert_eq!(letters(&content), letters(name));
        assert!(texts.iter().all(|e| number(e, "y") < number(legend, "height")));
    }
}

#[test]
fn trailing_spaces_do_not_create_empty_wrapped_legend_rows() {
    let height = |name| {
        let svg = render(&[name], 10, "r", 300., false);
        let nodes = xml::parse(&svg, None, None).unwrap().nodes;
        let legend = all(&nodes, "svg").into_iter().find(|e| attr(e, "data-legend-layout") == Some("automatic")).unwrap();
        number(legend, "height")
    };
    assert_eq!(height("Legend"), height("Legend                                  "));
}

#[test]
fn line_legend_keys_keep_excel_length_and_text_gap_across_font_sizes() {
    // Microsoft Office viewer: XlsxWriter chart_line01, chart_font07 (9pt),
    // and chart_font08 (10pt bold italic) all have 26px line keys and a 2px gap.
    for points in [9, 10, 24] {
        for position in ["l", "r", "t", "b", "tr"] {
            let svg = render(&["Legend"], points, position, 1200., false);
            let nodes = xml::parse(&svg, None, None).unwrap().nodes;
            let legend = all(&nodes, "svg").into_iter()
                .find(|e| attr(e, "data-legend-layout") == Some("automatic")).unwrap();
            let key = all(&legend.children, "path")[0];
            let d = attr(key, "d").unwrap();
            let (start, length) = d.strip_prefix('M').unwrap().split_once('h').unwrap();
            assert_eq!(length.parse::<f64>().unwrap(), 26., "{points}pt/{position}: {d}");
            let x: f64 = start.split_whitespace().next().unwrap().parse().unwrap();
            let text = all(&legend.children, "text")[0];
            assert!((number(text, "x") - x - 28.).abs() < 0.001);
        }
    }
}

#[test]
fn mixed_legends_widen_filled_keys_but_marker_only_scatter_keeps_short_keys() {
    let series = |i| format!(r#"<c:ser><c:idx val="{i}"/><c:order val="{i}"/><c:tx><c:v>Legend{i}</c:v></c:tx><c:marker><c:symbol val="circle"/></c:marker><c:val><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt></c:numLit></c:val></c:ser>"#);
    // Office chart_combined02 uses the full line width for its column key;
    // chart_scatter01 has no visible line and retains a compact marker column.
    for (plots, width, text_x) in [
        (format!("<c:barChart>{}</c:barChart><c:lineChart>{}</c:lineChart>", series(0), series(1)), 26., 32.),
        (format!(r#"<c:scatterChart><c:scatterStyle val="marker"/>{}</c:scatterChart>"#, series(0)), 10., 20.),
    ] {
        let source = format!(r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea>{plots}</c:plotArea><c:legend/></c:chart></c:chartSpace>"#);
        let svg = Spreadsheet::new().render_chart(0, &source, [800., 400.], LIMIT).unwrap();
        let nodes = xml::parse(&svg, None, None).unwrap().nodes;
        let legend = all(&nodes, "svg").into_iter()
            .find(|e| attr(e, "data-legend-layout") == Some("automatic")).unwrap();
        for rect in all(&legend.children, "rect") { assert_eq!(number(rect, "width"), width); }
        for text in all(&legend.children, "text") { assert_eq!(number(text, "x"), text_x); }
        let marker = all(&legend.children, "g").into_iter().find(|e| attr(e, "data-marker").is_some()).unwrap();
        let d = attr(all(&marker.children, "path")[0], "d").unwrap();
        let right: f64 = d[1..].split_whitespace().next().unwrap().parse().unwrap();
        assert!((right - (4. + width / 2. + 10. / 3.)).abs() < 0.001, "marker must be centered: {d}");
    }
}
