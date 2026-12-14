use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::{DrawingCoordinates, Spreadsheet},
};
use std::collections::BTreeSet;
const LIMIT: usize = 64 * 1024 * 1024;

fn fixture(properties: &str, text: &str) -> Spreadsheet {
    let mut parts = parse_zip_archive(include_bytes!("../fixtures/drawings/textbox01.xlsx")).unwrap();
    let part = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let xml = String::from_utf8(part.content.clone()).unwrap();
    part.content = xml
        .replace("<a:r>", &format!("<a:r><a:rPr sz=\"1800\" {properties}/>"))
        .replace("This is some text", text)
        .into_bytes();
    Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap()
}
fn render(book: &Spreadsheet) -> String {
    let sheet = &book.sheets[0];
    let coordinates = DrawingCoordinates::new(
        &sheet.columns,
        &sheet.rows,
        [48., 12.75],
        &BTreeSet::new(),
        &mut { LIMIT },
    )
    .unwrap();
    sheet
        .drawing
        .as_ref()
        .unwrap()
        .render(book, 0, &coordinates, [0., 0., 4000., 6000.], false, &mut {
            LIMIT
        })
        .unwrap()[0]
        .svg
        .clone()
        .unwrap()
}
fn paths<'a>(svg: &'a str, class: &str) -> Vec<&'a str> {
    svg.split("<path ")
        .skip(1)
        .map(|s| s.split("/>").next().unwrap())
        .filter(|s| s.contains(&format!("class=\"{class}\"")))
        .collect()
}
fn attribute<'a>(node: &'a str, name: &str) -> &'a str {
    node.split_once(&format!("{name}=\""))
        .unwrap()
        .1
        .split('"')
        .next()
        .unwrap()
}

#[test]
fn double_underline_and_strike_are_independent_and_keep_font_geometry() {
    for (underline, strike, underlines, strikes) in [
        ("dbl", "dblStrike", 2, 2),
        ("dbl", "sngStrike", 2, 0),
        ("sng", "dblStrike", 0, 2),
    ] {
        let svg = render(&fixture(
            &format!(r#"u="{underline}" strike="{strike}""#),
            "Test",
        ));
        let under = paths(&svg, "drawing-underline");
        let through = paths(&svg, "drawing-strike");
        assert_eq!(
            under
                .iter()
                .map(|p| attribute(p, "d").matches('M').count())
                .sum::<usize>(),
            underlines,
            "{svg}"
        );
        assert_eq!(
            through
                .iter()
                .map(|p| attribute(p, "d").matches('M').count())
                .sum::<usize>(),
            strikes,
            "{svg}"
        );
        let baseline: f64 = attribute(svg.split("<text ").nth(1).unwrap(), "y")
            .parse()
            .unwrap();
        for (paths, below) in [(under, true), (through, false)] {
            for path in paths {
                let ys: Vec<f64> = attribute(path, "d")
                    .split('M')
                    .skip(1)
                    .map(|segment| segment.split_whitespace().nth(1).unwrap().parse().unwrap())
                    .collect();
                assert!(ys.windows(2).all(|pair| pair[1] > pair[0]));
                assert!(
                    ys.iter()
                        .all(|y| if below { *y > baseline } else { *y < baseline })
                );
            }
        }
        if strike == "sngStrike" {
            assert!(svg.contains(r#"text-decoration="line-through""#));
        }
        if underline == "sng" {
            assert!(svg.contains(r#"text-decoration="underline""#));
        }
    }
}

#[test]
fn dotted_dashed_and_heavy_styles_have_distinct_patterns() {
    for style in ["dotted", "dash", "dashLong", "dotDash", "dotDotDash"] {
        let plain = render(&fixture(&format!(r#"u="{style}""#), "Test"));
        let heavy = render(&fixture(&format!(r#"u="{style}Heavy""#), "Test"));
        let plain = paths(&plain, "drawing-underline")[0];
        let heavy = paths(&heavy, "drawing-underline")[0];
        let thickness: f64 = attribute(plain, "stroke-width").parse().unwrap();
        assert!(attribute(heavy, "stroke-width").parse::<f64>().unwrap() >= thickness * 1.9);
        let pattern: Vec<f64> = attribute(plain, "stroke-dasharray")
            .split_whitespace()
            .map(|s| s.parse().unwrap())
            .collect();
        assert!(pattern.iter().all(|n| *n > 0.));
        assert_eq!(
            pattern.len(),
            match style {
                "dotDash" => 4,
                "dotDotDash" => 6,
                _ => 2,
            }
        );
        if style == "dotted" {
            assert_eq!(pattern[0], pattern[1]);
        } else if style.starts_with("dash") {
            assert!(pattern[0] >= thickness * if style == "dashLong" { 5.9 } else { 3.9 });
        }
    }
}

#[test]
fn waves_and_word_underlines_do_not_become_solid_lines() {
    for (style, count) in [("wavy", 1), ("wavyHeavy", 1), ("wavyDbl", 2)] {
        let svg = render(&fixture(&format!(r#"u="{style}""#), "Test"));
        let paths = paths(&svg, "drawing-underline");
        assert_eq!(paths.len(), 1, "{svg}");
        let path = attribute(paths[0], "d");
        assert_eq!(path.matches('M').count(), count);
        assert!(
            path.matches('Q').count() > 2,
            "waves must have alternating curves: {path}"
        );
    }
    let svg = render(&fixture(r#"u="words""#, "  First  second  "));
    let paths = paths(&svg, "drawing-underline");
    assert_eq!(paths.len(), 1, "{svg}");
    let segments: Vec<Vec<f64>> = attribute(paths[0], "d")
        .split('M')
        .skip(1)
        .map(|s| {
            s.split_whitespace()
                .filter_map(|n| n.strip_prefix('H').unwrap_or(n).parse().ok())
                .collect()
        })
        .collect();
    assert_eq!(segments.len(), 2, "{svg}");
    assert!(segments[0][0] > 0. && segments[1][0] > segments[0][2]);
    assert_eq!(segments[0][1], segments[1][1]);
}

#[test]
fn decorations_survive_json_excel_and_unrelated_edits_without_rewriting_the_source() {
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
        let book = fixture(&format!(r#"u="{style}" strike="dblStrike""#), "Test");
        let original = book.to_json();
        let bytes = book.export_xlsx(LIMIT).unwrap();
        let expected = render(&book);
        assert_eq!(book.to_json(), original);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
        let mut reopened = Spreadsheet::from_json(&original, LIMIT).unwrap();
        reopened.edit(&[(0, 0, 0, "Changed")], LIMIT).unwrap();
        assert_eq!(render(&reopened), expected);
        let excel = Spreadsheet::import_xlsx(&reopened.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(render(&excel), expected);
    }
}

#[test]
fn inherited_decorations_can_be_cleared_and_keep_run_colour_and_opacity() {
    let source = fixture("", "Test").export_xlsx(LIMIT).unwrap();
    let mut parts = parse_zip_archive(&source).unwrap();
    let part = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let xml = String::from_utf8(part.content.clone()).unwrap();
    let start = xml.find("<xdr:txBody>").unwrap();
    let end = xml.find("</xdr:txBody>").unwrap() + "</xdr:txBody>".len();
    let body = r#"<xdr:txBody><a:bodyPr/><a:lstStyle><a:defPPr><a:defRPr u="dbl" strike="dblStrike"/></a:defPPr></a:lstStyle><a:p><a:r><a:rPr sz="1800"><a:solidFill><a:srgbClr val="C0504D"><a:alpha val="50000"/></a:srgbClr></a:solidFill></a:rPr><a:t>First</a:t></a:r><a:r><a:rPr u="none" strike="noStrike"/><a:t>Plain</a:t></a:r><a:r><a:rPr><a:noFill/></a:rPr><a:t>Hidden</a:t></a:r></a:p></xdr:txBody>"#;
    let mut xml = xml;
    xml.replace_range(start..end, body);
    part.content = xml.into_bytes();
    let book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    let svg = render(&book);
    for class in ["drawing-underline", "drawing-strike"] {
        let paths = paths(&svg, class);
        assert_eq!(paths.len(), 1, "{svg}");
        assert_eq!(attribute(paths[0], "stroke"), "#C0504D");
        assert_eq!(attribute(paths[0], "stroke-opacity"), "0.500000");
    }
    assert!(svg.contains(">Plain</text>"));
    assert!(svg.contains(">Hidden</text>"));
}
