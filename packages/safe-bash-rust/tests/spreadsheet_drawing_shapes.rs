use safe_bash_rust::commands::spreadsheet::{DrawingCoordinates, Spreadsheet};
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
        .render(book, sheet, &coordinates, [0., 0., 4000., 6000.], &mut {
            LIMIT
        })
        .unwrap()
}

#[test]
fn original_textbox_renders_its_text_and_shape_without_changing_the_workbook() {
    let bytes = include_bytes!("fixtures/drawings/textbox01.xlsx");
    let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    let original = book.to_json();
    let views = render(&book, 0);
    assert_eq!(views.len(), 1);
    assert_eq!(views[0].bounds, [256., 160., 192., 120.]);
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
        Spreadsheet::import_xlsx(include_bytes!("fixtures/drawings/textbox32.xlsx"), LIMIT)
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
    let original = include_bytes!("fixtures/drawings/textbox01.xlsx");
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
            .render(&book, 0, &coordinates, [0., 0., 1000., 1000.], &mut 0)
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
