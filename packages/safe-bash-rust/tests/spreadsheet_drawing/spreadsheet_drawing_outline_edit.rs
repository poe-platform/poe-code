//! Apache POI TestXSLFConnectorShape.testLineDecorations and
//! TestXSLFSimpleShape.testLineStyles, 52401ba0d834014c098a60873f24022ee401df3f
//! (Apache-2.0), using the existing LibreOffice/XlsxWriter worksheet fixtures.
use safe_bash_rust::commands::spreadsheet::{DrawingLineEnd, DrawingStyleEdit, Spreadsheet};
use std::sync::Arc;
const LIMIT: usize = 64 * 1024 * 1024;
const SOURCE: &[u8] = include_bytes!("../fixtures/drawings/connector.xlsx");
fn end(kind: &str, width: &str, length: &str) -> DrawingLineEnd {
    DrawingLineEnd {
        kind: kind.into(),
        width: width.into(),
        length: length.into(),
    }
}
#[test]
fn poi_line_decorations_keep_head_and_tail_shapes_and_sizes_independent() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    let drawing = Arc::make_mut(book.sheets[0].drawing.as_mut().unwrap());
    for (start, finish) in [
        (end("arrow", "med", "med"), end("diamond", "med", "med")),
        (end("diamond", "lg", "med"), end("arrow", "med", "lg")),
        (end("diamond", "med", "lg"), end("arrow", "lg", "med")),
        (end("triangle", "sm", "sm"), end("stealth", "lg", "lg")),
        (end("oval", "med", "med"), end("none", "med", "med")),
    ] {
        drawing
            .set_shape_style(
                0,
                0,
                &[
                    DrawingStyleEdit::Start(Some(start.clone())),
                    DrawingStyleEdit::End(Some(finish.clone())),
                ],
                &mut { LIMIT },
            )
            .unwrap();
        let style = &drawing.shape_styles(0, &mut { LIMIT }).unwrap()[0];
        assert_eq!(style.start, Some(start));
        assert_eq!(style.end, Some(finish));
    }
    drawing
        .set_shape_style(0, 0, &[DrawingStyleEdit::Start(None)], &mut { LIMIT })
        .unwrap();
    let style = &drawing.shape_styles(0, &mut { LIMIT }).unwrap()[0];
    assert_eq!(style.start, None);
    assert_eq!(style.end, Some(end("none", "med", "med")));
    drawing
        .set_shape_style(0, 0, &[DrawingStyleEdit::End(None)], &mut { LIMIT })
        .unwrap();
    assert_eq!(
        drawing.shape_styles(0, &mut { LIMIT }).unwrap()[0].end,
        None
    );
}
#[test]
fn caps_joins_and_compounds_roundtrip_without_changing_other_properties() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    let drawing = Arc::make_mut(book.sheets[0].drawing.as_mut().unwrap());
    for cap in [Some("flat"), Some("sq"), Some("rnd"), None] {
        drawing
            .set_shape_style(
                0,
                0,
                &[DrawingStyleEdit::Cap(cap.map(str::to_owned))],
                &mut { LIMIT },
            )
            .unwrap();
        assert_eq!(
            drawing.shape_styles(0, &mut { LIMIT }).unwrap()[0]
                .cap
                .as_deref(),
            cap
        );
    }
    for join in [Some("round"), Some("bevel"), Some("miter"), None] {
        drawing
            .set_shape_style(
                0,
                0,
                &[DrawingStyleEdit::Join(join.map(str::to_owned))],
                &mut { LIMIT },
            )
            .unwrap();
        assert_eq!(
            drawing.shape_styles(0, &mut { LIMIT }).unwrap()[0]
                .join
                .as_deref(),
            join
        );
    }
    for compound in [
        Some("sng"),
        Some("dbl"),
        Some("thickThin"),
        Some("thinThick"),
        Some("tri"),
        None,
    ] {
        drawing
            .set_shape_style(
                0,
                0,
                &[DrawingStyleEdit::Compound(compound.map(str::to_owned))],
                &mut { LIMIT },
            )
            .unwrap();
        assert_eq!(
            drawing.shape_styles(0, &mut { LIMIT }).unwrap()[0]
                .compound
                .as_deref(),
            compound
        );
    }
    drawing
        .set_shape_style(
            0,
            0,
            &[
                DrawingStyleEdit::Start(Some(end("arrow", "lg", "sm"))),
                DrawingStyleEdit::Cap(Some("sq".into())),
                DrawingStyleEdit::Join(Some("miter".into())),
                DrawingStyleEdit::Compound(Some("dbl".into())),
            ],
            &mut { LIMIT },
        )
        .unwrap();
    book.edit(&[(0, 0, 0, "Edited")], LIMIT).unwrap();
    for saved in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        let style = &saved.sheets[0]
            .drawing
            .as_ref()
            .unwrap()
            .shape_styles(0, &mut { LIMIT })
            .unwrap()[0];
        assert_eq!(style.start, Some(end("arrow", "lg", "sm")));
        assert_eq!(style.cap.as_deref(), Some("sq"));
        assert_eq!(style.join.as_deref(), Some("miter"));
        assert_eq!(style.compound.as_deref(), Some("dbl"));
    }
}
#[test]
fn invalid_and_duplicate_line_edits_preserve_original_bytes() {
    for edits in [
        vec![DrawingStyleEdit::Cap(Some("round".into()))],
        vec![DrawingStyleEdit::Join(Some("custom".into()))],
        vec![DrawingStyleEdit::Compound(Some("double".into()))],
        vec![DrawingStyleEdit::Start(Some(end("triangle", "md", "med")))],
        vec![DrawingStyleEdit::End(Some(end("bad", "med", "med")))],
        vec![
            DrawingStyleEdit::Start(None),
            DrawingStyleEdit::Start(Some(end("none", "med", "med"))),
        ],
        vec![DrawingStyleEdit::Cap(None), DrawingStyleEdit::Cap(None)],
    ] {
        let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
        let before = book.to_json();
        assert!(
            Arc::make_mut(book.sheets[0].drawing.as_mut().unwrap())
                .set_shape_style(0, 0, &edits, &mut { LIMIT })
                .is_err()
        );
        assert_eq!(book.to_json(), before);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), SOURCE);
    }
}

#[test]
fn default_endpoint_sizes_are_noops_and_partial_edits_preserve_extensions() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts = parse_zip_archive(SOURCE).unwrap();
    let part = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    part.content = String::from_utf8(part.content.clone()).unwrap().replace("</a:ln>", r#"<a:miter lim="300000"/><a:headEnd type="arrow" xmlns:x="urn:custom" x:metadata="retained"/><a:tailEnd type="diamond"/><a:extLst><a:ext uri="line-extension"/></a:extLst></a:ln>"#).into_bytes();
    let bytes = serialize_zip_archive(&parts);
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    let before = book.to_json();
    let drawing = Arc::make_mut(book.sheets[0].drawing.as_mut().unwrap());
    assert!(
        drawing
            .set_shape_style(
                0,
                0,
                &[
                    DrawingStyleEdit::Start(Some(end("arrow", "med", "med"))),
                    DrawingStyleEdit::Join(Some("miter".into()))
                ],
                &mut { LIMIT }
            )
            .unwrap()
            .is_empty()
    );
    assert_eq!(book.to_json(), before);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
    let drawing = Arc::make_mut(book.sheets[0].drawing.as_mut().unwrap());
    drawing
        .set_shape_style(
            0,
            0,
            &[
                DrawingStyleEdit::Start(Some(end("triangle", "lg", "sm"))),
                DrawingStyleEdit::Cap(Some("sq".into())),
            ],
            &mut { LIMIT },
        )
        .unwrap();
    let style = &drawing.shape_styles(0, &mut { LIMIT }).unwrap()[0];
    assert_eq!(style.end, Some(end("diamond", "med", "med")));
    for retained in [
        "lim=\"300000\"",
        "x:metadata=\"retained\"",
        "xmlns:x=\"urn:custom\"",
        "uri=\"line-extension\"",
        "val=\"C0504D\"",
    ] {
        assert!(style.properties.contains(retained), "{retained}");
    }
    assert!(style.properties.find("headEnd").unwrap() < style.properties.find("tailEnd").unwrap());
    assert!(style.properties.find("tailEnd").unwrap() < style.properties.find("extLst").unwrap());
    drawing
        .set_shape_style(
            0,
            0,
            &[DrawingStyleEdit::Join(Some("bevel".into()))],
            &mut { LIMIT },
        )
        .unwrap();
    let style = &drawing.shape_styles(0, &mut { LIMIT }).unwrap()[0];
    assert!(!style.properties.contains("miter"));
    assert!(style.properties.contains("bevel"));
}

#[test]
fn edited_arrows_render_and_print_as_additional_geometry() {
    use safe_bash_rust::commands::spreadsheet::DrawingCoordinates;
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    let coordinates = DrawingCoordinates::new(
        &book.sheets[0].columns,
        &book.sheets[0].rows,
        [48., 12.75],
        &Default::default(),
        &mut { LIMIT },
    )
    .unwrap();
    let render = |book: &Spreadsheet, printing| {
        book.sheets[0]
            .drawing
            .as_ref()
            .unwrap()
            .render(
                book,
                0,
                &coordinates,
                [0., 0., 4000., 6000.],
                printing,
                &mut { LIMIT },
            )
            .unwrap()
            .remove(0)
            .svg
            .unwrap()
    };
    let original = render(&book, false);
    Arc::make_mut(book.sheets[0].drawing.as_mut().unwrap())
        .set_shape_style(
            0,
            0,
            &[
                DrawingStyleEdit::Start(Some(end("triangle", "lg", "sm"))),
                DrawingStyleEdit::End(Some(end("diamond", "sm", "lg"))),
                DrawingStyleEdit::Cap(Some("sq".into())),
            ],
            &mut { LIMIT },
        )
        .unwrap();
    for printing in [false, true] {
        let svg = render(&book, printing);
        assert!(svg.matches("<path").count() >= original.matches("<path").count() + 2);
        assert!(svg.contains("stroke-linecap=\"square\""));
        assert!(!svg.contains("NaN") && !svg.contains("Infinity"));
    }
}
