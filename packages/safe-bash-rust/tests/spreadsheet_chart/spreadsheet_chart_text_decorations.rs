use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;
// Original XlsxWriter workbook and derived rich-label fixture; see fixture README.
const INPUT: &[u8] = include_bytes!("../fixtures/charts/chart_mixed_labels.xlsx");

fn attr<'a>(e: &'a Element, key: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}
fn walk(e: &Element) -> Vec<&Element> {
    let mut out = vec![e];
    for n in &e.children {
        if let Node::Element(e) = n {
            out.extend(walk(e));
        }
    }
    out
}
fn root(svg: &str) -> Element {
    let doc = xml::parse(svg, None, None).unwrap();
    doc.nodes
        .into_iter()
        .find_map(|n| {
            if let Node::Element(e) = n {
                Some(e)
            } else {
                None
            }
        })
        .unwrap()
}
fn render(book: &Spreadsheet, properties: &str) -> Element {
    let chart = book.options.drawings[&0].charts.values().next().unwrap();
    let chart = chart.replacen(
        r#"sz="1800" i="0""#,
        &format!(r#"sz="1800" i="0" {properties}"#),
        1,
    );
    root(&book.render_chart(0, &chart, [800., 480.], LIMIT).unwrap())
}
fn paths<'a>(e: &'a Element, class: &str) -> Vec<&'a Element> {
    walk(e)
        .into_iter()
        .filter(|e| e.tag == "path" && attr(e, "class") == Some(class))
        .collect()
}

#[test]
fn rich_chart_runs_keep_all_underline_styles_independent_from_double_strike() {
    let book = Spreadsheet::import_xlsx(INPUT, LIMIT).unwrap();
    let before = book.to_json();
    for style in [
        "none",
        "sng",
        "words",
        "dbl",
        "heavy",
        "dotted",
        "dottedHeavy",
        "dash",
        "dashHeavy",
        "dashLong",
        "dashLongHeavy",
        "dotDash",
        "dotDashHeavy",
        "dotDotDash",
        "dotDotDashHeavy",
        "wavy",
        "wavyHeavy",
        "wavyDbl",
    ] {
        let svg = render(&book, &format!(r#"u="{style}" strike="dblStrike""#));
        let under = paths(&svg, "drawing-underline");
        let strike = paths(&svg, "drawing-strike");
        assert_eq!(strike.len(), 1, "{style}: missing double strike");
        assert_eq!(attr(strike[0], "d").unwrap().matches('M').count(), 2);
        assert_eq!(attr(strike[0], "stroke"), Some("#C93434"));
        assert_eq!(
            under.len(),
            usize::from(!matches!(style, "none" | "sng")),
            "{style}"
        );
        if let Some(path) = under.first() {
            assert_eq!(attr(path, "stroke"), Some("#C93434"));
            assert_eq!(attr(path, "stroke-opacity"), Some("1.000000"));
            assert_eq!(
                attr(path, "d").unwrap().matches('M').count(),
                if matches!(style, "dbl" | "wavyDbl") {
                    2
                } else {
                    1
                }
            );
            if style.starts_with("wavy") {
                assert!(attr(path, "d").unwrap().contains('Q'));
            }
            if style.contains("dot") || style.starts_with("dash") {
                assert!(!attr(path, "stroke-dasharray").unwrap().is_empty());
            }
        }
        assert_eq!(book.to_json(), before);
    }
}

#[test]
fn global_chart_decorations_reach_data_labels_axes_and_legend() {
    let book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/charts/chart_data_labels01.xlsx"),
        LIMIT,
    )
    .unwrap();
    let chart = book.options.drawings[&0].charts.values().next().unwrap();
    let properties = r#"<c:txPr><a:bodyPr/><a:p><a:pPr><a:defRPr u="wavy" strike="dblStrike"/></a:pPr></a:p></c:txPr>"#;
    let chart = chart.replace("</c:chartSpace>", &format!("{properties}</c:chartSpace>"));
    let svg = root(&book.render_chart(0, &chart, [800., 480.], LIMIT).unwrap());
    let texts = walk(&svg).into_iter().filter(|e| e.tag == "text").count();
    assert!(texts > 15);
    assert_eq!(paths(&svg, "drawing-underline").len(), texts);
    assert_eq!(paths(&svg, "drawing-strike").len(), texts);
}

#[test]
fn word_underlines_preserve_spaces_and_kerning() {
    let book = Spreadsheet::import_xlsx(INPUT, LIMIT).unwrap();
    let chart = book.options.drawings[&0]
        .charts
        .values()
        .next()
        .unwrap()
        .replacen("Revenue ", "  AVATAR  V  ", 1)
        .replacen(
            r#"sz="1800" i="0""#,
            r#"sz="1800" i="0" b="0" u="words""#,
            1,
        );
    let svg = root(&book.render_chart(0, &chart, [800., 480.], LIMIT).unwrap());
    let under = paths(&svg, "drawing-underline");
    assert_eq!(under.len(), 1);
    let segments: Vec<Vec<f64>> = attr(under[0], "d")
        .unwrap()
        .split('M')
        .skip(1)
        .map(|s| {
            s.split_whitespace()
                .filter_map(|n| n.trim_start_matches('H').parse().ok())
                .collect()
        })
        .collect();
    assert_eq!(segments.len(), 2);
    // Independent Arial 18pt advances: AVATAR includes AV/VA/AT kerning.
    assert!(
        (segments[0][2] - segments[0][0] - 88.8624).abs() < 0.2,
        "{segments:?}"
    );
    assert!((segments[1][0] - segments[0][2] - 13.335).abs() < 0.2);
    assert_eq!(segments[0][1], segments[1][1]);
}

#[test]
fn decorations_inherit_clear_and_keep_opacity_through_json_and_excel() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut entries = parse_zip_archive(INPUT).unwrap();
    let chart = entries
        .iter_mut()
        .find(|e| e.name == "xl/charts/chart1.xml")
        .unwrap();
    let source = String::from_utf8(chart.content.clone()).unwrap();
    let start = source.find("<c:rich>").unwrap();
    let end = start + source[start..].find("</c:rich>").unwrap() + "</c:rich>".len();
    let rich = r#"<c:rich><a:bodyPr/><a:lstStyle><a:defPPr><a:defRPr u="wavyDbl" strike="dblStrike"/></a:defPPr></a:lstStyle><a:p>
      <a:r><a:rPr sz="1800"><a:solidFill><a:srgbClr val="C93434"><a:alpha val="50000"/></a:srgbClr></a:solidFill><a:effectLst><a:glow rad="38100"><a:srgbClr val="00FF00"/></a:glow></a:effectLst></a:rPr><a:t>Decorated</a:t></a:r>
      <a:r><a:rPr u="none" strike="noStrike"/><a:t>Plain</a:t></a:r>
      <a:r><a:rPr><a:noFill/></a:rPr><a:t>Hidden</a:t></a:r>
    </a:p></c:rich>"#;
    chart.content = format!("{}{}{}", &source[..start], rich, &source[end..]).into_bytes();
    let input = serialize_zip_archive(&entries);
    let mut book = Spreadsheet::import_xlsx(&input, LIMIT).unwrap();
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), input);
    for stage in 0..3 {
        let before = book.to_json();
        let chart = book.options.drawings[&0].charts.values().next().unwrap();
        let svg = root(&book.render_chart(0, chart, [800., 480.], LIMIT).unwrap());
        for class in ["drawing-underline", "drawing-strike"] {
            let paths = paths(&svg, class);
            assert_eq!(
                paths.len(),
                2,
                "{stage}: foreground and one effect mask only"
            );
            assert_eq!(attr(paths[0], "stroke"), Some("black"));
            assert_eq!(attr(paths[0], "stroke-opacity"), Some("1"));
            assert_eq!(attr(paths[1], "stroke"), Some("#C93434"));
            assert_eq!(attr(paths[1], "stroke-opacity"), Some("0.500000"));
        }
        let groups = walk(&svg);
        assert_eq!(
            groups
                .iter()
                .filter(|e| attr(e, "data-text-effect") == Some("glow"))
                .count(),
            1
        );
        assert!(groups
            .iter()
            .any(|e| e.tag == "g" && attr(e, "opacity") == Some("0.500000")));
        assert_eq!(book.to_json(), before);
        assert!(book.render_chart(0, chart, [800., 480.], 128).is_err());
        if stage == 0 {
            book = Spreadsheet::from_json(&before, LIMIT).unwrap();
            book.edit(&[(0, 20, 0, "Independent edit")], LIMIT).unwrap();
        } else if stage == 1 {
            book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        }
    }
}

#[test]
fn decorated_excel_fixture_keeps_run_decorations_after_edit_and_reopen() {
    let input = include_bytes!("../fixtures/charts/chart_decorated_labels.xlsx");
    let mut book = Spreadsheet::import_xlsx(input, LIMIT).unwrap();
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), input);
    for stage in 0..3 {
        let chart = book.options.drawings[&0].charts.values().next().unwrap();
        let svg = root(&book.render_chart(0, chart, [800., 480.], LIMIT).unwrap());
        let under = paths(&svg, "drawing-underline");
        let revenue = under
            .iter()
            .find(|p| attr(p, "stroke") == Some("#C93434"))
            .unwrap();
        assert_eq!(attr(revenue, "d").unwrap().matches('M').count(), 2);
        let blue = under
            .iter()
            .find(|p| attr(p, "stroke") == Some("#2760C5"))
            .unwrap();
        assert!(attr(blue, "d").unwrap().contains('Q'));
        assert_eq!(attr(blue, "stroke-opacity"), Some("0.650000"));
        assert!(under
            .iter()
            .any(|p| !attr(p, "stroke-dasharray").unwrap().is_empty()));
        assert!(walk(&svg)
            .iter()
            .any(|e| attr(e, "text-decoration") == Some("line-through")));
        if stage == 0 {
            book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
            book.edit(&[(0, 0, 0, "12")], LIMIT).unwrap();
        } else if stage == 1 {
            book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        }
    }
}
