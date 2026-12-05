use safe_bash_rust::commands::spreadsheet::{
    Axis, DrawingAnchor, DrawingCoordinates, DrawingMarker, Spreadsheet, WorksheetDrawing,
};
use std::collections::{BTreeMap, BTreeSet};
const LIMIT: usize = 64 * 1024 * 1024;

fn workbook() -> Spreadsheet {
    let mut book = Spreadsheet::new();
    book.sheets[0].default_row_height = Some(14.5);
    book.sheets[0].default_column_width = Some(48.);
    book.sheets[0].rows.insert(1, Axis { size: Some(14.9), ..Default::default() });
    book.sheets[0].rows.insert(2, Axis { hidden: true, ..Default::default() });
    book.sheets[0].rows.insert(4, Axis { size: Some(0.5), ..Default::default() });
    Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
}
fn near(actual: [f64; 4], expected: [f64; 4]) {
    for (a, b) in actual.into_iter().zip(expected) {
        assert!((a - b).abs() < 0.00011, "{actual:?} != {expected:?}");
    }
}
fn anchor() -> DrawingAnchor {
    DrawingAnchor::TwoCell {
        from: DrawingMarker { row: 3, column: 0, row_offset: 0, column_offset: 0 },
        to: DrawingMarker { row: 6, column: 2, row_offset: 7620, column_offset: 0 },
    }
}
#[test]
fn worksheet_rows_truncate_each_height_before_accumulating_anchor_pixels() {
    let mut book = workbook();
    let before = book.to_json();
    // Excel/XlsxWriter _size_row truncates each height * 4/3, including 14.9pt
    // (19.866px, which distinguishes truncation from rounding). Hidden and
    // subpixel rows contribute zero; EMU marker offsets remain fractional.
    near(book.chart_bounds(0, &[anchor()], LIMIT).unwrap()[0], [0., 38., 128., 38.8]);
    assert_eq!(book.to_json(), before);
    let desired = [7.25, 50.125, 210.75, 70.5];
    let moved = book.chart_anchor_at(0, &anchor(), desired, LIMIT).unwrap();
    near(book.chart_bounds(0, &[moved], LIMIT).unwrap()[0], desired);
    book.edit(&[(0, 8, 0, "1")], LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(reopened.sheets[0].default_row_height, Some(14.5));
    assert_eq!(reopened.sheets[0].rows[&1].size, Some(14.9));
    assert_eq!(reopened.sheets[0].rows[&4].size, Some(0.5));
    near(reopened.chart_bounds(0, &[anchor()], LIMIT).unwrap()[0], [0., 38., 128., 38.8]);
}
fn drawing(mode: &str) -> WorksheetDrawing {
    WorksheetDrawing {
        related: BTreeMap::new(),
        xml: format!(r#"<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><xdr:twoCellAnchor editAs="{mode}"><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>3</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>2</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>6</xdr:row><xdr:rowOff>7620</xdr:rowOff></xdr:to><xdr:graphicFrame><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="chart"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>"#),
        charts: BTreeMap::from([("chart".into(), r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea/></c:chart></c:chartSpace>"#.into())]),
    }
}
fn bounds(book: &Spreadsheet) -> [f64; 4] {
    let anchors = book.options.drawings[&0].anchors(&book.sheets[0], &mut { LIMIT }).unwrap();
    book.chart_bounds(0, &anchors, LIMIT).unwrap()[0]
}
#[test]
fn anchor_modes_preserve_pixel_positions_and_sizes_through_row_edits() {
    for mode in ["twoCell", "oneCell", "absolute"] {
        let mut book = workbook();
        book.options.drawings.insert(0, drawing(mode));
        near(bounds(&book), [0., 38., 128., 38.8]);
        book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
        let y = if mode == "absolute" { 38. } else { 57. };
        near(bounds(&book), [0., y, 128., 38.8]);
        book.edit_axis(0, false, 0, -1, LIMIT).unwrap();
        near(bounds(&book), [0., 38., 128., 38.8]);
        let original = book.options.drawings[&0].anchors(&book.sheets[0], &mut { LIMIT }).unwrap().remove(0);
        let desired = [10.25, 20.5, 130.75, 45.125];
        let moved = book.chart_anchor_at(0, &original, desired, LIMIT).unwrap();
        book.options.drawings.get_mut(&0).unwrap().set_anchors(&book.sheets[0], &[moved], &mut { LIMIT }).unwrap();
        near(bounds(&book), desired);
    }
}
#[test]
fn explicitly_supplied_physical_coordinates_keep_fractional_points() {
    let book = workbook();
    let sheet = &book.sheets[0];
    let coordinates = DrawingCoordinates::new(&sheet.columns, &sheet.rows, [48., 14.5], &BTreeSet::from([1]), &mut { LIMIT }).unwrap();
    near(coordinates.bounds(&anchor()).unwrap(), [0., 14.5 / 0.75, 128., (14.5 + 0.5 + 14.5) / 0.75 + 0.8]);
    let desired = [7.25, 50.125, 210.75, 70.5];
    let moved = coordinates.anchor_at(&anchor(), desired).unwrap();
    near(coordinates.bounds(&moved).unwrap(), desired);
}
