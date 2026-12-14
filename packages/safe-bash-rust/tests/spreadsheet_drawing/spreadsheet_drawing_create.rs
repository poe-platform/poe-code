//! Apache POI TestXSSFDrawing.testNew / testReadAnchors / testAbsoluteAnchor,
//! 52401ba0d834014c098a60873f24022ee401df3f (Apache-2.0). Creation contracts are
//! applied to the Rust AST, with its existing XlsxWriter import fixtures.
use safe_bash_rust::commands::spreadsheet::{
    Drawing, DrawingAnchor, DrawingMarker, DrawingPaint, DrawingStyleEdit, Spreadsheet,
    drawing_shape_presets,
};
use std::sync::Arc;
const LIMIT: usize = 64 * 1024 * 1024;
const SOURCE: &[u8] = include_bytes!("../fixtures/drawings/textbox01.xlsx");
fn marker(row: usize, column: usize) -> DrawingMarker {
    DrawingMarker {
        row,
        column,
        row_offset: 0,
        column_offset: 0,
    }
}
fn anchor() -> DrawingAnchor {
    DrawingAnchor::OneCell {
        from: marker(3, 2),
        width: 1905000,
        height: 952500,
    }
}
#[test]
fn poi_created_shapes_textboxes_connectors_and_anchor_modes_survive_excel() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    let mut drawing = Drawing::default();
    let placements = [
        DrawingAnchor::TwoCell {
            from: marker(0, 0),
            to: marker(2, 2),
        },
        anchor(),
        DrawingAnchor::Absolute {
            x: 10000,
            y: 20000,
            width: 1905000,
            height: 952500,
        },
    ];
    for (index, (shape, text)) in [
        ("line", ""),
        ("rect", "Test String & <xml>"),
        ("textBox", "First\nSecond Ω"),
    ]
    .into_iter()
    .enumerate()
    {
        assert_eq!(
            drawing
                .append_shape(
                    &book.sheets[0],
                    shape,
                    text,
                    placements[index].clone(),
                    &mut { LIMIT }
                )
                .unwrap(),
            index
        );
    }
    drawing
        .set_shape_style(
            1,
            0,
            &[DrawingStyleEdit::Fill(DrawingPaint::Rgb("808080".into()))],
            &mut { LIMIT },
        )
        .unwrap();
    book.sheets[0].drawing = Some(Arc::new(drawing));
    book.edit(&[(0, 0, 0, "Changed")], LIMIT).unwrap();
    for saved in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        let drawing = saved.sheets[0].drawing.as_ref().unwrap();
        assert_eq!(
            drawing.anchors(&saved.sheets[0], &mut { LIMIT }).unwrap(),
            placements
        );
        assert!(drawing.text_boxes(0, &mut { LIMIT }).unwrap().is_empty());
        assert_eq!(
            drawing.text_boxes(1, &mut { LIMIT }).unwrap()[0].text,
            "Test String & <xml>"
        );
        assert_eq!(
            drawing.text_boxes(2, &mut { LIMIT }).unwrap()[0].text,
            "First\nSecond Ω"
        );
        assert_eq!(
            drawing.shape_styles(1, &mut { LIMIT }).unwrap()[0].fill,
            Some(DrawingPaint::Rgb("808080".into()))
        );
    }
}
#[test]
fn all_presets_can_be_created_and_existing_parts_survive() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    let original = book.sheets[0]
        .drawing
        .as_ref()
        .unwrap()
        .text_boxes(0, &mut { LIMIT })
        .unwrap()[0]
        .body
        .clone();
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    let presets = drawing_shape_presets().unwrap().collect::<Vec<_>>();
    assert_eq!(presets.len(), 187);
    for (index, preset) in presets.iter().enumerate() {
        assert_eq!(
            drawing
                .append_shape(&book.sheets[0], preset, "", anchor(), &mut { LIMIT })
                .unwrap(),
            index + 1
        );
    }
    assert_eq!(
        drawing.text_boxes(0, &mut { LIMIT }).unwrap()[0].body,
        original
    );
    book.sheets[0].drawing = Some(Arc::new(drawing));
    book.edit(&[(0, 0, 0, "Changed")], LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(
        reopened.sheets[0]
            .drawing
            .as_ref()
            .unwrap()
            .anchors(&reopened.sheets[0], &mut { LIMIT })
            .unwrap()
            .len(),
        188
    );
}
#[test]
fn invalid_shapes_text_anchors_and_budgets_are_atomic() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    let before = book.to_json();
    for (shape, text, position, budget) in [
        ("not-a-shape", "", anchor(), LIMIT),
        ("rect", "bad\0text", anchor(), LIMIT),
        (
            "rect",
            "",
            DrawingAnchor::OneCell {
                from: marker(1048576, 0),
                width: 1,
                height: 1,
            },
            LIMIT,
        ),
        (
            "rect",
            "",
            DrawingAnchor::Absolute {
                x: 0,
                y: 0,
                width: -1,
                height: 1,
            },
            LIMIT,
        ),
        ("rect", "", anchor(), 1),
    ] {
        let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
        assert!(
            drawing
                .append_shape(&book.sheets[0], shape, text, position, &mut { budget })
                .is_err()
        );
        book.sheets[0].drawing = Some(Arc::new(drawing));
        assert_eq!(book.to_json(), before);
    }
}

#[test]
fn paragraph_expansion_obeys_the_xml_parse_budget() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    book.sheets[0].drawing = Some(Arc::new(Drawing::default()));
    let before = book.to_json();
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    assert!(
        drawing
            .append_shape(
                &book.sheets[0],
                "textBox",
                &"\n".repeat(1000),
                anchor(),
                &mut { 512 * 1024 }
            )
            .is_err()
    );
    book.sheets[0].drawing = Some(Arc::new(drawing));
    assert_eq!(book.to_json(), before);
}

#[test]
fn every_created_preset_renders_for_preview_and_print() {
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
    for preset in drawing_shape_presets()
        .unwrap()
        .chain(std::iter::once("textBox"))
    {
        let mut drawing = Drawing::default();
        drawing
            .append_shape(
                &book.sheets[0],
                preset,
                if preset == "textBox" { "Caption" } else { "" },
                anchor(),
                &mut { LIMIT },
            )
            .unwrap();
        book.sheets[0].drawing = Some(Arc::new(drawing));
        for printing in [false, true] {
            let objects = book.sheets[0]
                .drawing
                .as_ref()
                .unwrap()
                .render(
                    &book,
                    0,
                    &coordinates,
                    [0., 0., 1000., 1000.],
                    printing,
                    &mut { LIMIT },
                )
                .unwrap();
            assert_eq!(objects.len(), 1, "{preset}");
            let svg = objects[0]
                .svg
                .as_ref()
                .unwrap_or_else(|error| panic!("{preset}: {error}"));
            assert!(
                !svg.contains("NaN") && !svg.contains("Infinity"),
                "{preset}"
            );
        }
    }
}
