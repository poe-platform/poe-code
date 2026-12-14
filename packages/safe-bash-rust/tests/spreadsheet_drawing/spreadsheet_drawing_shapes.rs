use safe_bash_rust::commands::spreadsheet::{DrawingCoordinates, Spreadsheet};
use safe_bash_rust::vfs::fuse_runtime::*;
use std::collections::BTreeSet;

const LIMIT: usize = 64 * 1024 * 1024;

fn render(
    book: &Spreadsheet,
    sheet: usize,
) -> Vec<safe_bash_rust::commands::spreadsheet::RenderedDrawing> {
    let source = &book.sheets[sheet];
    let coordinates = DrawingCoordinates::new(
        &source.columns,
        &source.rows,
        [
            source.default_column_width.unwrap_or(48.),
            source.default_row_height.unwrap_or(12.75),
        ],
        &BTreeSet::new(),
        &mut { LIMIT },
    )
    .unwrap();
    source
        .drawing
        .as_ref()
        .unwrap()
        .render(
            book,
            sheet,
            &coordinates,
            [0., 0., 4000., 6000.],
            false,
            &mut { LIMIT },
        )
        .unwrap()
}

#[test]
fn original_textbox_renders_its_text_and_shape_without_changing_the_workbook() {
    let bytes = include_bytes!("../fixtures/drawings/textbox01.xlsx");
    let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    let original = book.to_json();
    let views = render(&book, 0);
    assert_eq!(views.len(), 1);
    // Half the one-pixel outline plus one antialiasing pixel surrounds the anchor.
    assert_eq!(views[0].bounds, [254.5, 158.5, 195., 123.]);
    assert_eq!(views[0].label, "TextBox 1");
    let svg = views[0].svg.as_ref().unwrap();
    assert!(svg.contains("This is some text"), "{svg}");
    assert!(svg.contains("<path") || svg.contains("<rect"), "{svg}");
    assert_eq!(book.to_json(), original);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
}

#[test]
fn original_xlsxwriter_textbox_suite_renders_every_drawing() {
    // All original Excel comparison workbooks for XlsxWriter's text-box suite.
    for number in 1..=43 {
        let path = format!(
            "{}/tests/fixtures/drawings/textbox{number:02}.xlsx",
            env!("CARGO_MANIFEST_DIR")
        );
        let bytes = std::fs::read(path).unwrap();
        let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        for sheet in 0..book.sheets.len() {
            if book.sheets[sheet].drawing.is_none() {
                continue;
            }
            let views = render(&book, sheet);
            assert!(!views.is_empty(), "textbox{number:02} sheet{sheet}");
            for view in views {
                assert!(
                    view.svg.is_ok(),
                    "textbox{number:02} sheet{sheet}: {}: {:?}",
                    view.label,
                    view.svg
                );
            }
        }
    }
}

#[test]
fn linked_textboxes_read_live_cells_and_follow_structural_edits() {
    let mut book =
        Spreadsheet::import_xlsx(include_bytes!("../fixtures/drawings/textbox32.xlsx"), LIMIT)
            .unwrap();
    book.edit(&[(1, 0, 0, "Updated forecast")], LIMIT).unwrap();
    assert!(
        render(&book, 0)[0]
            .svg
            .as_ref()
            .unwrap()
            .contains("Updated forecast")
    );
    book.rename_sheet(1, "New forecast", LIMIT).unwrap();
    assert!(
        render(&book, 0)[0]
            .svg
            .as_ref()
            .unwrap()
            .contains("Updated forecast")
    );
    let reopened = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    assert!(
        render(&reopened, 0)[0]
            .svg
            .as_ref()
            .unwrap()
            .contains("Updated forecast")
    );
}

fn fixture(number: usize) -> Spreadsheet {
    let path = format!(
        "{}/tests/fixtures/drawings/textbox{number:02}.xlsx",
        env!("CARGO_MANIFEST_DIR")
    );
    Spreadsheet::import_xlsx(&std::fs::read(path).unwrap(), LIMIT).unwrap()
}

#[test]
fn original_xlsxwriter_fill_outline_and_font_options_are_visible() {
    // Expectations from the unchanged upstream test_textbox11..26.py inputs.
    for (number, expected) in [
        (11, vec![r##"fill="#FF0000""##]),
        (12, vec![r#"fill="none""#]),
        (
            13,
            vec![
                r##"stroke="#FF0000""##,
                r#"stroke-width="2.667""#,
                r#"stroke-dasharray="2.667 2.667""#,
            ],
        ),
        (14, vec![r#"stroke="none""#]),
        (
            19,
            vec![
                "<linearGradient",
                r##"stop-color="#DDEBCF""##,
                r##"stop-color="#9CB86E""##,
                r##"stop-color="#156B13""##,
            ],
        ),
        (20, vec![r#"font-weight="700""#]),
        (
            21,
            vec![
                r#"font-size="16.000""#,
                r#"font-weight="700""#,
                r#"font-style="italic""#,
                r#"text-decoration="underline""#,
            ],
        ),
        (22, vec![r#"font-family="Arial,"#]),
        (23, vec![r##"fill="#FF0000""##]),
        (25, vec![r#"stroke-width="4.333""#]),
        (26, vec![r#"font-size="15.333""#]),
        (34, vec!["rotate(-90)"]),
        (35, vec!["rotate(90)"]),
    ] {
        let views = render(&fixture(number), 0);
        let svg = views[0].svg.as_ref().unwrap();
        for expected in expected {
            assert!(
                svg.contains(expected),
                "textbox{number:02}: missing {expected}: {svg}"
            );
        }
    }
    let empty = render(&fixture(10), 0);
    assert!(!empty[0].svg.as_ref().unwrap().contains("<text "));
    let paragraphs = render(&fixture(7), 0);
    let svg = paragraphs[0].svg.as_ref().unwrap();
    assert!(svg.contains("This is some text") && svg.contains("and some more text"));
}

#[test]
fn original_alignment_and_vertical_text_change_layout() {
    fn first_text(svg: &str, attribute: &str) -> f64 {
        let start = svg.find("<text ").unwrap();
        let text = &svg[start..];
        let key = format!("{attribute}=\"");
        let at = text.find(&key).unwrap() + key.len();
        text[at..].split('"').next().unwrap().parse().unwrap()
    }
    let top = render(&fixture(1), 0)[0].svg.clone().unwrap();
    let center = render(&fixture(16), 0)[0].svg.clone().unwrap();
    let bottom = render(&fixture(17), 0)[0].svg.clone().unwrap();
    assert!(first_text(&top, "y") < first_text(&center, "y"));
    assert!(first_text(&center, "y") < first_text(&bottom, "y"));
    let centered = render(&fixture(15), 0)[0].svg.clone().unwrap();
    assert!(first_text(&centered, "x") > first_text(&top, "x"));
    let stacked = render(&fixture(33), 0)[0].svg.clone().unwrap();
    assert!(stacked.matches("<text ").count() > 10);
    assert!(!stacked.contains("rotate(90)"));
}

#[test]
fn live_linked_text_is_escaped_formatted_and_never_mutates_authored_xml() {
    let mut book = fixture(32);
    book.edit(&[(1, 0, 0, "<script>alert('x')</script>&forecast")], LIMIT)
        .unwrap();
    let before = book.to_json();
    let svg = render(&book, 0)[0].svg.clone().unwrap();
    assert!(!svg.contains("<script"));
    assert!(svg.contains("&lt;script&gt;"));
    assert_eq!(book.to_json(), before);
    book.edit_axis(1, false, 0, 1, LIMIT).unwrap();
    assert!(
        render(&book, 0)[0]
            .svg
            .as_ref()
            .unwrap()
            .contains("&lt;script&gt;")
    );
    book.delete_sheet(1, LIMIT).unwrap();
    assert!(render(&book, 0)[0].svg.as_ref().unwrap().contains("#REF!"));
}

#[test]
fn colors_unicode_and_malformed_shapes_have_bounded_safe_output() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let original = include_bytes!("../fixtures/drawings/textbox01.xlsx");
    let altered = |before: &str, after: &str| {
        let mut parts = parse_zip_archive(original).unwrap();
        let part = parts
            .iter_mut()
            .find(|p| p.name == "xl/drawings/drawing1.xml")
            .unwrap();
        let xml = String::from_utf8(part.content.clone()).unwrap();
        assert!(xml.contains(before));
        part.content = xml.replace(before, after).into_bytes();
        Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap()
    };
    let book = altered("This is some text", "&lt;unsafe&gt;&amp; 你好 👩‍💻 é");
    let svg = render(&book, 0)[0].svg.clone().unwrap();
    assert!(
        svg.contains("&lt;unsafe&gt;&amp;")
            && svg.contains("你好")
            && svg.contains("👩‍💻")
            && svg.contains("é"),
        "{svg}"
    );
    assert!(!svg.contains("<unsafe>"));
    let book = altered("prst=\"rect\"", "prst=\"unknown\"");
    assert!(
        render(&book, 0)[0]
            .svg
            .as_ref()
            .unwrap_err()
            .contains("geometry")
    );
    let book = altered("<a:r>", "<a:r><a:rPr sz=\"NaN\"/>");
    assert!(render(&book, 0)[0].svg.is_err());
    let book = fixture(1);
    let coordinates = DrawingCoordinates::new(
        &book.sheets[0].columns,
        &book.sheets[0].rows,
        [48., 15.],
        &BTreeSet::new(),
        &mut { LIMIT },
    )
    .unwrap();
    assert!(
        book.sheets[0]
            .drawing
            .as_ref()
            .unwrap()
            .render(
                &book,
                0,
                &coordinates,
                [0., 0., 1000., 1000.],
                false,
                &mut 0
            )
            .is_err()
    );
}

#[test]
fn transparent_default_text_tracks_system_theme_and_authored_fills_override_preview_css() {
    let transparent = render(&fixture(12), 0)[0].svg.clone().unwrap();
    assert!(
        transparent.contains("@media(prefers-color-scheme:dark)"),
        "{transparent}"
    );
    assert!(
        transparent.contains("--drawing-ink:#000000"),
        "{transparent}"
    );
    assert!(
        transparent.contains("--drawing-ink:#EEEEEE"),
        "{transparent}"
    );
    assert!(
        transparent.contains("style=\"fill:var(--drawing-ink)\""),
        "{transparent}"
    );
    let opaque = render(&fixture(1), 0)[0].svg.clone().unwrap();
    assert!(!opaque.contains("CanvasText"));
    assert!(opaque.contains("style=\"fill:#000000\""));
    let red = render(&fixture(23), 0)[0].svg.clone().unwrap();
    assert!(red.contains("style=\"fill:#FF0000\""));
}

#[test]
fn imported_ellipse_renders_its_geometry_instead_of_a_placeholder() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts = parse_zip_archive(include_bytes!("../fixtures/drawings/textbox01.xlsx")).unwrap();
    let part = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    part.content = String::from_utf8(part.content.clone())
        .unwrap()
        .replace("prst=\"rect\"", "prst=\"ellipse\"")
        .into_bytes();
    let book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    let before = book.to_json();
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().expect("Ellipse must render");
    assert!(svg.contains("<path"), "{svg}");
    assert!(svg.contains("This is some text"), "{svg}");
    assert_eq!(book.to_json(), before);
}

#[test]
fn every_poi_preset_displays_and_preserves_authored_excel() {
    use office_package_rust::xml::{Node, parse};
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let presets = parse(
        include_str!("../../../office-package-rust/src/presetShapeDefinitions.xml"),
        None,
        None,
    )
    .unwrap();
    let root = presets
        .nodes
        .iter()
        .find_map(|node| {
            if let Node::Element(node) = node {
                Some(node)
            } else {
                None
            }
        })
        .unwrap();
    let original = include_bytes!("../fixtures/drawings/textbox01.xlsx");
    let mut count = 0;
    for node in &root.children {
        let Node::Element(preset) = node else {
            continue;
        };
        let mut parts = parse_zip_archive(original).unwrap();
        let part = parts
            .iter_mut()
            .find(|p| p.name == "xl/drawings/drawing1.xml")
            .unwrap();
        part.content = String::from_utf8(part.content.clone())
            .unwrap()
            .replace("prst=\"rect\"", &format!("prst=\"{}\"", preset.tag))
            .into_bytes();
        let bytes = serialize_zip_archive(&parts);
        let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        let before = book.to_json();
        let views = render(&book, 0);
        assert_eq!(views.len(), 1, "{}", preset.tag);
        assert!(views[0].svg.is_ok(), "{}: {:?}", preset.tag, views[0].svg);
        assert_eq!(book.to_json(), before);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
        count += 1;
    }
    assert_eq!(count, 187);
}

#[test]
fn custom_geometry_renders_separate_paint_and_its_text_region() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts = parse_zip_archive(include_bytes!("../fixtures/drawings/textbox01.xlsx")).unwrap();
    let part = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let custom = r#"<a:custGeom><a:rect l="457200" t="95250" r="1828800" b="1143000"/><a:pathLst>
        <a:path w="192" h="120" fill="lightenLess" stroke="0"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="192" y="0"/></a:lnTo><a:lnTo><a:pt x="0" y="120"/></a:lnTo><a:close/></a:path>
        <a:path w="192" h="120" fill="none"><a:moveTo><a:pt x="192" y="120"/></a:moveTo><a:cubicBezTo><a:pt x="0" y="0"/><a:pt x="0" y="120"/><a:pt x="192" y="0"/></a:cubicBezTo></a:path></a:pathLst></a:custGeom>"#;
    part.content = String::from_utf8(part.content.clone())
        .unwrap()
        .replace(r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>"#, custom)
        .into_bytes();
    let book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    let svg = render(&book, 0)[0].svg.clone().unwrap();
    assert!(svg.contains("feComponentTransfer"), "{svg}");
    assert!(
        svg.contains("C0.000000 0.000000 0.000000 120.000000 192.000000 0.000000"),
        "{svg}"
    );
    assert!(svg.contains("translate(57.600 14.800)"), "{svg}");
    assert!(svg.contains(r#"fill="none" fill-rule="evenodd""#), "{svg}");
}

#[test]
fn geometry_outside_the_anchor_is_visible_and_follows_flips_and_rotation() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let custom = r#"<a:custGeom><a:pathLst><a:path w="192" h="120"><a:moveTo><a:pt x="-96" y="0"/></a:moveTo><a:lnTo><a:pt x="192" y="0"/></a:lnTo><a:lnTo><a:pt x="192" y="120"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>"#;
    for (transform, expected) in [
        ("", [158.5, 158.5, 291., 123.]),
        (" flipH=\"1\"", [254.5, 158.5, 291., 123.]),
        (" rot=\"5400000\"", [290.5, 26.5, 123., 291.]),
    ] {
        let mut parts =
            parse_zip_archive(include_bytes!("../fixtures/drawings/textbox01.xlsx")).unwrap();
        let part = parts
            .iter_mut()
            .find(|p| p.name == "xl/drawings/drawing1.xml")
            .unwrap();
        part.content = String::from_utf8(part.content.clone())
            .unwrap()
            .replace(r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>"#, custom)
            .replace("<a:xfrm>", &format!("<a:xfrm{transform}>"))
            .into_bytes();
        let book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
        let views = render(&book, 0);
        for (actual, expected) in views[0].bounds.into_iter().zip(expected) {
            assert!(
                (actual - expected).abs() < 1e-8,
                "{transform}: {:?}",
                views[0].bounds
            );
        }
        let coordinates = DrawingCoordinates::new(
            &book.sheets[0].columns,
            &book.sheets[0].rows,
            [48., 15.],
            &BTreeSet::new(),
            &mut { LIMIT },
        )
        .unwrap();
        let views = book.sheets[0]
            .drawing
            .as_ref()
            .unwrap()
            .render(
                &book,
                0,
                &coordinates,
                [expected[0] + 1., expected[1] + 1., 1., 1.],
                false,
                &mut { LIMIT },
            )
            .unwrap();
        assert_eq!(views.len(), 1);
        assert!(views[0].svg.is_ok());
    }
}

#[test]
fn gallery_renders_all_presets_in_one_bounded_batch() {
    let bytes = include_bytes!("../fixtures/drawings/preset-geometry.xlsx");
    let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    let before = book.to_json();
    let coordinates = DrawingCoordinates::new(
        &book.sheets[0].columns,
        &book.sheets[0].rows,
        [48., 15.],
        &BTreeSet::new(),
        &mut { LIMIT },
    )
    .unwrap();
    let views = book.sheets[0]
        .drawing
        .as_ref()
        .unwrap()
        .render(
            &book,
            0,
            &coordinates,
            [0., 0., 2000., 10000.],
            false,
            &mut { LIMIT },
        )
        .unwrap();
    assert_eq!(views.len(), 187);
    for view in views {
        assert!(view.svg.is_ok(), "{}: {:?}", view.label, view.svg);
    }
    assert_eq!(book.to_json(), before);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
}

fn theme_shape(properties: &str, references: &str) -> Spreadsheet {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts = parse_zip_archive(include_bytes!("../fixtures/drawings/textbox01.xlsx")).unwrap();
    let drawing = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    drawing.content = format!(r#"<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:absoluteAnchor><xdr:pos x="0" y="0"/><xdr:ext cx="1828800" cy="1143000"/><xdr:sp><xdr:nvSpPr><xdr:cNvPr id="1" name="Theme shape"/><xdr:cNvSpPr/></xdr:nvSpPr><xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>{properties}</xdr:spPr><xdr:style>{references}</xdr:style></xdr:sp><xdr:clientData/></xdr:absoluteAnchor></xdr:wsDr>"#).into_bytes();
    Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap()
}

#[test]
fn theme_references_supply_shape_fill_and_outline_without_changing_the_document() {
    let book = theme_shape(
        "",
        r#"<a:fillRef idx="1"><a:schemeClr val="accent2"/></a:fillRef><a:lnRef idx="2"><a:schemeClr val="accent1"/></a:lnRef>"#,
    );
    let before = book.to_json();
    let excel = book.export_xlsx(LIMIT).unwrap();
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    assert!(svg.contains("fill=\"#C0504D\""), "{svg}");
    assert!(svg.contains("stroke=\"#4F81BD\""), "{svg}");
    assert!(svg.contains("stroke-width=\"2.667\""), "{svg}");
    assert_eq!(book.to_json(), before);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), excel);
}

#[test]
fn direct_shape_paint_and_line_fields_override_their_theme_independently() {
    let references = r#"<a:fillRef idx="1"><a:schemeClr val="accent2"/></a:fillRef><a:lnRef idx="2"><a:schemeClr val="accent1"/></a:lnRef>"#;
    let book = theme_shape(
        r#"<a:noFill/><a:ln w="38100"><a:prstDash val="dash"/></a:ln>"#,
        references,
    );
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    assert!(svg.contains("fill=\"none\""), "{svg}");
    assert!(svg.contains("stroke=\"#4F81BD\""), "{svg}");
    assert!(svg.contains("stroke-width=\"4.000\""), "{svg}");
    assert!(svg.contains("stroke-dasharray=\"16.000 12.000\""), "{svg}");
    let book = theme_shape(
        r#"<a:solidFill><a:srgbClr val="123456"/></a:solidFill><a:ln><a:noFill/></a:ln>"#,
        references,
    );
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    assert!(svg.contains("fill=\"#123456\""), "{svg}");
    assert!(svg.contains("stroke=\"none\""), "{svg}");
}

#[test]
fn theme_gradients_background_indices_and_placeholder_transforms_are_resolved() {
    for index in [2, 3] {
        let book = theme_shape(
            "",
            &format!(r#"<a:fillRef idx="{index}"><a:schemeClr val="accent2"/></a:fillRef>"#),
        );
        let views = render(&book, 0);
        let svg = views[0].svg.as_ref().unwrap();
        assert!(svg.contains("<linearGradient"), "{svg}");
        assert_eq!(svg.matches("<stop ").count(), 3, "{svg}");
    }
    let book = theme_shape(
        "",
        r#"<a:fillRef idx="1001"><a:schemeClr val="accent2"><a:alpha val="50000"/></a:schemeClr></a:fillRef>"#,
    );
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    assert!(svg.contains("fill=\"#C0504D\""), "{svg}");
    assert!(svg.contains("fill-opacity=\"0.500000\""), "{svg}");
    for index in [0, 1000] {
        let book = theme_shape(
            "",
            &format!(r#"<a:fillRef idx="{index}"><a:schemeClr val="accent2"/></a:fillRef>"#),
        );
        let views = render(&book, 0);
        let svg = views[0].svg.as_ref().unwrap();
        assert!(svg.contains("fill=\"none\""), "{svg}");
    }
}

#[test]
fn drawing_theme_colors_keep_linear_shade_tint_and_hsl_saturation() {
    // Apache POI DrawPaint applies shade/tint in scRGB and saturation in HSL.
    for (color, transform, expected) in [
        ("808080", r#"<a:shade val="50000"/>"#, "#5C5C5C"),
        ("808080", r#"<a:tint val="50000"/>"#, "#CDCDCD"),
        ("FF0000", r#"<a:satMod val="50000"/>"#, "#BF4040"),
        ("FF0000", r#"<a:satMod val="0"/>"#, "#808080"),
    ] {
        let book = theme_shape(
            &format!(
                r#"<a:solidFill><a:srgbClr val="{color}">{transform}</a:srgbClr></a:solidFill>"#
            ),
            "",
        );
        let views = render(&book, 0);
        let svg = views[0].svg.as_ref().unwrap();
        assert!(svg.contains(&format!("fill=\"{expected}\"")), "{svg}");
    }
    // TestXSLFColor.testSchemeColor, same original Office theme reference values.
    for (name, expected) in [
        ("accent2", "#C0504D"),
        ("lt1", "#FFFFFF"),
        ("dk1", "#000000"),
    ] {
        let book = theme_shape(
            "",
            &format!(r#"<a:fillRef idx="1"><a:schemeClr val="{name}"/></a:fillRef>"#),
        );
        let views = render(&book, 0);
        let svg = views[0].svg.as_ref().unwrap();
        assert!(svg.contains(&format!("fill=\"{expected}\"")), "{svg}");
    }
}

#[test]
fn invalid_theme_references_are_visible_errors_and_leave_the_package_intact() {
    for index in ["-1", "bad", "4", "1004", "4294967296"] {
        let book = theme_shape(
            "",
            &format!(r#"<a:fillRef idx="{index}"><a:schemeClr val="accent2"/></a:fillRef>"#),
        );
        let before = book.to_json();
        let excel = book.export_xlsx(LIMIT).unwrap();
        assert!(render(&book, 0)[0].svg.is_err(), "{index}");
        assert_eq!(book.to_json(), before);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), excel);
    }
}

#[test]
fn explicit_complete_shape_paint_does_not_depend_on_an_unused_theme_style() {
    let book = theme_shape(
        r#"<a:solidFill><a:srgbClr val="123456"/></a:solidFill><a:ln><a:noFill/></a:ln>"#,
        r#"<a:fillRef idx="99"><a:schemeClr val="accent2"/></a:fillRef><a:lnRef idx="99"><a:schemeClr val="accent1"/></a:lnRef>"#,
    );
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    assert!(svg.contains("fill=\"#123456\""), "{svg}");
    assert!(svg.contains("stroke=\"none\""), "{svg}");
}

#[test]
fn inherited_theme_fixture_renders_all_shapes_and_retains_exact_excel() {
    let bytes = include_bytes!("../fixtures/drawings/theme-style.xlsx");
    let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    let before = book.to_json();
    let views = render(&book, 0);
    assert_eq!(views.len(), 6);
    for view in views {
        assert!(view.svg.is_ok(), "{}: {:?}", view.label, view.svg);
    }
    assert_eq!(book.to_json(), before);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
}

fn font_shape(number: usize, reference: &str, body: Option<&str>) -> Spreadsheet {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let path = format!(
        "{}/tests/fixtures/drawings/textbox{number:02}.xlsx",
        env!("CARGO_MANIFEST_DIR")
    );
    let mut parts = parse_zip_archive(&std::fs::read(path).unwrap()).unwrap();
    let part = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let mut xml = String::from_utf8(part.content.clone()).unwrap();
    let start = xml.find("<a:fontRef ").unwrap();
    let end = start + xml[start..].find("</a:fontRef>").unwrap() + "</a:fontRef>".len();
    xml.replace_range(start..end, reference);
    if let Some(body) = body {
        let start = xml.find("<xdr:txBody>").unwrap();
        let end = start + xml[start..].find("</xdr:txBody>").unwrap() + "</xdr:txBody>".len();
        xml.replace_range(start..end, body);
    }
    part.content = xml.into_bytes();
    Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap()
}

#[test]
fn shape_font_reference_inherits_major_family_and_authored_color_without_mutation() {
    let book = font_shape(
        1,
        r#"<a:fontRef idx="major"><a:schemeClr val="accent2"/></a:fontRef>"#,
        None,
    );
    let before = book.to_json();
    let bytes = book.export_xlsx(LIMIT).unwrap();
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    assert!(
        svg.contains("font-family=\"Cambria,Times New Roman,serif\""),
        "{svg}"
    );
    assert!(svg.contains("style=\"fill:#C0504D\""), "{svg}");
    assert_eq!(book.to_json(), before);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
}

#[test]
fn theme_font_aliases_and_run_overrides_follow_the_inheritance_order() {
    let reference = r#"<a:fontRef idx="major"><a:schemeClr val="accent2"/></a:fontRef>"#;
    for (family, expected) in [
        ("+mj-lt", "Cambria,Times New Roman,serif"),
        ("+mn-lt", "Calibri,Arial,sans-serif"),
        ("Arial", "Arial,Arial,sans-serif"),
        ("Courier New", "Courier New,Courier New,monospace"),
    ] {
        let body = format!(
            r#"<xdr:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr><a:latin typeface="{family}"/><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:rPr><a:t>Override</a:t></a:r></a:p></xdr:txBody>"#
        );
        let book = font_shape(1, reference, Some(&body));
        let views = render(&book, 0);
        let svg = views[0].svg.as_ref().unwrap();
        assert!(
            svg.contains(&format!("font-family=\"{expected}\"")),
            "{svg}"
        );
        // Apache POI TestXSLFTextRun.testRunProperties: explicit Arial and red override defaults.
        assert!(svg.contains("style=\"fill:#FF0000\""), "{svg}");
    }
}

#[test]
fn font_placeholder_color_uses_the_reference_and_keeps_run_transparency() {
    let book = font_shape(
        1,
        r#"<a:fontRef idx="minor"><a:schemeClr val="accent2"/></a:fontRef>"#,
        Some(
            r#"<xdr:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr><a:solidFill><a:schemeClr val="phClr"><a:alpha val="50000"/></a:schemeClr></a:solidFill></a:rPr><a:t>Half</a:t></a:r><a:r><a:rPr><a:noFill/></a:rPr><a:t>Hidden</a:t></a:r></a:p></xdr:txBody>"#,
        ),
    );
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    assert!(
        svg.contains("fill=\"#C0504D\" fill-opacity=\"0.500000\""),
        "{svg}"
    );
    assert!(svg.contains("style=\"fill:none\""), "{svg}");
}

#[test]
fn paragraph_level_defaults_override_shape_fonts_and_direct_runs_override_levels() {
    let book = font_shape(
        1,
        r#"<a:fontRef idx="major"><a:schemeClr val="accent2"/></a:fontRef>"#,
        Some(
            r#"<xdr:txBody><a:bodyPr/><a:lstStyle><a:defPPr><a:defRPr sz="1500"/></a:defPPr><a:lvl1pPr><a:defRPr><a:latin typeface="Arial"/></a:defRPr></a:lvl1pPr><a:lvl3pPr><a:defRPr><a:latin typeface="+mn-lt"/><a:solidFill><a:srgbClr val="008000"/></a:solidFill></a:defRPr></a:lvl3pPr></a:lstStyle><a:p><a:pPr lvl="2"/><a:r><a:t>Level three</a:t></a:r></a:p><a:p><a:pPr lvl="2"><a:defRPr><a:latin typeface="Courier New"/></a:defRPr></a:pPr><a:r><a:rPr><a:latin typeface="Arial"/></a:rPr><a:t>Run</a:t></a:r></a:p></xdr:txBody>"#,
        ),
    );
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    assert!(
        svg.contains("font-family=\"Calibri,Arial,sans-serif\""),
        "{svg}"
    );
    assert!(
        svg.contains("font-family=\"Arial,Arial,sans-serif\""),
        "{svg}"
    );
    assert!(svg.contains("font-size=\"20.000\""), "{svg}");
    assert!(svg.contains("style=\"fill:#008000\""), "{svg}");
}

#[test]
fn transparent_shape_font_defaults_remain_automatic_but_accents_stay_authored() {
    for name in ["dk1", "tx1"] {
        let book = font_shape(
            12,
            &format!(r#"<a:fontRef idx="major"><a:schemeClr val="{name}"/></a:fontRef>"#),
            None,
        );
        let views = render(&book, 0);
        let svg = views[0].svg.as_ref().unwrap();
        assert!(svg.contains("style=\"fill:var(--drawing-ink)\""), "{svg}");
        assert!(
            svg.contains("font-family=\"Cambria,Times New Roman,serif\""),
            "{svg}"
        );
    }
    let book = font_shape(
        12,
        r#"<a:fontRef idx="minor"><a:schemeClr val="accent2"/></a:fontRef>"#,
        None,
    );
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    assert!(svg.contains("style=\"fill:#C0504D\""), "{svg}");
}

#[test]
fn repeated_empty_runs_charge_inherited_font_allocations_before_copying() {
    let body = format!(
        "<xdr:txBody><a:bodyPr/><a:lstStyle/><a:p>{}</a:p></xdr:txBody>",
        "<a:r/>".repeat(4096)
    );
    let mut book = font_shape(
        1,
        r#"<a:fontRef idx="minor"><a:schemeClr val="dk1"/></a:fontRef>"#,
        Some(&body),
    );
    book.options.theme = book.options.theme.map(|s| {
        s.replace(
            "typeface=\"Calibri\"",
            &format!("typeface=\"{}\"", "F".repeat(6000)),
        )
    });
    let before = book.to_json();
    let source = &book.sheets[0];
    let coordinates = DrawingCoordinates::new(
        &source.columns,
        &source.rows,
        [48., 12.75],
        &BTreeSet::new(),
        &mut { LIMIT },
    )
    .unwrap();
    let result = source.drawing.as_ref().unwrap().render(
        &book,
        0,
        &coordinates,
        [0., 0., 1000., 1000.],
        false,
        &mut { 8 * 1024 * 1024 },
    );
    let errors = match result {
        Err(error) => vec![error],
        Ok(views) => views.into_iter().filter_map(|v| v.svg.err()).collect(),
    };
    assert!(
        errors.iter().any(|e| e.contains("limit")),
        "Expected bounded style allocation; got {errors:?}"
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn theme_script_aliases_resolve_available_faces_and_empty_faces_keep_inheritance() {
    for (alias, expected) in [
        ("+mj-ea", "Major East Asian"),
        ("+mn-ea", "Minor East Asian"),
        ("+mj-cs", "Major Complex"),
        ("+mn-cs", "Minor Complex"),
    ] {
        let body = format!(
            r#"<xdr:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr><a:latin typeface="{alias}"/></a:rPr><a:t>Face</a:t></a:r></a:p></xdr:txBody>"#
        );
        let mut book = font_shape(
            1,
            r#"<a:fontRef idx="major"><a:srgbClr val="FF0000"/></a:fontRef>"#,
            Some(&body),
        );
        book.options.theme = book.options.theme.map(|s| {
            s.replacen(
                r#"<a:ea typeface=""/>"#,
                r#"<a:ea typeface="Major East Asian"/>"#,
                1,
            )
            .replacen(
                r#"<a:ea typeface=""/>"#,
                r#"<a:ea typeface="Minor East Asian"/>"#,
                1,
            )
            .replacen(
                r#"<a:cs typeface=""/>"#,
                r#"<a:cs typeface="Major Complex"/>"#,
                1,
            )
            .replacen(
                r#"<a:cs typeface=""/>"#,
                r#"<a:cs typeface="Minor Complex"/>"#,
                1,
            )
        });
        let views = render(&book, 0);
        let svg = views[0].svg.as_ref().unwrap();
        assert!(svg.contains(&format!("font-family=\"{expected},")), "{svg}");
    }
    let body = r#"<xdr:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr><a:latin typeface="+mn-ea"/></a:rPr><a:t>Fallback</a:t></a:r></a:p></xdr:txBody>"#;
    let book = font_shape(
        1,
        r#"<a:fontRef idx="major"><a:srgbClr val="FF0000"/></a:fontRef>"#,
        Some(body),
    );
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    assert!(
        svg.contains("font-family=\"Cambria,Times New Roman,serif\""),
        "{svg}"
    );
}

#[test]
fn invalid_paragraph_font_levels_fail_without_mutating_excel() {
    for level in ["-1", "9", "1.5", "999999999999999999999999"] {
        let body = format!(
            r#"<xdr:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr lvl="{level}"/><a:r><a:t>Invalid</a:t></a:r></a:p></xdr:txBody>"#
        );
        let book = font_shape(
            1,
            r#"<a:fontRef idx="minor"><a:schemeClr val="dk1"/></a:fontRef>"#,
            Some(&body),
        );
        let before = book.to_json();
        let bytes = book.export_xlsx(LIMIT).unwrap();
        assert!(
            render(&book, 0)[0]
                .svg
                .as_ref()
                .unwrap_err()
                .contains("level")
        );
        assert_eq!(book.to_json(), before);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
    }
}

#[test]
fn inherited_text_fixture_renders_every_shape_and_retains_exact_excel() {
    let bytes = include_bytes!("../fixtures/drawings/text-style.xlsx");
    let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    let before = book.to_json();
    let views = render(&book, 0);
    assert_eq!(views.len(), 8);
    for view in views {
        assert!(view.svg.is_ok(), "{}: {:?}", view.label, view.svg);
    }
    assert_eq!(book.to_json(), before);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
}

#[test]
fn imported_connector_renders_its_path_without_changing_excel() {
    let bytes = include_bytes!("../fixtures/drawings/connector.xlsx");
    let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    let before = book.to_json();
    let views = render(&book, 0);
    assert_eq!(views.len(), 1);
    assert_eq!(views[0].label, "Connector");
    let svg = views[0].svg.as_ref().unwrap();
    assert!(
        svg.contains("M0.000000 0.000000L192.000000 120.000000"),
        "{svg}"
    );
    assert!(svg.contains(r##"stroke="#C0504D""##), "{svg}");
    assert!(svg.contains(r#"stroke-width="4.000""#), "{svg}");
    assert_eq!(book.to_json(), before);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
}

fn connector(
    kind: &str,
    size: [usize; 2],
    properties: &str,
    style: &str,
    transform: &str,
) -> Spreadsheet {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts = parse_zip_archive(include_bytes!("../fixtures/drawings/connector.xlsx")).unwrap();
    let drawing = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let [w, h] = size.map(|n| n * 9525);
    drawing.content = format!(r#"<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:absoluteAnchor><xdr:pos x="1219200" y="609600"/><xdr:ext cx="{w}" cy="{h}"/><xdr:cxnSp><xdr:nvCxnSpPr><xdr:cNvPr id="1" name="Connector"/><xdr:cNvCxnSpPr/></xdr:nvCxnSpPr><xdr:spPr><a:xfrm {transform}/><a:prstGeom prst="{kind}"><a:avLst/></a:prstGeom>{properties}</xdr:spPr><xdr:style>{style}</xdr:style></xdr:cxnSp><xdr:clientData/></xdr:absoluteAnchor></xdr:wsDr>"#).into_bytes();
    Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap()
}

#[test]
fn all_connector_routes_render_zero_axes_and_preserve_json_excel() {
    for kind in [
        "line",
        "straightConnector1",
        "bentConnector2",
        "bentConnector3",
        "bentConnector4",
        "bentConnector5",
        "curvedConnector2",
        "curvedConnector3",
        "curvedConnector4",
        "curvedConnector5",
    ] {
        for size in [[192, 120], [192, 0], [0, 120]] {
            let book = connector(
                kind,
                size,
                r#"<a:ln w="38100"><a:solidFill><a:srgbClr val="C0504D"/></a:solidFill><a:prstDash val="solid"/></a:ln>"#,
                "",
                "",
            );
            let before = book.to_json();
            let bytes = book.export_xlsx(LIMIT).unwrap();
            let views = render(&book, 0);
            assert_eq!(views.len(), 1, "{kind} {size:?}");
            let svg = views[0].svg.as_ref().unwrap();
            assert!(svg.contains(r##"stroke="#C0504D""##), "{kind}: {svg}");
            assert!(
                views[0].bounds[2] >= size[0] as f64 + 4.
                    && views[0].bounds[3] >= size[1] as f64 + 4.,
                "{kind}: {:?}",
                views[0].bounds
            );
            assert_eq!(book.to_json(), before);
            assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
        }
    }
}

#[test]
fn connector_decorations_inherit_line_colors_and_do_not_clip_when_transformed() {
    for kind in ["arrow", "triangle", "stealth", "diamond", "oval"] {
        let book = connector(
            "curvedConnector3",
            [192, 120],
            &format!(
                r#"<a:ln><a:headEnd type="{kind}" w="lg"/><a:tailEnd type="{kind}" len="lg"/></a:ln>"#
            ),
            r#"<a:lnRef idx="2"><a:schemeClr val="accent2"/></a:lnRef>"#,
            r#"rot="5400000" flipV="1""#,
        );
        let views = render(&book, 0);
        let svg = views[0].svg.as_ref().unwrap();
        assert_eq!(svg.matches("<path ").count(), 3, "{kind}: {svg}");
        assert!(svg.contains("rotate(90.000) scale(1 -1)"), "{svg}");
        assert!(svg.contains(r##"stroke="#C0504D""##));
        if kind != "arrow" {
            assert!(svg.contains(r##"fill="#C0504D""##), "{kind}: {svg}");
        }
        assert!(
            views[0].bounds[2] > 120. && views[0].bounds[3] > 192.,
            "{:?}",
            views[0].bounds
        );
    }
}

#[test]
fn connector_no_fill_ignores_unused_markers_and_invalid_visible_markers_fail() {
    for paint in [
        "<a:noFill/>",
        r#"<a:solidFill><a:srgbClr val="123456"/></a:solidFill>"#,
    ] {
        let book = connector(
            "line",
            [192, 120],
            &format!(
                r#"<a:ln w="38100">{paint}<a:prstDash val="solid"/><a:tailEnd type="invalid"/></a:ln>"#
            ),
            "",
            "",
        );
        let before = book.to_json();
        let views = render(&book, 0);
        assert_eq!(views.len(), 1);
        if paint.contains("noFill") {
            assert!(views[0].svg.is_ok());
        } else {
            assert!(views[0].svg.as_ref().unwrap_err().contains("line end"));
        }
        assert_eq!(book.to_json(), before);
    }
}

#[test]
fn invalid_zero_axis_connector_has_a_visible_error() {
    let book = connector(
        "line",
        [192, 0],
        r#"<a:ln w="38100"><a:solidFill><a:srgbClr val="123456"/></a:solidFill><a:tailEnd type="invalid"/></a:ln>"#,
        "",
        "",
    );
    let views = render(&book, 0);
    assert_eq!(
        views.len(),
        1,
        "Invalid horizontal connector must not disappear"
    );
    assert!(views[0].svg.is_err());
}

#[test]
fn malformed_connector_theme_is_a_per_object_error() {
    let mut book = fixture(1);
    book.options.theme = Some("<malformed>".into());
    let views = render(&book, 0);
    assert_eq!(views.len(), 1);
    assert!(views[0].svg.is_err());
}

#[test]
fn explicit_connector_outline_keeps_theme_decorations_until_overridden() {
    for (end, count) in [("", 2), (r#"<a:tailEnd type="none"/>"#, 1)] {
        let mut book = connector(
            "line",
            [192, 0],
            &format!(
                r#"<a:ln w="38100"><a:solidFill><a:srgbClr val="123456"/></a:solidFill><a:prstDash val="solid"/>{end}</a:ln>"#
            ),
            r#"<a:lnRef idx="2"><a:schemeClr val="accent2"/></a:lnRef>"#,
            "",
        );
        book.options.theme = book
            .options
            .theme
            .map(|s| s.replace("</a:ln>", r#"<a:tailEnd type="triangle"/></a:ln>"#));
        let views = render(&book, 0);
        let svg = views[0].svg.as_ref().unwrap();
        assert_eq!(svg.matches("<path ").count(), count, "{svg}");
        assert!(svg.contains(r##"stroke="#123456""##));
    }
}

#[test]
fn connector_gallery_renders_all_routes_and_decorations_without_mutation() {
    let bytes = include_bytes!("../fixtures/drawings/connectors.xlsx");
    let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    let before = book.to_json();
    let views = render(&book, 0);
    assert_eq!(views.len(), 16);
    for view in views {
        assert!(view.svg.is_ok(), "{}: {:?}", view.label, view.svg);
    }
    assert_eq!(book.to_json(), before);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
}

#[test]
fn imported_group_renders_children_without_changing_excel() {
    let bytes = include_bytes!("../fixtures/drawings/group.xlsx");
    let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    let before = book.to_json();
    let views = render(&book, 0);
    assert_eq!(views.len(), 1);
    assert_eq!(views[0].label, "Grouped shapes");
    let svg = views[0].svg.as_ref().unwrap();
    assert_eq!(svg.matches("<path ").count(), 2);
    assert!(svg.contains(r##"fill="#2455DD""##));
    assert!(svg.contains(r##"fill="#C0504D""##));
    assert_eq!(book.to_json(), before);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
}

fn group_book(children: &str, transform: &str) -> Spreadsheet {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts = parse_zip_archive(include_bytes!("../fixtures/drawings/group.xlsx")).unwrap();
    let drawing = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    drawing.content=format!(r#"<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><xdr:absoluteAnchor><xdr:pos x="609600" y="381000"/><xdr:ext cx="3657600" cy="2286000"/><xdr:grpSp><xdr:nvGrpSpPr><xdr:cNvPr id="2" name="Group"/><xdr:cNvGrpSpPr/></xdr:nvGrpSpPr><xdr:grpSpPr><a:xfrm {transform}</a:xfrm></xdr:grpSpPr>{children}</xdr:grpSp><xdr:clientData/></xdr:absoluteAnchor></xdr:wsDr>"#).into_bytes();
    Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap()
}
fn group_shape(color: &str, bounds: [i64; 4]) -> String {
    let [x, y, w, h] = bounds.map(|v| v * 9525);
    let id = u32::from_str_radix(color, 16).unwrap() + 3;
    format!(
        r#"<xdr:sp><xdr:nvSpPr><xdr:cNvPr id="{id}" name="Child"/><xdr:cNvSpPr/></xdr:nvSpPr><xdr:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="{color}"/></a:solidFill><a:ln><a:noFill/></a:ln></xdr:spPr></xdr:sp>"#
    )
}
fn group_render_area(
    book: &Spreadsheet,
    area: [f64; 4],
) -> Vec<safe_bash_rust::commands::spreadsheet::RenderedDrawing> {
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
        .render(book, 0, &coordinates, area, false, &mut { LIMIT })
        .unwrap()
}

#[test]
fn large_leaf_drawings_clip_to_the_viewport_without_scaling_their_content() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    for transform in [
        "",
        "rot=\"5400000\" flipH=\"1\"",
        "rot=\"2700000\" flipV=\"1\"",
    ] {
        let mut parts =
            parse_zip_archive(include_bytes!("../fixtures/drawings/large-drawing.xlsx")).unwrap();
        let drawing = parts
            .iter_mut()
            .find(|p| p.name == "xl/drawings/drawing1.xml")
            .unwrap();
        drawing.content = String::from_utf8(drawing.content.clone())
            .unwrap()
            .replace("<a:xfrm>", &format!("<a:xfrm {transform}>"))
            .into_bytes();
        let bytes = serialize_zip_archive(&parts);
        let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        let before = book.to_json();
        let area = [50000., 50000., 320., 200.];
        let views = group_render_area(&book, area);
        assert_eq!(views.len(), 1);
        assert_eq!(views[0].bounds, area, "{transform}");
        let svg = views[0].svg.as_ref().unwrap();
        assert!(
            svg.contains(r#"width="320.000" height="200.000" viewBox="0 0 320.000 200.000""#),
            "{svg}"
        );
        assert!(
            svg.contains("100000.000000"),
            "Authored geometry was resized: {svg}"
        );
        assert_eq!(book.to_json(), before);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
    }
}

#[test]
fn group_child_coordinates_scale_offset_rotate_and_flip_before_culling() {
    let source =
        group_shape("2455DD", [0, 0, 160, 100]) + &group_shape("C0504D", [192, 120, 160, 100]);
    let book = group_book(
        &source,
        r#"rot="5400000" flipH="1"><a:chOff x="914400" y="571500"/><a:chExt cx="1828800" cy="1143000"/>"#,
    );
    let before = book.to_json();
    let views = group_render_area(&book, [-1000., -1000., 4000., 4000.]);
    assert_eq!(views.len(), 1);
    for (actual, expected) in views[0].bounds.iter().zip([56., -160., 440., 704.]) {
        assert!((actual - expected).abs() < 0.01, "{:?}", views[0].bounds);
    }
    let svg = views[0].svg.as_ref().unwrap();
    assert!(svg.contains("rotate(90.000) scale(-1 1)"));
    assert!(
        svg.contains("scale(2.000000 2.000000) translate(-96.000000 -60.000000)"),
        "{svg}"
    );
    let clipped = group_render_area(&book, [56., 0., 100., 100.]);
    assert_eq!(clipped.len(), 1);
    assert_eq!(clipped[0].bounds, [56., 0., 100., 100.]);
    assert!(clipped[0].svg.is_ok());
    assert!(group_render_area(&book, [1000., 1000., 100., 100.]).is_empty());
    assert_eq!(book.to_json(), before);
}

#[test]
fn poi_nested_group_shape_keeps_child_order_and_coordinate_spaces() {
    // TestXSSFDrawing.testGroupShape: outer child at 10..90%, nested group at
    // 20..80%, and its own child at 10..90% of its child coordinate space.
    let nested = format!(
        r#"<xdr:grpSp><xdr:nvGrpSpPr><xdr:cNvPr id="4" name="Nested"/><xdr:cNvGrpSpPr/></xdr:nvGrpSpPr><xdr:grpSpPr><a:xfrm><a:off x="731520" y="457200"/><a:ext cx="2194560" cy="1371600"/><a:chOff x="0" y="0"/><a:chExt cx="3657600" cy="2286000"/></a:xfrm></xdr:grpSpPr>{}</xdr:grpSp>"#,
        group_shape("000064", [38, 24, 307, 192])
    );
    let book = group_book(
        &(group_shape("006400", [38, 24, 307, 192]) + &nested),
        r#"><a:chOff x="0" y="0"/><a:chExt cx="3657600" cy="2286000"/>"#,
    );
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    assert_eq!(svg.matches("<path ").count(), 2);
    assert!(svg.find("#006400") < svg.find("#000064"));
    assert!(svg.contains("scale(0.600000 0.600000)"), "{svg}");
    let saved = book.export_xlsx(LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
    assert_eq!(render(&reopened, 0)[0].svg, views[0].svg);
}

#[test]
fn group_alternate_children_and_hidden_shapes_are_selected_without_decoding_unused_content() {
    let blue = group_shape("2455DD", [0, 0, 160, 100]);
    let red = group_shape("C0504D", [192, 120, 160, 100]);
    let hidden = red
        .replace("name=\"Child\"", "name=\"Child\" hidden=\"1\"")
        .replace("prst=\"rect\"", "prst=\"unknown\"");
    let choice = format!(
        r#"<mc:AlternateContent xmlns:new="urn:unsupported"><mc:Choice Requires="new">{red}</mc:Choice><mc:Fallback>{blue}</mc:Fallback></mc:AlternateContent>{hidden}"#
    );
    let book = group_book(
        &choice,
        r#"><a:chOff x="0" y="0"/><a:chExt cx="3657600" cy="2286000"/>"#,
    );
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    assert_eq!(svg.matches("<path ").count(), 1);
    assert!(svg.contains("#2455DD"));
    assert!(!svg.contains("#C0504D"));
}

#[test]
fn grouped_gradient_ids_are_unique_and_children_keep_their_own_paint() {
    let gradient = |first, last| {
        format!(
            r#"<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="{first}"/></a:gs><a:gs pos="100000"><a:srgbClr val="{last}"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>"#
        )
    };
    let blue = group_shape("2455DD", [0, 0, 160, 100]).replace(
        r#"<a:solidFill><a:srgbClr val="2455DD"/></a:solidFill>"#,
        &gradient("2455DD", "FFFFFF"),
    );
    let red = group_shape("C0504D", [192, 120, 160, 100]).replace(
        r#"<a:solidFill><a:srgbClr val="C0504D"/></a:solidFill>"#,
        &gradient("C0504D", "000000"),
    );
    let book = group_book(
        &(blue + &red),
        r#"><a:chOff x="0" y="0"/><a:chExt cx="3657600" cy="2286000"/>"#,
    );
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    let ids: Vec<_> = svg
        .split("<linearGradient id=\"")
        .skip(1)
        .map(|s| s.split('"').next().unwrap())
        .collect();
    assert_eq!(ids.len(), 2);
    assert_ne!(ids[0], ids[1]);
    for id in ids {
        assert!(svg.contains(&format!("url(#{id})")));
    }
}

fn grouped_fixture(source: &[u8], names: &[&str]) -> Vec<u8> {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts = parse_zip_archive(source).unwrap();
    let drawing = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let xml = String::from_utf8(drawing.content.clone()).unwrap();
    let mut children = String::new();
    for (index, name) in names.iter().enumerate() {
        let start = xml.find(&format!("<xdr:{name}")).unwrap();
        let end = xml[start..].find(&format!("</xdr:{name}>")).unwrap() + start + name.len() + 7;
        let child = xml[start..end].replace("id=\"3\"", &format!("id=\"{}\"", index + 10));
        children.push_str(&child.replace(
            r#"<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>"#,
            &format!(
                r#"<xdr:xfrm><a:off x="0" y="{}"/><a:ext cx="3657600" cy="2286000"/></xdr:xfrm>"#,
                index * 240 * 9525
            ),
        ));
    }
    drawing.content = format!(r#"<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:link="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><xdr:absoluteAnchor><xdr:pos x="0" y="0"/><xdr:ext cx="3657600" cy="6858000"/><xdr:grpSp><xdr:nvGrpSpPr><xdr:cNvPr id="1" name="Mixed group"/><xdr:cNvGrpSpPr/></xdr:nvGrpSpPr><xdr:grpSpPr><a:xfrm><a:chOff x="0" y="0"/><a:chExt cx="3657600" cy="6858000"/></a:xfrm></xdr:grpSpPr>{children}</xdr:grpSp><xdr:clientData/></xdr:absoluteAnchor></xdr:wsDr>"#)
        .replace(r#" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships""#, "")
        .replace("r:embed=", "link:embed=").replace("r:id=", "link:id=").into_bytes();
    serialize_zip_archive(&parts)
}

#[test]
fn grouped_pictures_and_multiple_live_charts_keep_namespace_scope_and_stacking() {
    let bytes = grouped_fixture(
        include_bytes!("../fixtures/drawings/image06.xlsx"),
        &["pic", "graphicFrame", "graphicFrame"],
    );
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    let before = book.to_json();
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    assert_eq!(svg.matches("data-chart=\"bar\"").count(), 2);
    assert!(svg.find("<image ").unwrap() < svg.find("data-chart").unwrap());
    assert_eq!(book.to_json(), before);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
    book.edit(&[(0, 0, 0, "42")], LIMIT).unwrap();
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    assert!(svg.matches("Series 1: 42</title>").count() == 2, "{svg}");
}

#[test]
fn grouped_linked_text_follows_live_values_and_ast_sheet_renames() {
    let bytes = grouped_fixture(include_bytes!("../fixtures/drawings/textbox32.xlsx"), &["sp"]);
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    book.edit(&[(1, 0, 0, "Forecast & actual")], LIMIT).unwrap();
    book.rename_sheet(1, "This year's plan", LIMIT).unwrap();
    let before = book.to_json();
    assert!(
        render(&book, 0)[0]
            .svg
            .as_ref()
            .unwrap()
            .contains("Forecast &amp; actual")
    );
    assert_eq!(book.to_json(), before);
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert!(
        render(&reopened, 0)[0]
            .svg
            .as_ref()
            .unwrap()
            .contains("Forecast &amp; actual")
    );
}

#[test]
fn group_offscreen_image_does_not_resolve_missing_data() {
    let picture = r#"<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="10" name="Missing image"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:spPr><a:xfrm><a:off x="9525000" y="9525000"/><a:ext cx="952500" cy="952500"/></a:xfrm></xdr:spPr></xdr:pic>"#;
    let book = group_book(&(group_shape("2455DD", [0, 0, 100, 100]) + picture), ">");
    let before = book.to_json();
    let views = group_render_area(&book, [0., 0., 500., 500.]);
    assert_eq!(views.len(), 1);
    assert!(views[0].svg.is_ok());
    assert!(
        group_render_area(&book, [1000., 1000., 500., 500.])[0]
            .svg
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn zero_interior_axes_keep_poi_identity_scale_and_invalid_coordinates_fail_safely() {
    let shape = group_shape("2455DD", [0, 0, 100, 100]);
    for transform in [
        r#"><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/>"#,
        r#"><a:chOff x="0" y="0"/><a:chExt cx="0" cy="2286000"/>"#,
    ] {
        let book = group_book(&shape, transform);
        assert!(
            render(&book, 0)[0]
                .svg
                .as_ref()
                .unwrap()
                .contains("scale(1.000000 1.000000)")
        );
    }
    for transform in [
        r#"><a:chOff x="0" y="0"/>"#,
        r#"><a:chOff x="0" y="0"/><a:chExt cx="-1" cy="100"/>"#,
        r#"><a:chOff x="NaN" y="0"/><a:chExt cx="100" cy="100"/>"#,
        r#"rot="inf">"#,
    ] {
        let book = group_book(&shape, transform);
        let before = book.to_json();
        let bytes = book.export_xlsx(LIMIT).unwrap();
        assert!(render(&book, 0)[0].svg.is_err(), "{transform}");
        assert_eq!(book.to_json(), before);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
    }
}

#[test]
fn group_nesting_and_work_limits_preserve_sources() {
    let mut children = group_shape("2455DD", [0, 0, 100, 100]);
    for id in 10..77 {
        children = format!(
            r#"<xdr:grpSp><xdr:nvGrpSpPr><xdr:cNvPr id="{id}" name="Nested"/><xdr:cNvGrpSpPr/></xdr:nvGrpSpPr><xdr:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="3657600" cy="2286000"/></a:xfrm></xdr:grpSpPr>{children}</xdr:grpSp>"#
        );
    }
    let book = group_book(&children, ">");
    let before = book.to_json();
    assert!(
        render(&book, 0)[0]
            .svg
            .as_ref()
            .unwrap_err()
            .contains("nesting limit")
    );
    let sheet = &book.sheets[0];
    let coordinates = DrawingCoordinates::new(
        &sheet.columns,
        &sheet.rows,
        [48., 12.75],
        &BTreeSet::new(),
        &mut { LIMIT },
    )
    .unwrap();
    assert!(
        sheet
            .drawing
            .as_ref()
            .unwrap()
            .render(
                &book,
                0,
                &coordinates,
                [0., 0., 1000., 1000.],
                false,
                &mut 1024
            )
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn group_gallery_renders_images_charts_and_linked_text_without_mutation() {
    let bytes = include_bytes!("../fixtures/drawings/groups.xlsx");
    let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    let before = book.to_json();
    let views = render(&book, 0);
    assert_eq!(views.len(), 6);
    for view in &views {
        assert!(view.svg.is_ok(), "{}: {:?}", view.label, view.svg);
    }
    assert!(
        views[2]
            .svg
            .as_ref()
            .unwrap()
            .contains("data:image/png;base64,")
    );
    assert!(
        views[3]
            .svg
            .as_ref()
            .unwrap()
            .contains("Series 1: 10</title>")
    );
    assert!(
        views[4]
            .svg
            .as_ref()
            .unwrap()
            .contains("Forecast &amp; actual")
    );
    assert_eq!(book.to_json(), before);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
}

#[test]
fn poi_outline_caps_and_joins_follow_authored_excel() {
    // TestXSLFSimpleShape.testLine: explicit flat, square and round caps.
    for (cap, expected) in [("flat", "butt"), ("sq", "square"), ("rnd", "round")] {
        for (join, expected_join) in [
            ("<a:round/>", "round"),
            ("<a:bevel/>", "bevel"),
            ("<a:miter lim=\"800000\"/>", "miter"),
        ] {
            let book = connector(
                "bentConnector3",
                [192, 100],
                &format!(
                    r#"<a:ln w="76200" cap="{cap}"><a:solidFill><a:srgbClr val="2455DD"/></a:solidFill>{join}</a:ln>"#
                ),
                "",
                "",
            );
            let before = book.to_json();
            let bytes = book.export_xlsx(LIMIT).unwrap();
            let views = render(&book, 0);
            let svg = views[0].svg.as_ref().unwrap();
            assert!(
                svg.contains(&format!(r#"stroke-linecap="{expected}""#)),
                "{cap}: {svg}"
            );
            assert!(
                svg.contains(&format!(r#"stroke-linejoin="{expected_join}""#)),
                "{join}: {svg}"
            );
            if expected_join == "miter" {
                assert!(
                    svg.contains(r#"stroke-miterlimit="8""#)
                        || svg.contains(r#"stroke-miterlimit="8.000""#)
                );
            }
            assert_eq!(book.to_json(), before);
            assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
        }
    }
}

#[test]
fn outline_custom_dash_and_dot_spacing_match_office_geometry() {
    // The presentation Rust reader's source_lines_retain_preset_and_custom_dash_lengths.
    for (dash, expected) in [
        (r#"<a:prstDash val="dot"/>"#, "2.000 6.000"),
        (r#"<a:prstDash val="sysDot"/>"#, "2.000 2.000"),
        (r#"<a:prstDash val="dashDot"/>"#, "8.000 6.000 2.000 6.000"),
        (
            r#"<a:custDash><a:ds d="150000" sp="50000"/><a:ds d="50000" sp="50000"/></a:custDash>"#,
            "3.000 1.000 1.000 1.000",
        ),
    ] {
        let book = connector(
            "line",
            [192, 0],
            &format!(
                r#"<a:ln w="19050"><a:solidFill><a:srgbClr val="2455DD"/></a:solidFill>{dash}</a:ln>"#
            ),
            "",
            "",
        );
        let views = render(&book, 0);
        let svg = views[0].svg.as_ref().unwrap();
        assert!(
            svg.contains(&format!(r#"stroke-dasharray="{expected}""#)),
            "{dash}: {svg}"
        );
    }
}

#[test]
fn outline_zero_width_hairline_without_markers_remains_visible() {
    // DrawShape.getStroke uses 0.25pt for an authored zero line width.
    let book = connector(
        "line",
        [192, 0],
        r#"<a:ln w="0"><a:solidFill><a:srgbClr val="2455DD"/></a:solidFill></a:ln>"#,
        "",
        "",
    );
    let views = render(&book, 0);
    assert_eq!(
        views.len(),
        1,
        "A horizontal hairline must not disappear during culling"
    );
    assert!(
        views[0].bounds[3] >= 1.,
        "SVG intrinsic height rounds down in browsers"
    );
    let svg = views[0].svg.as_ref().unwrap();
    assert!(svg.contains(r#"stroke-width="0.333""#), "{svg}");
}

#[test]
fn outline_properties_inherit_independently_and_custom_dashes_override_theme() {
    let mut book = connector(
        "line",
        [192, 0],
        r#"<a:ln w="19050"><a:solidFill><a:srgbClr val="2455DD"/></a:solidFill><a:custDash><a:ds d="150%" sp="50%"/></a:custDash></a:ln>"#,
        r#"<a:lnRef idx="2"><a:schemeClr val="accent2"/></a:lnRef>"#,
        "",
    );
    book.options.theme = book.options.theme.map(|s| {
        s.replace("cap=\"flat\"", "cap=\"rnd\"")
            .replace("</a:ln>", "<a:bevel/></a:ln>")
    });
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    assert!(svg.contains(r#"stroke-linecap="round""#), "{svg}");
    assert!(svg.contains(r#"stroke-linejoin="bevel""#), "{svg}");
    assert!(svg.contains(r#"stroke-dasharray="1.000 3.000""#), "{svg}");

    let mut book = connector(
        "line",
        [192, 0],
        r#"<a:ln w="19050" cap="sq"><a:solidFill><a:srgbClr val="2455DD"/></a:solidFill><a:round/><a:prstDash val="dot"/></a:ln>"#,
        r#"<a:lnRef idx="2"><a:schemeClr val="accent2"/></a:lnRef>"#,
        "",
    );
    book.options.theme = book.options.theme.map(|s| {
        s.replace("cap=\"flat\"", "cap=\"invalid\"")
            .replace("</a:ln>", "<a:miter lim=\"NaN\"/></a:ln>")
            .replace(
                "<a:prstDash val=\"solid\"/>",
                "<a:prstDash val=\"invalid\"/>",
            )
    });
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    assert!(svg.contains(r#"stroke-linecap="square""#), "{svg}");
    assert!(svg.contains(r#"stroke-linejoin="round""#), "{svg}");
    assert!(svg.contains(r#"stroke-dasharray="0.000 8.000""#), "{svg}");
}

#[test]
fn malformed_outline_styles_fail_per_object_without_changing_excel() {
    for (attributes, body) in [
        (r#"cap="invalid""#, ""),
        ("", "<a:prstDash/>"),
        ("", r#"<a:miter lim="NaN"/>"#),
        ("", r#"<a:custDash/>"#),
        ("", r#"<a:custDash><a:ds d="0" sp="0"/></a:custDash>"#),
        ("", r#"<a:custDash><a:ds d="-1" sp="100000"/></a:custDash>"#),
        ("", r#"<a:custDash><a:ds d="100000"/></a:custDash>"#),
        (
            "",
            r#"<a:custDash><a:ds d="1e100" sp="100000"/></a:custDash>"#,
        ),
    ] {
        for visible in [false, true] {
            let paint = if visible {
                r#"<a:solidFill><a:srgbClr val="2455DD"/></a:solidFill>"#
            } else {
                "<a:noFill/>"
            };
            let book = connector(
                "line",
                [192, 0],
                &format!(r#"<a:ln w="19050" {attributes}>{paint}{body}</a:ln>"#),
                "",
                "",
            );
            let before = book.to_json();
            let bytes = book.export_xlsx(LIMIT).unwrap();
            let views = render(&book, 0);
            if visible {
                assert_eq!(views.len(), 1);
                assert!(views[0].svg.is_err(), "{attributes} {body}");
            } else {
                assert!(views.iter().all(|v| v.svg.is_ok()));
            }
            assert_eq!(book.to_json(), before);
            assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
        }
    }
    let stops = r#"<a:ds d="100000" sp="100000"/>"#.repeat(1025);
    let book = connector(
        "line",
        [192, 0],
        &format!(
            r#"<a:ln w="19050"><a:solidFill><a:srgbClr val="2455DD"/></a:solidFill><a:custDash>{stops}</a:custDash></a:ln>"#
        ),
        "",
        "",
    );
    assert!(
        render(&book, 0)[0]
            .svg
            .as_ref()
            .unwrap_err()
            .contains("limit")
    );
}

#[test]
fn outline_gallery_renders_every_style_and_preserves_original_excel() {
    let bytes = include_bytes!("../fixtures/drawings/outlines.xlsx");
    let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    let before = book.to_json();
    let views = render(&book, 0);
    assert_eq!(views.len(), 12);
    for view in &views {
        assert!(view.svg.is_ok(), "{}: {:?}", view.label, view.svg);
        assert!(view.bounds[2] >= 1. && view.bounds[3] >= 1.);
    }
    assert_eq!(book.to_json(), before);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
}

#[test]
fn compound_outlines_do_not_render_as_single_strokes() {
    let mut images = Vec::new();
    let mut bounds = None;
    for compound in ["sng", "dbl", "thickThin", "thinThick", "tri"] {
        let book = connector(
            "line",
            [192, 0],
            &format!(
                r#"<a:ln w="228600" cmpd="{compound}"><a:solidFill><a:srgbClr val="2455DD"/></a:solidFill></a:ln>"#
            ),
            "",
            "",
        );
        let before = book.to_json();
        let bytes = book.export_xlsx(LIMIT).unwrap();
        let view = render(&book, 0);
        if let Some(bounds) = bounds {
            assert_eq!(
                view[0].bounds, bounds,
                "Compound bands stay inside the original stroke envelope"
            );
        }
        bounds = Some(view[0].bounds);
        let svg = view[0].svg.clone().unwrap();
        assert!(
            !images.contains(&svg),
            "{compound} lost its compound geometry"
        );
        images.push(svg);
        assert_eq!(book.to_json(), before);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
    }
}

#[test]
fn compound_outline_inheritance_and_overrides_preserve_excel() {
    for (authored, inherited, valid, compound) in [
        ("", "dbl", true, true),
        ("cmpd=\"tri\"", "invalid", true, true),
        ("cmpd=\"sng\"", "invalid", true, false),
        ("cmpd=\"invalid\"", "dbl", false, false),
        ("", "invalid", false, false),
    ] {
        let mut book = connector(
            "line",
            [192, 0],
            &format!(r#"<a:ln w="114300" {authored}/>"#),
            r#"<a:lnRef idx="2"><a:schemeClr val="accent2"/></a:lnRef>"#,
            "",
        );
        book.options.theme = book
            .options
            .theme
            .map(|s| s.replace("cmpd=\"sng\"", &format!("cmpd=\"{inherited}\"")));
        let before = book.to_json();
        let bytes = book.export_xlsx(LIMIT).unwrap();
        let view = render(&book, 0);
        assert_eq!(view[0].svg.is_ok(), valid, "{authored} {inherited}");
        if valid {
            assert_eq!(
                view[0]
                    .svg
                    .as_ref()
                    .unwrap()
                    .contains("fill-rule=\"nonzero\""),
                compound
            );
        }
        assert_eq!(book.to_json(), before);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
    }
    let hidden = connector(
        "line",
        [192, 0],
        r#"<a:ln cmpd="invalid"><a:noFill/></a:ln>"#,
        "",
        "",
    );
    assert!(render(&hidden, 0).iter().all(|view| view.svg.is_ok()));
}

#[test]
fn compound_outline_gallery_preserves_shapes_groups_and_original_excel() {
    let bytes = include_bytes!("../fixtures/drawings/compound-outlines.xlsx");
    let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    let before = book.to_json();
    let views = render(&book, 0);
    assert_eq!(views.len(), 18);
    for view in &views {
        let svg = view
            .svg
            .as_ref()
            .unwrap_or_else(|e| panic!("{}: {e}", view.label));
        assert!(view.bounds[2] >= 1. && view.bounds[3] >= 1.);
        if view.label != "Single" {
            assert!(svg.contains("fill-rule=\"nonzero\""), "{}", view.label);
        }
    }
    assert_eq!(book.to_json(), before);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
    let mut edited = book;
    edited.edit(&[(0, 0, 0, "42")], LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&edited.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(
        render(&reopened, 0)
            .into_iter()
            .map(|v| v.svg.unwrap())
            .collect::<Vec<_>>(),
        views
            .into_iter()
            .map(|v| v.svg.unwrap())
            .collect::<Vec<_>>()
    );
}

fn circular_gradient(focus: &str, tile: &str) -> String {
    format!(
        r#"<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FFFF00"/></a:gs><a:gs pos="100000"><a:srgbClr val="0070C0"/></a:gs></a:gsLst><a:path path="circle">{focus}</a:path>{tile}</a:gradFill>"#
    )
}

#[test]
fn circular_gradient_uses_logical_bounds_and_microsoft_focus_rectangle_geometry() {
    // Microsoft DrawingML clarification (2025-04-15): P = X' + D'*(X'-X)/(D-D').
    // The 10/30/80/20% insets yield (1/9, 3/5), not the rectangle midpoint.
    let gradient = circular_gradient(r#"<a:fillToRect l="10000" t="30%" r="80000" b="20%"/>"#, "");
    for outline in [
        "",
        r#"<a:ln w="381000"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln>"#,
    ] {
        let book = theme_shape(&format!("{gradient}{outline}"), "");
        let before = book.to_json();
        let bytes = book.export_xlsx(LIMIT).unwrap();
        let views = render(&book, 0);
        let svg = views[0]
            .svg
            .as_ref()
            .expect("circular gradient must render");
        assert!(svg.contains("<radialGradient"), "{svg}");
        // Logical shape is 192 x 120; outer circle circumscribes its rectangle.
        assert!(
            svg.contains(
                r#"cx="96.000000" cy="60.000000" r="113.207774" fx="21.333333" fy="72.000000""#
            ),
            "{svg}"
        );
        assert_eq!(book.to_json(), before);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
        let restored = Spreadsheet::from_json(&before, LIMIT).unwrap();
        assert_eq!(render(&restored, 0)[0].svg, views[0].svg);
    }
}

#[test]
fn circular_gradient_corner_presets_expand_the_tile_circle() {
    for (focus, tile, x, y) in [
        (
            r#"r="100000" b="100000""#,
            r#"l="-100000" t="-100000""#,
            0.,
            0.,
        ),
        (
            r#"l="100000" b="100000""#,
            r#"r="-100000" t="-100000""#,
            192.,
            0.,
        ),
        (
            r#"r="100000" t="100000""#,
            r#"l="-100000" b="-100000""#,
            0.,
            120.,
        ),
        (
            r#"l="100000" t="100000""#,
            r#"r="-100000" b="-100000""#,
            192.,
            120.,
        ),
    ] {
        let gradient = circular_gradient(
            &format!("<a:fillToRect {focus}/>"),
            &format!("<a:tileRect {tile}/>"),
        );
        let book = theme_shape(&gradient, "");
        let views = render(&book, 0);
        let svg = views[0].svg.as_ref().unwrap();
        assert!(
            svg.contains(&format!(
                r#"cx="{x:.6}" cy="{y:.6}" r="226.415547" fx="{x:.6}" fy="{y:.6}""#
            )),
            "{svg}"
        );
    }
}

#[test]
fn circular_gradient_degenerate_focus_rectangles_and_outlines_stay_finite() {
    for (focus, x, y) in [
        ("", 0., 0.),
        ("<a:fillToRect/>", 0., 0.),
        (
            r#"<a:fillToRect l="50000" t="50000" r="50000" b="50000"/>"#,
            96.,
            60.,
        ),
        (
            r#"<a:fillToRect l="75000" t="80000" r="75000" b="80000"/>"#,
            144.,
            96.,
        ),
    ] {
        let gradient = circular_gradient(focus, "");
        let book = theme_shape(
            &format!(r#"<a:noFill/><a:ln w="76200">{gradient}</a:ln>"#),
            "",
        );
        let views = render(&book, 0);
        let svg = views[0].svg.as_ref().unwrap();
        assert!(
            svg.contains(&format!(r#"fx="{x:.6}" fy="{y:.6}""#)),
            "{svg}"
        );
        assert!(svg.contains("stroke=\"url(#"), "{svg}");
        assert!(!svg.contains("NaN") && !svg.contains("inf"), "{svg}");
    }
}

#[test]
fn gradient_stops_sort_stably_including_duplicate_offsets_and_percentage_lexical_form() {
    let book = theme_shape(
        r#"<a:gradFill><a:gsLst><a:gs pos="100000"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="0"><a:srgbClr val="00FF00"/></a:gs><a:gs pos="50%"><a:srgbClr val="0000FF"/></a:gs><a:gs pos="50000"><a:srgbClr val="FFFFFF"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>"#,
        "",
    );
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    let colors: Vec<_> = svg
        .split("stop-color=\"")
        .skip(1)
        .map(|v| &v[..7])
        .collect();
    assert_eq!(colors, ["#00FF00", "#0000FF", "#FFFFFF", "#FF0000"]);
    assert_eq!(svg.matches("offset=\"0.500000\"").count(), 2);
}

#[test]
fn original_apache_poi_duplicate_gradient_stops_render_without_changing_the_package() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let pptx = parse_zip_archive(include_bytes!("../fixtures/drawings/poi-gradient.pptx")).unwrap();
    let slide = std::str::from_utf8(
        &pptx
            .iter()
            .find(|p| p.name == "ppt/slides/slide1.xml")
            .unwrap()
            .content,
    )
    .unwrap();
    let theme = &pptx
        .iter()
        .find(|p| p.name == "ppt/theme/theme1.xml")
        .unwrap()
        .content;
    let mut count = 0;
    for source in slide.split("<a:gradFill").skip(1) {
        let source = source.split_once("</a:gradFill>").unwrap().0;
        let book = theme_shape(&format!("<a:gradFill{source}</a:gradFill>"), "");
        let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
        parts
            .iter_mut()
            .find(|p| p.name == "xl/theme/theme1.xml")
            .unwrap()
            .content = theme.clone();
        let bytes = serialize_zip_archive(&parts);
        let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        let before = book.to_json();
        let views = render(&book, 0);
        let svg = views[0].svg.as_ref().unwrap();
        assert_eq!(svg.matches("<stop ").count(), 2, "{svg}");
        let offset = source
            .split_once("pos=\"")
            .unwrap()
            .1
            .split_once('"')
            .unwrap()
            .0
            .parse::<f64>()
            .unwrap()
            / 100000.;
        assert_eq!(
            svg.matches(&format!(r#"offset="{offset:.6}""#)).count(),
            2,
            "{svg}"
        );
        assert!(svg.contains(r#"stop-opacity="0.800000""#), "{svg}");
        assert!(svg.contains(r##"stop-color="#517CFC""##), "{svg}");
        assert_eq!(svg.contains("<radialGradient"), source.contains("<a:path"));
        assert_eq!(book.to_json(), before);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
        count += 1;
    }
    assert_eq!(count, 6);
}

#[test]
fn invalid_circular_tiles_fail_locally_and_keep_original_excel_data() {
    for tile in [
        r#"<a:tileRect l="100000"/>"#,
        r#"<a:tileRect l="200000"/>"#,
        r#"<a:tileRect l="NaN"/>"#,
        r#"<a:tileRect l="1e308" r="1e308"/>"#,
    ] {
        let book = theme_shape(&circular_gradient("", tile), "");
        let before = book.to_json();
        let bytes = book.export_xlsx(LIMIT).unwrap();
        assert!(render(&book, 0)[0].svg.is_err(), "{tile}");
        assert_eq!(book.to_json(), before);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
    }
}

#[test]
fn circular_gradient_pixels_match_independent_powerpoint_samples() {
    use safe_bash_rust::Shell;
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    // RGB samples from the PowerPoint image accompanying Microsoft's focus
    // clarification. Reconstruct its 796 x 596 logical rectangle, not its UI.
    let gradient = circular_gradient(
        r#"<a:fillToRect l="10000" t="30000" r="80000" b="20000"/>"#,
        "",
    ).replace(r#"<a:gs pos="0"><a:srgbClr val="FFFF00"/>"#,
        r#"<a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="1000"><a:srgbClr val="FFFF00"/>"#);
    let book = theme_shape(&gradient, "");
    let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    let drawing = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    drawing.content = String::from_utf8(drawing.content.clone())
        .unwrap()
        .replace(
            r#"cx="1828800" cy="1143000""#,
            r#"cx="7581900" cy="5676900""#,
        )
        .into_bytes();
    let book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/drawing.svg",
        svg.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("rsvg-convert /drawing.svg -o /drawing.png")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let image = terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/drawing.png",
            &Default::default(),
        ))
        .unwrap(),
        LIMIT,
    )
    .unwrap();
    for (x, y, expected) in [
        (390., 2., [86u8, 160, 127]),
        (390., 302., [160, 202, 71]),
        (90., 302., [227, 239, 21]),
        (2., 302., [136, 188, 89]),
        (790., 302., [33, 131, 167]),
        (390., 592., [104, 170, 114]),
    ] {
        let column = (x - views[0].bounds[0]) as usize;
        let row = (y - views[0].bounds[1]) as usize;
        let pixel = image.pixels[row * image.width as usize + column];
        assert!(
            pixel[..3]
                .iter()
                .zip(expected)
                .all(|(a, b)| a.abs_diff(b) <= 3),
            "{x},{y}: {pixel:?}, expected {expected:?}"
        );
        assert_eq!(pixel[3], 255);
    }
}

#[test]
fn numerically_equal_signed_zero_stops_keep_the_authored_hard_edge() {
    let book = theme_shape(
        r#"<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="-0"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>"#,
        "",
    );
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    let colors: Vec<_> = svg
        .split("stop-color=\"")
        .skip(1)
        .map(|v| &v[..7])
        .collect();
    assert_eq!(colors, ["#FF0000", "#0000FF"]);
}

#[test]
fn automatic_print_bounds_follow_group_overflow_rotation_and_flips() {
    let children =
        group_shape("2455DD", [0, 0, 160, 100]) + &group_shape("C0504D", [192, 120, 160, 100]);
    let mut book = group_book(
        &children,
        r#"rot="5400000" flipH="1"><a:chOff x="914400" y="571500"/><a:chExt cx="1828800" cy="1143000"/>"#,
    );
    book.sheets[0].cells.clear();
    let before = book.to_json();
    let coordinates = DrawingCoordinates::new(
        &Default::default(),
        &Default::default(),
        [48., 12.75],
        &BTreeSet::new(),
        &mut { LIMIT },
    )
    .unwrap();
    // Children transformed to [56, -160, 440, 704], clipped only at sheet edges.
    assert_eq!(
        book.print_range(0, &coordinates, LIMIT).unwrap(),
        Some([0, 0, 31, 7])
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn automatic_print_bounds_do_not_resolve_grouped_images_or_chart_data() {
    for (kind, properties) in [("pic", "spPr"), ("graphicFrame", "")] {
        let xfrm = r#"<a:off x="9525000" y="9525000"/><a:ext cx="952500" cy="952500"/>"#;
        let transform = if properties.is_empty() {
            format!("<xdr:xfrm>{xfrm}</xdr:xfrm>")
        } else {
            format!("<xdr:{properties}><a:xfrm>{xfrm}</a:xfrm></xdr:{properties}>")
        };
        // Deliberately lacks any image/chart relationship. Measuring geometry
        // must still include the far child, without reading its content.
        let child = format!("<xdr:{kind}>{transform}</xdr:{kind}>");
        let mut book = group_book(&(group_shape("2455DD", [0, 0, 100, 100]) + &child), ">");
        book.sheets[0].cells.clear();
        let before = book.to_json();
        let coordinates = DrawingCoordinates::new(
            &Default::default(),
            &Default::default(),
            [48., 12.75],
            &BTreeSet::new(),
            &mut { LIMIT },
        )
        .unwrap();
        assert_eq!(
            book.print_range(0, &coordinates, LIMIT).unwrap(),
            Some([2, 1, 67, 18]),
            "{kind}"
        );
        assert!(book.print_range(0, &coordinates, 256).is_err());
        assert_eq!(book.to_json(), before);
    }
}

#[test]
fn rectangular_gradient_pixels_match_independent_powerpoint_samples() {
    use safe_bash_rust::Shell;
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    // RGB samples from the PowerPoint image accompanying Microsoft's focus
    // clarification. Reconstruct its 796 x 596 logical rectangle, not its UI.
    let gradient = circular_gradient(
        r#"<a:fillToRect l="10000" t="30000" r="80000" b="20000"/>"#,
        "",
    ).replace("circle", "rect").replace(r#"<a:gs pos="0"><a:srgbClr val="FFFF00"/>"#,
        r#"<a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="1000"><a:srgbClr val="FFFF00"/>"#);
    let book = theme_shape(&gradient, "");
    let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    let drawing = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    drawing.content = String::from_utf8(drawing.content.clone())
        .unwrap()
        .replace(
            r#"cx="1828800" cy="1143000""#,
            r#"cx="7581900" cy="5676900""#,
        )
        .into_bytes();
    let book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/drawing.svg",
        svg.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("rsvg-convert /drawing.svg -o /drawing.png")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let image = terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/drawing.png",
            &Default::default(),
        ))
        .unwrap(),
        LIMIT,
    )
    .unwrap();
    for (x, y, expected) in [
        (390., 248., [164u8, 204, 68]),
        (90., 248., [255, 0, 0]),
        (790., 248., [2, 113, 190]),
        (390., 18., [26, 126, 173]),
        (390., 548., [103, 170, 114]),
        (90., 148., [213, 231, 32]),
        (690., 28., [40, 134, 162]),
        (40., 38., [54, 142, 151]),
    ] {
        let column = (x - views[0].bounds[0]) as usize;
        let row = (y - views[0].bounds[1]) as usize;
        let pixel = image.pixels[row * image.width as usize + column];
        assert!(
            pixel[..3]
                .iter()
                .zip(expected)
                .all(|(a, b)| a.abs_diff(b) <= 3),
            "{x},{y}: {pixel:?}, expected {expected:?}"
        );
        assert_eq!(pixel[3], 255);
    }
}

#[test]
fn rectangular_gradients_keep_uniform_transparency_across_sector_boundaries() {
    use safe_bash_rust::Shell;
    let gradient = r#"<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="CC3300"><a:alpha val="50000"/></a:srgbClr></a:gs><a:gs pos="100000"><a:srgbClr val="CC3300"><a:alpha val="50000"/></a:srgbClr></a:gs></a:gsLst><a:path path="rect"><a:fillToRect l="25000" t="25000" r="25000" b="25000"/></a:path></a:gradFill>"#;
    let book = theme_shape(gradient, "");
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        svg.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("rsvg-convert /in.svg -o /out.png").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let image = terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
        LIMIT,
    )
    .unwrap();
    for y in 2..118 {
        for x in 2..190 {
            let pixel = image.pixels[y * image.width as usize + x];
            assert!(pixel[3].abs_diff(128) <= 1, "{x},{y}: {pixel:?}");
        }
    }
}

#[test]
fn rectangular_corner_gradient_outlines_pad_instead_of_wrapping_and_keep_excel_data() {
    use safe_bash_rust::Shell;
    let gradient = circular_gradient(
        r#"<a:fillToRect r="100000" b="100000"/>"#,
        r#"<a:tileRect l="-100000" t="-100000"/>"#,
    )
    .replace("circle", "rect");
    let book = theme_shape(
        &format!(r#"<a:noFill/><a:ln w="190500">{gradient}</a:ln>"#),
        "",
    );
    let before = book.to_json();
    let xlsx = book.export_xlsx(LIMIT).unwrap();
    let views = render(&book, 0);
    let svg = views[0].svg.as_ref().unwrap();
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        svg.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("rsvg-convert /in.svg -o /out.png").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let image = terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
        LIMIT,
    )
    .unwrap();
    for (x, y, t) in [
        (-5., 60., 0.5),
        (197., 60., 1.),
        (96., -5., 0.5),
        (96., 125., 1.),
    ] {
        let column = (x - views[0].bounds[0]) as usize;
        let row = (y - views[0].bounds[1]) as usize;
        let pixel = image.pixels[row * image.width as usize + column];
        let expected = [255. * (1. - t), 255. * (1. - t) + 112. * t, 192. * t];
        assert!(
            pixel[..3]
                .iter()
                .zip(expected)
                .all(|(&a, b)| (f64::from(a) - b).abs() <= 3.),
            "{x},{y}: {pixel:?}"
        );
        assert_eq!(pixel[3], 255);
    }
    assert_eq!(book.to_json(), before);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), xlsx);
    let reopened = Spreadsheet::from_json(&before, LIMIT).unwrap();
    assert_eq!(render(&reopened, 0)[0].svg, views[0].svg);
}

#[test]
fn rectangular_gradients_keep_degenerate_focus_and_reject_unsupported_focus_without_data_loss() {
    for focus in [
        "",
        r#"<a:fillToRect l="50000" t="50000" r="50000" b="50000"/>"#,
    ] {
        let gradient = circular_gradient(focus, "").replace("circle", "rect");
        let book = theme_shape(&gradient, "");
        let views = render(&book, 0);
        assert!(views[0].svg.is_ok(), "{:?}", views[0].svg);
    }
    for focus in [
        r#"<a:fillToRect l="75000" r="75000"/>"#,
        r#"<a:fillToRect l="-50000"/>"#,
        r#"<a:fillToRect t="NaN"/>"#,
    ] {
        let book = theme_shape(&circular_gradient(focus, "").replace("circle", "rect"), "");
        let before = book.to_json();
        let xlsx = book.export_xlsx(LIMIT).unwrap();
        assert!(render(&book, 0)[0].svg.is_err());
        assert_eq!(book.to_json(), before);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), xlsx);
    }
}

#[test]
fn rectangular_full_focus_preserves_last_zero_stop_color_and_opacity() {
    use safe_bash_rust::Shell;
    let gradient = r#"<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="00FF00"/></a:gs><a:gs pos="-0"><a:srgbClr val="CC3300"><a:alpha val="50000"/></a:srgbClr></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:path path="rect"/></a:gradFill>"#;
    let book = theme_shape(gradient, "");
    let views = render(&book, 0);
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        views[0].svg.as_ref().unwrap().as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("rsvg-convert /in.svg -o /out.png").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let image = terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
        LIMIT,
    )
    .unwrap();
    assert_eq!(
        image.pixels[60 * image.width as usize + 96],
        [204, 51, 0, 128]
    );
}
