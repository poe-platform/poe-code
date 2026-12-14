use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::{DrawingCoordinates, RenderedDrawing, Spreadsheet},
};
const LIMIT: usize = 64 * 1024 * 1024;
const IMAGE: &[u8] = include_bytes!("../fixtures/drawings/image01.xlsx");
const MIXED: &[u8] = include_bytes!("../fixtures/drawings/image06.xlsx");
const CHART: &[u8] = include_bytes!("../fixtures/charts/chart_bar01.xlsx");
const GROUP: &[u8] = include_bytes!("../fixtures/drawings/group.xlsx");

fn workbook(bytes: &[u8], change: impl FnOnce(&str) -> String) -> Spreadsheet {
    let mut parts = parse_zip_archive(bytes).unwrap();
    let part = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    part.content = change(std::str::from_utf8(&part.content).unwrap()).into_bytes();
    Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap_or_else(|e| {
        panic!(
            "{e}: {}",
            String::from_utf8_lossy(
                &parts
                    .iter()
                    .find(|p| p.name == "xl/drawings/drawing1.xml")
                    .unwrap()
                    .content
            )
        )
    })
}
fn coordinates(book: &Spreadsheet) -> DrawingCoordinates {
    let sheet = &book.sheets[0];
    DrawingCoordinates::new(
        &sheet.columns,
        &sheet.rows,
        [
            sheet.default_column_width.unwrap_or(48.),
            sheet.default_row_height.unwrap_or(12.75),
        ],
        &book.filtered_rows(0, LIMIT).unwrap(),
        &mut { LIMIT },
    )
    .unwrap()
}
fn views(book: &Spreadsheet, printing: bool) -> Vec<RenderedDrawing> {
    let coordinates = coordinates(book);
    let mut result = coordinates
        .render_charts(book, 0, [0., 0., 4000., 6000.], printing, LIMIT)
        .unwrap();
    if let Some(drawing) = &book.sheets[0].drawing {
        result.extend(
            drawing
                .render(
                    book,
                    0,
                    &coordinates,
                    [0., 0., 4000., 6000.],
                    printing,
                    &mut { LIMIT },
                )
                .unwrap(),
        );
    }
    result
}

#[test]
fn printing_omits_images_charts_and_groups_without_changing_screen_views() {
    for bytes in [IMAGE, MIXED, CHART, GROUP] {
        let book = workbook(bytes, |s| {
            s.replace(
                "<xdr:clientData/>",
                r#"<xdr:clientData fPrintsWithSheet="0"/>"#,
            )
        });
        let before = book.to_json();
        let screen = views(&book, false);
        assert!(!screen.is_empty());
        assert!(screen.iter().all(|v| v.svg.is_ok()));
        assert!(views(&book, true).is_empty());
        assert_eq!(book.to_json(), before);
        let mut reopened = Spreadsheet::from_json(&before, LIMIT).unwrap();
        reopened.edit(&[(0, 0, 0, "42")], LIMIT).unwrap();
        reopened.edit_axis(0, false, 0, 1, LIMIT).unwrap();
        let reopened =
            Spreadsheet::import_xlsx(&reopened.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(views(&reopened, false).len(), screen.len());
        assert!(views(&reopened, true).is_empty());
    }
}

#[test]
fn print_flag_uses_the_drawing_namespace_and_unqualified_boolean_attribute() {
    for bytes in [IMAGE, CHART] {
        for (client, prints) in [
            (
                r#"<alias:clientData xmlns:alias="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" fPrintsWithSheet="false"/>"#,
                false,
            ),
            (
                r#"<clientData xmlns="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" fPrintsWithSheet=" 0 "/>"#,
                false,
            ),
            (
                r#"<foreign:clientData xmlns:foreign="urn:foreign" fPrintsWithSheet="false"/><xdr:clientData/>"#,
                true,
            ),
            (
                r#"<xdr:clientData xmlns:foreign="urn:foreign" foreign:fPrintsWithSheet="false"/>"#,
                true,
            ),
            (r#"<xdr:clientData fLocksWithSheet="false"/>"#, true),
        ] {
            // The chart-only importer rejects unknown sibling elements; the
            // preserved drawing graph retains them without interpreting them.
            if bytes == CHART && client.starts_with("<foreign:") {
                continue;
            }
            let book = workbook(bytes, |s| s.replace("<xdr:clientData/>", client));
            assert_eq!(views(&book, true).len(), usize::from(prints), "{client}");
            assert_eq!(views(&book, false).len(), 1);
        }
    }
}

#[test]
fn excluded_unsupported_picture_keeps_the_next_printed_chart_and_stable_identity() {
    let book = workbook(MIXED, |s| {
        s.replacen(
            "<xdr:clientData/>",
            r#"<xdr:clientData fPrintsWithSheet="false"/>"#,
            1,
        )
        .replace("<a:stretch>", "<a:tile/><a:stretch>")
    });
    let screen = views(&book, false);
    assert!(screen[0].svg.is_err());
    let printed = views(&book, true);
    assert_eq!(printed.len(), 1);
    assert_eq!(printed[0].id, screen[1].id);
    assert!(
        printed[0]
            .svg
            .as_ref()
            .unwrap()
            .contains("data-chart=\"bar\"")
    );
}

#[test]
fn alternate_content_does_not_print_its_inactive_fallback() {
    let mut book = workbook(IMAGE, |s| {
        let start = s.find("<xdr:twoCellAnchor").unwrap();
        let end = s.find("</xdr:twoCellAnchor>").unwrap() + "</xdr:twoCellAnchor>".len();
        let anchor = &s[start..end];
        let choice = anchor.replace(
            "<xdr:clientData/>",
            r#"<xdr:clientData fPrintsWithSheet="false"/>"#,
        );
        format!(
            r#"{}<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="xdr">{choice}</mc:Choice><mc:Fallback>{anchor}</mc:Fallback></mc:AlternateContent>{}"#,
            &s[..start],
            &s[end..]
        )
    });
    assert_eq!(views(&book, false)[0].id, "drawing:0");
    assert!(views(&book, true).is_empty());
    book.sheets[0].cells.clear();
    let coordinates: DrawingCoordinates = coordinates(&book);
    assert_eq!(book.print_range(0, &coordinates, LIMIT).unwrap(), None);
}
