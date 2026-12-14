use safe_bash_rust::commands::spreadsheet::{
    ArrayFormula, Axis, DrawingAnchor, DrawingCoordinates, DrawingMarker, Spreadsheet, Style,
};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
const LIMIT: usize = 32 * 1024 * 1024;

fn range(book: &Spreadsheet) -> Option<[usize; 4]> {
    let sheet = &book.sheets[0];
    let coordinates = DrawingCoordinates::new(
        &sheet.columns,
        &sheet.rows,
        [30., 15.],
        &BTreeSet::new(),
        &mut { LIMIT },
    )
    .unwrap();
    book.print_range(0, &coordinates, LIMIT).unwrap()
}

#[test]
fn empty_cells_and_font_only_styles_do_not_create_print_pages() {
    let mut book = Spreadsheet::new();
    assert_eq!(range(&book), None);
    book.edit(&[(0, 20, 20, "")], LIMIT).unwrap();
    // An explicitly empty text value can survive import.
    book.edit(&[(0, 10, 10, "'")], LIMIT).unwrap();
    if let Some(cell) = book.sheets[0].cells.get_mut(&(10, 10)) {
        cell.style = Some(Arc::new(Style {
            font: vec![("Bold", "1".into())],
            ..Default::default()
        }));
    }
    assert_eq!(range(&book), None);
}

#[test]
fn print_range_combines_spills_values_zero_and_false() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 2, 3, "=SEQUENCE(3,2)"),
            (0, 9, 1, "0"),
            (0, 8, 8, "FALSE"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(range(&book), Some([2, 1, 9, 8]));
    book.edit(&[(0, 9, 1, ""), (0, 8, 8, "")], LIMIT).unwrap();
    assert_eq!(range(&book), Some([2, 3, 4, 4]));
}

#[test]
fn blank_merged_template_and_cell_fills_are_printable() {
    let mut book = Spreadsheet::new();
    book.merge_cells(0, &[[4, 3, 3, 2]], false, LIMIT).unwrap();
    assert_eq!(range(&book), Some([4, 3, 5, 5]));
    book.edit(&[(0, 1, 7, "'")], LIMIT).unwrap();
    book.sheets[0].cells.get_mut(&(1, 7)).unwrap().style = Some(Arc::new(Style {
        attributes: vec![("Back", "FFFF00".into())],
        ..Default::default()
    }));
    assert_eq!(range(&book), Some([1, 3, 5, 7]));
}

#[test]
fn print_range_budget_and_unknown_sheet_are_errors() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "1")], LIMIT).unwrap();
    let sheet = &book.sheets[0];
    let coordinates = DrawingCoordinates::new(
        &sheet.columns,
        &sheet.rows,
        [30., 15.],
        &BTreeSet::new(),
        &mut { LIMIT },
    )
    .unwrap();
    assert!(book.print_range(0, &coordinates, 0).is_err());
    assert!(book.print_range(1, &coordinates, LIMIT).is_err());
}

#[test]
fn fixed_array_geometry_uses_width_and_height_and_rejects_invalid_merges() {
    let mut book = Spreadsheet::new();
    book.sheets[0].arrays.push(ArrayFormula {
        range: [10, 20, 3, 2],
        expression: "1".into(),
        openformula: None,
        formula_display: None,
    });
    assert_eq!(range(&book), Some([10, 20, 11, 22]));
    book.sheets[0].merges.push([0, 0, 0, 2]);
    let coordinates = DrawingCoordinates::new(
        &BTreeMap::new(),
        &BTreeMap::new(),
        [30., 15.],
        &BTreeSet::new(),
        &mut { LIMIT },
    )
    .unwrap();
    assert!(book.print_range(0, &coordinates, LIMIT).is_err());
}

#[test]
fn hidden_and_filtered_edges_do_not_create_blank_pages() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "hidden"),
            (0, 4, 4, "visible"),
            (0, 9, 9, "hidden"),
        ],
        LIMIT,
    )
    .unwrap();
    for row in [0, 9] {
        book.sheets[0].rows.insert(
            row,
            Axis {
                hidden: true,
                ..Default::default()
            },
        );
    }
    assert_eq!(range(&book), Some([4, 4, 4, 4]));
    let source = &book.sheets[0];
    let coordinates = DrawingCoordinates::new(
        &source.columns,
        &source.rows,
        [30., 15.],
        &BTreeSet::from([4]),
        &mut { LIMIT },
    )
    .unwrap();
    assert_eq!(book.print_range(0, &coordinates, LIMIT).unwrap(), None);
    assert_eq!(
        coordinates.visible_cells([0, 0, 9, 9]).unwrap(),
        Some([1, 0, 8, 9])
    );
    assert_eq!(
        coordinates
            .visible_cells([1_048_575, 16_383, 1_048_575, 16_383])
            .unwrap(),
        Some([1_048_575, 16_383, 1_048_575, 16_383])
    );
}

fn picture(anchor: DrawingAnchor) -> Spreadsheet {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts = parse_zip_archive(include_bytes!("../fixtures/drawings/image01.xlsx")).unwrap();
    let drawing = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let original = std::str::from_utf8(&drawing.content).unwrap();
    let pic =
        &original[original.find("<xdr:pic>").unwrap()..original.find("<xdr:clientData/>").unwrap()];
    let marker = |name, m: DrawingMarker| {
        format!(
            "<xdr:{name}><xdr:col>{}</xdr:col><xdr:colOff>{}</xdr:colOff><xdr:row>{}</xdr:row><xdr:rowOff>{}</xdr:rowOff></xdr:{name}>",
            m.column, m.column_offset, m.row, m.row_offset
        )
    };
    let (tag, position) = match anchor {
        DrawingAnchor::TwoCell { from, to } => (
            "twoCellAnchor",
            format!("{}{}", marker("from", from), marker("to", to)),
        ),
        DrawingAnchor::OneCell {
            from,
            width,
            height,
        } => (
            "oneCellAnchor",
            format!(
                r#"{}<xdr:ext cx="{width}" cy="{height}"/>"#,
                marker("from", from)
            ),
        ),
        DrawingAnchor::Absolute {
            x,
            y,
            width,
            height,
        } => (
            "absoluteAnchor",
            format!(r#"<xdr:pos x="{x}" y="{y}"/><xdr:ext cx="{width}" cy="{height}"/>"#),
        ),
    };
    drawing.content = format!(r#"<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:{tag}>{position}{pic}<xdr:clientData/></xdr:{tag}></xdr:wsDr>"#).into_bytes();
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    book.sheets[0].cells.clear();
    book
}

#[test]
fn all_drawing_placements_stop_at_exclusive_cell_boundaries() {
    let marker = |row, column| DrawingMarker {
        row,
        column,
        row_offset: 0,
        column_offset: 0,
    };
    for anchor in [
        DrawingAnchor::TwoCell {
            from: marker(3, 2),
            to: marker(7, 5),
        },
        DrawingAnchor::OneCell {
            from: marker(3, 2),
            width: 120 * 9525,
            height: 80 * 9525,
        },
        DrawingAnchor::Absolute {
            x: 80 * 9525,
            y: 60 * 9525,
            width: 120 * 9525,
            height: 80 * 9525,
        },
    ] {
        let book = picture(anchor);
        let before = book.to_json();
        assert_eq!(range(&book), Some([3, 2, 6, 4]));
        assert_eq!(book.to_json(), before);
    }
}

#[test]
fn univer_drawing_range_regressions_cover_content_outside_the_cells() {
    // Adapted from Univer 4767b3b309467c283bbd52b725536ca73861e0fc,
    // sheet-drawing-printing.controller.spec.ts, drawing expansion case.
    // Copyright 2023-present DreamNum Co., Ltd.; Apache-2.0, LICENSE.Univer.
    // Keep its four ungrouped bounds and 10px grid. Unlike the original
    // floor(end/10), exact end edges exclude the next empty row/column.
    for (bounds, expected) in [
        ([20, 30, 120, 60], [3, 2, 8, 13]),
        ([40, 50, 120, 60], [4, 4, 10, 15]),
        ([80, 90, 40, 20], [4, 4, 10, 11]),
        ([80, 80, 20, 20], [4, 4, 9, 9]),
    ] {
        let [x, y, width, height] = bounds.map(|v| v * 9525);
        let mut book = picture(DrawingAnchor::Absolute {
            x,
            y,
            width,
            height,
        });
        book.edit(&[(0, 4, 4, "content")], LIMIT).unwrap();
        let coordinates = DrawingCoordinates::new(
            &BTreeMap::new(),
            &BTreeMap::new(),
            [7.5, 7.5],
            &BTreeSet::new(),
            &mut { LIMIT },
        )
        .unwrap();
        assert_eq!(
            book.print_range(0, &coordinates, LIMIT).unwrap(),
            Some(expected)
        );
    }
}

#[test]
fn drawings_clip_at_worksheet_edges_and_zero_size_does_not_add_pages() {
    for (bounds, expected) in [
        ([-20, -10, 60, 30], Some([0, 0, 0, 0])),
        ([0, 0, 0, 30], None),
        ([1_000_000, 0, 50, 30], None),
    ] {
        let [x, y, width, height] = bounds.map(|v| v * 9525);
        assert_eq!(
            range(&picture(DrawingAnchor::Absolute {
                x,
                y,
                width,
                height
            })),
            expected
        );
    }
}

#[test]
fn hidden_drawings_do_not_expand_print_range_or_render() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    for bytes in [
        include_bytes!("../fixtures/drawings/image01.xlsx").as_slice(),
        include_bytes!("../fixtures/charts/chart_bar01.xlsx").as_slice(),
    ] {
        let mut parts = parse_zip_archive(bytes).unwrap();
        let drawing = parts
            .iter_mut()
            .find(|p| p.name == "xl/drawings/drawing1.xml")
            .unwrap();
        drawing.content = std::str::from_utf8(&drawing.content)
            .unwrap()
            .replace("<xdr:cNvPr ", "<xdr:cNvPr hidden=\"1\" ")
            .into_bytes();
        let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
        book.sheets[0].cells.clear();
        assert_eq!(range(&book), None);
        let coordinates = DrawingCoordinates::new(
            &BTreeMap::new(),
            &BTreeMap::new(),
            [30., 15.],
            &BTreeSet::new(),
            &mut { LIMIT },
        )
        .unwrap();
        assert!(
            coordinates
                .render_charts(&book, 0, [0., 0., 2000., 2000.], false, LIMIT)
                .unwrap()
                .is_empty()
        );
        if let Some(drawing) = &book.sheets[0].drawing {
            assert!(
                drawing
                    .render(
                        &book,
                        0,
                        &coordinates,
                        [0., 0., 2000., 2000.],
                        false,
                        &mut { LIMIT }
                    )
                    .unwrap()
                    .is_empty()
            );
        }
    }
}

#[test]
fn nonprinting_drawings_stay_visible_but_do_not_expand_print_bounds() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    // ECMA-376 CT_AnchorClientData defaults fPrintsWithSheet to true.
    // Extend the Excel-authored XlsxWriter image and chart reference workbooks.
    for bytes in [
        include_bytes!("../fixtures/drawings/image01.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/image06.xlsx").as_slice(),
        include_bytes!("../fixtures/charts/chart_bar01.xlsx").as_slice(),
    ] {
        for flag in ["false", "0", " false ", "true", "1", ""] {
            let mut parts = parse_zip_archive(bytes).unwrap();
            let part = parts
                .iter_mut()
                .find(|p| p.name == "xl/drawings/drawing1.xml")
                .unwrap();
            let xml = std::str::from_utf8(&part.content).unwrap();
            assert!(xml.contains("<xdr:clientData/>"));
            let client = if flag.is_empty() {
                "<xdr:clientData/>".into()
            } else {
                format!(r#"<xdr:clientData fPrintsWithSheet="{flag}"/>"#)
            };
            part.content = xml.replace("<xdr:clientData/>", &client).into_bytes();
            let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
            book.sheets[0].cells.clear();
            let coordinates = DrawingCoordinates::new(
                &BTreeMap::new(),
                &BTreeMap::new(),
                [30., 15.],
                &BTreeSet::new(),
                &mut { LIMIT },
            )
            .unwrap();
            let views = if let Some(drawing) = &book.sheets[0].drawing {
                drawing
                    .render(
                        &book,
                        0,
                        &coordinates,
                        [0., 0., 2000., 2000.],
                        false,
                        &mut { LIMIT },
                    )
                    .unwrap()
            } else {
                coordinates
                    .render_charts(&book, 0, [0., 0., 2000., 2000.], false, LIMIT)
                    .unwrap()
            };
            assert!(!views.is_empty(), "screen objects disappeared: {flag}");
            assert_eq!(
                range(&book).is_some(),
                !matches!(flag.trim(), "false" | "0"),
                "print flag {flag}"
            );
        }
    }
}

#[test]
fn automatic_print_range_includes_shape_outline_and_rotation() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    for (rotation, expected) in [(0, [7, 3, 14, 7]), (5_400_000, [5, 4, 16, 6])] {
        let mut parts =
            parse_zip_archive(include_bytes!("../fixtures/drawings/textbox01.xlsx")).unwrap();
        let drawing = parts
            .iter_mut()
            .find(|p| p.name == "xl/drawings/drawing1.xml")
            .unwrap();
        let xml = std::str::from_utf8(&drawing.content).unwrap();
        let start = xml.find("<xdr:spPr>").unwrap();
        let end = xml.find("</xdr:spPr>").unwrap() + "</xdr:spPr>".len();
        drawing.content = format!(r#"{}<xdr:spPr><a:xfrm rot="{rotation}"/><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="0099FF"/></a:solidFill><a:ln w="95250"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:round/></a:ln></xdr:spPr>{}"#, &xml[..start], &xml[end..]).into_bytes();
        let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
        book.sheets[0].cells.clear();
        let before = book.to_json();
        let sheet = &book.sheets[0];
        let coordinates = DrawingCoordinates::new(
            &sheet.columns,
            &sheet.rows,
            [48., 15.],
            &BTreeSet::new(),
            &mut { LIMIT },
        )
        .unwrap();
        assert_eq!(
            book.print_range(0, &coordinates, LIMIT).unwrap(),
            Some(expected),
            "rotation {rotation}"
        );
        assert_eq!(book.to_json(), before);
    }
}
