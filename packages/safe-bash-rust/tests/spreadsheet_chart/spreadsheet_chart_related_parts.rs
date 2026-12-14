use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::{Spreadsheet, WorksheetDrawing, set_chart_title},
};

const LIMIT: usize = 64 * 1024 * 1024;
// Original XlsxWriter regression fixture. Add the related style files written
// by Excel while retaining the fixture's real chart and worksheet definitions.
const BAR: &[u8] = include_bytes!("../fixtures/charts/chart_bar01.xlsx");
const STYLE: &str = r#"<cs:chartStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle" id="251"/>"#;
const COLORS: &str = r#"<cs:colorStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle" meth="cycle" id="10"/>"#;

fn fixture(style: &str) -> Vec<u8> {
    let mut parts = parse_zip_archive(BAR).unwrap();
    let types = parts
        .iter_mut()
        .find(|p| p.name == "[Content_Types].xml")
        .unwrap();
    types.content = String::from_utf8(types.content.clone()).unwrap().replace("</Types>",
        r#"<Override PartName="/xl/charts/style1.xml" ContentType="application/vnd.ms-office.chartstyle+xml"/><Override PartName="/xl/charts/colors1.xml" ContentType="application/vnd.ms-office.chartcolorstyle+xml"/></Types>"#).into_bytes();
    for (name, text) in [
        ("xl/charts/style1.xml", style),
        ("xl/charts/colors1.xml", COLORS),
        (
            "xl/charts/_rels/chart1.xml.rels",
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="style" Type="http://schemas.microsoft.com/office/2011/relationships/chartStyle" Target="style1.xml"/><Relationship Id="colors" Type="http://schemas.microsoft.com/office/2011/relationships/chartColorStyle" Target="colors1.xml"/></Relationships>"#,
        ),
    ] {
        parts.push(safe_bash_rust::commands::archive::TarEntry {
            name: name.into(),
            content: text.as_bytes().to_vec(),
            typeflag: b'0',
            mode: 0o644,
            mtime_ns: 0,
            atime_ns: None,
            uid: 0,
            gid: 0,
            linkname: String::new(),
        });
    }
    serialize_zip_archive(&parts)
}

fn check_parts(output: &[u8], style: &str, count: usize) {
    let parts = parse_zip_archive(output).unwrap();
    assert_eq!(
        parts
            .iter()
            .filter(|p| p.content == style.as_bytes())
            .count(),
        count
    );
    assert_eq!(
        parts
            .iter()
            .filter(|p| p.content == COLORS.as_bytes())
            .count(),
        count
    );
    // A fresh import validates every target; it must remain independently editable.
    let book = Spreadsheet::import_xlsx(output, LIMIT).unwrap();
    assert_eq!(
        book.options.drawings[&0]
            .chart_objects(&mut { LIMIT })
            .unwrap()
            .len(),
        count
    );
}

#[test]
fn related_styles_survive_chart_edits_json_and_repeated_excel_roundtrips() {
    let input = fixture(STYLE);
    let mut book = Spreadsheet::import_xlsx(&input, LIMIT).unwrap();
    let drawing = book
        .options
        .drawings
        .get_mut(&0)
        .expect("Related styles must not disable chart editing");
    for source in drawing.charts.values_mut() {
        *source = set_chart_title(source, Some("Styled edit"), &mut { LIMIT }).unwrap();
    }
    book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    let mut previous_names = None;
    for _ in 0..3 {
        let output = book.export_xlsx(LIMIT).unwrap();
        check_parts(&output, STYLE, 1);
        let names = parse_zip_archive(&output)
            .unwrap()
            .into_iter()
            .map(|p| p.name)
            .collect::<Vec<_>>();
        if let Some(previous) = previous_names {
            assert_eq!(names, previous);
        }
        previous_names = Some(names);
        book = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
        assert!(
            book.options.drawings[&0]
                .charts
                .values()
                .any(|s| s.contains("Styled edit"))
        );
        book.edit(&[(0, 20, 0, "Change")], LIMIT).unwrap();
    }
}

#[test]
fn split_and_composed_chart_records_keep_independent_related_parts() {
    let mut book = Spreadsheet::import_xlsx(&fixture(STYLE), LIMIT).unwrap();
    let drawing = book
        .options
        .drawings
        .get(&0)
        .expect("Chart should be independently editable");
    let objects = drawing.chart_objects(&mut { LIMIT }).unwrap();
    let composed = WorksheetDrawing::from_chart_objects(
        &[("first", &objects[0]), ("second", &objects[0])],
        &mut { LIMIT },
    )
    .unwrap();
    book.options.drawings.insert(0, composed);
    let reopened = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    check_parts(&reopened.export_xlsx(LIMIT).unwrap(), STYLE, 2);
}

#[test]
fn independent_charts_with_colliding_part_names_keep_their_own_styles() {
    let first = Spreadsheet::import_xlsx(&fixture(STYLE), LIMIT).unwrap();
    let second_style = STYLE.replace("251", "252");
    let second = Spreadsheet::import_xlsx(&fixture(&second_style), LIMIT).unwrap();
    let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    book.options.drawings.insert(
        0,
        WorksheetDrawing::from_chart_objects(
            &[
                ("first", &first.options.drawings[&0]),
                ("second", &second.options.drawings[&0]),
            ],
            &mut { LIMIT },
        )
        .unwrap(),
    );
    let output = book.export_xlsx(LIMIT).unwrap();
    let parts = parse_zip_archive(&output).unwrap();
    for style in [STYLE, second_style.as_str()] {
        assert_eq!(
            parts
                .iter()
                .filter(|p| p.content == style.as_bytes())
                .count(),
            1
        );
    }
    let reopened = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
    let split = reopened.options.drawings[&0]
        .chart_objects(&mut { LIMIT })
        .unwrap();
    for (chart, style) in split.into_iter().zip([STYLE, second_style.as_str()]) {
        book.options.drawings.insert(0, chart);
        check_parts(&book.export_xlsx(LIMIT).unwrap(), style, 1);
    }
}

#[test]
fn charts_appended_to_retained_images_keep_related_files() {
    let mut book =
        Spreadsheet::import_xlsx(include_bytes!("../fixtures/drawings/image01.xlsx"), LIMIT).unwrap();
    let mut chart = Spreadsheet::import_xlsx(&fixture(STYLE), LIMIT).unwrap();
    book.options
        .drawings
        .insert(0, chart.options.drawings.remove(&0).unwrap());
    book.edit(&[(0, 30, 8, "Edited")], LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    let parts = parse_zip_archive(&output).unwrap();
    assert_eq!(
        parts
            .iter()
            .filter(|p| p.content == STYLE.as_bytes())
            .count(),
        1
    );
    assert_eq!(
        parts
            .iter()
            .filter(|p| p.content == COLORS.as_bytes())
            .count(),
        1
    );
    let reopened = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
    let again = reopened.export_xlsx(LIMIT).unwrap();
    assert_eq!(output, again);
}

#[test]
fn missing_dependencies_are_rejected_without_dropping_chart_content() {
    let mut parts = parse_zip_archive(&fixture(STYLE)).unwrap();
    parts.retain(|part| part.name != "xl/charts/style1.xml");
    assert!(Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).is_err());
    let book = Spreadsheet::import_xlsx(&fixture(STYLE), LIMIT).unwrap();
    let related = book.options.drawings[&0].related.values().next().unwrap();
    let mut value = related.to_json();
    let mcp_protocol_rust::json::Value::Object(fields) = &mut value else {
        panic!()
    };
    let (_, mcp_protocol_rust::json::Value::Array(parts)) = fields
        .iter_mut()
        .find(|(key, _)| String::from_utf16_lossy(key) == "parts")
        .unwrap()
    else {
        panic!()
    };
    parts.remove(parts.len() - 1);
    assert!(safe_bash_rust::commands::spreadsheet::ChartRelatedParts::from_json(&value).is_err());
}

#[test]
fn legacy_frames_with_related_parts_keep_their_preserved_package() {
    let mut parts = parse_zip_archive(&fixture(STYLE)).unwrap();
    let drawing = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let mut source = String::from_utf8(drawing.content.clone()).unwrap();
    let start = source.find("<a:graphic>").unwrap();
    let end = source[start..].find("</a:graphic>").unwrap() + start + "</a:graphic>".len();
    source.replace_range(start..end, "");
    drawing.content = source.into_bytes();
    let input = serialize_zip_archive(&parts);
    let mut book = Spreadsheet::import_xlsx(&input, LIMIT).unwrap();
    assert!(book.options.drawings.is_empty());
    assert!(book.sheets[0].drawing.is_some());
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), input);
    book.edit(&[(0, 30, 0, "Edit")], LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    assert!(
        parse_zip_archive(&output)
            .unwrap()
            .iter()
            .any(|p| p.content == STYLE.as_bytes())
    );
    assert!(
        Spreadsheet::import_xlsx(&output, LIMIT).unwrap().sheets[0]
            .drawing
            .is_some()
    );
}

#[test]
fn drawing_level_hyperlinks_keep_the_complete_graph() {
    let mut parts = parse_zip_archive(&fixture(STYLE)).unwrap();
    let relations = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/_rels/drawing1.xml.rels")
        .unwrap();
    relations.content = String::from_utf8(relations.content.clone()).unwrap().replace("</Relationships>",
        r#"<Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/chart" TargetMode="External"/></Relationships>"#).into_bytes();
    let input = serialize_zip_archive(&parts);
    let mut book = Spreadsheet::import_xlsx(&input, LIMIT).unwrap();
    assert!(book.options.drawings.is_empty());
    book.edit(&[(0, 30, 0, "Edit")], LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    let parts = parse_zip_archive(&output).unwrap();
    assert!(parts.iter().any(|p| p.content == STYLE.as_bytes()));
    assert!(
        parts
            .iter()
            .any(|p| String::from_utf8_lossy(&p.content).contains("https://example.com/chart"))
    );
    Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
}
