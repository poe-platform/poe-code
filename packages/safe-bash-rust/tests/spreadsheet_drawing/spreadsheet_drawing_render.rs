use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::{DrawingCoordinates, RenderedDrawing, Spreadsheet},
};
const LIMIT: usize = 64 * 1024 * 1024;
const IMAGE: &[u8] = include_bytes!("../fixtures/drawings/image01.xlsx");
const MIXED: &[u8] = include_bytes!("../fixtures/drawings/image06.xlsx");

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
fn render(book: &Spreadsheet) -> Vec<RenderedDrawing> {
    let coordinates = coordinates(book);
    book.sheets[0]
        .drawing
        .as_ref()
        .unwrap()
        .render(book, 0, &coordinates, [0., 0., 2000., 2000.], false, &mut {
            LIMIT
        })
        .unwrap()
}
fn altered(source: &[u8], before: &str, after: &str) -> Spreadsheet {
    let mut parts = parse_zip_archive(source).unwrap();
    let part = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let xml = String::from_utf8(part.content.clone()).unwrap();
    assert!(xml.contains(before));
    part.content = xml.replace(before, after).into_bytes();
    Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap()
}

#[test]
fn original_xlsxwriter_images_render_their_placement_and_embedded_pixels() {
    // Excel-created reference workbooks from XlsxWriter's image comparison tests.
    for (source, expected) in [
        (IMAGE, [256., 160., 32., 32.]),
        (
            include_bytes!("../fixtures/drawings/image02.xlsx").as_slice(),
            [193., 122., 72., 72.],
        ),
        (
            include_bytes!("../fixtures/drawings/image10.xlsx").as_slice(),
            [128., 20., 200., 80.],
        ),
        (
            include_bytes!("../fixtures/drawings/image15.xlsx").as_slice(),
            [141., 22., 200., 80.],
        ),
    ] {
        let book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        let before = book.to_json();
        let views = render(&book);
        assert_eq!(views.len(), 1);
        for (actual, expected) in views[0].bounds.iter().zip(expected) {
            assert!((actual - expected).abs() < 0.01, "{:?}", views[0].bounds);
        }
        let svg = views[0].svg.as_ref().unwrap();
        assert!(
            svg.contains("<image ") && svg.contains("data:image/png;base64,"),
            "{svg}"
        );
        assert_eq!(book.to_json(), before);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), source);
    }
}
#[test]
fn mixed_charts_render_live_values_in_the_original_stacking_order() {
    let mut book = Spreadsheet::import_xlsx(MIXED, LIMIT).unwrap();
    book.edit(&[(0, 0, 0, "42")], LIMIT).unwrap();
    let before = book.to_json();
    let views = render(&book);
    assert_eq!(views.len(), 2);
    assert_eq!(views[0].label, "red.png");
    assert!(views[0].svg.as_ref().unwrap().contains("<image "));
    assert!(
        views[1]
            .svg
            .as_ref()
            .unwrap()
            .contains("data-chart=\"bar\"")
    );
    assert!(views[1].svg.as_ref().unwrap().contains("42"));
    assert_eq!(book.to_json(), before);
}
#[test]
fn image_crop_flip_and_rotation_use_local_geometry() {
    let book = altered(
        IMAGE,
        "<a:stretch>",
        "<a:srcRect l=\"25000\" r=\"25000\"/><a:stretch>",
    );
    let svg = render(&book).remove(0).svg.unwrap();
    assert!(
        svg.contains("x=\"-16.000\"") && svg.contains("width=\"64.000\""),
        "{svg}"
    );
    let book = altered(
        include_bytes!("../fixtures/drawings/image10.xlsx"),
        "<a:xfrm>",
        "<a:xfrm rot=\"5400000\" flipH=\"1\">",
    );
    let view = render(&book).remove(0);
    assert!(
        (view.bounds[0] - 188.).abs() < 0.001 && view.bounds[1].abs() < 0.001,
        "{:?}",
        view.bounds
    );
    // The upper forty pixels rotate outside the requested viewport.
    assert!((view.bounds[2] - 80.).abs() < 0.001 && (view.bounds[3] - 160.).abs() < 0.001);
    let svg = view.svg.unwrap();
    assert!(
        svg.contains("rotate(90.000)") && svg.contains("scale(-1 1)"),
        "{svg}"
    );
}

#[test]
fn clipped_rotated_images_keep_their_local_pixels_and_transform() {
    let book = altered(
        include_bytes!("../fixtures/drawings/image10.xlsx"),
        "<a:xfrm>",
        "<a:xfrm rot=\"5400000\" flipH=\"1\">",
    );
    let before = book.to_json();
    let area = [200., 50., 40., 60.];
    let views = book.sheets[0]
        .drawing
        .as_ref()
        .unwrap()
        .render(&book, 0, &coordinates(&book), area, false, &mut { LIMIT })
        .unwrap();
    assert_eq!(views.len(), 1);
    assert_eq!(views[0].bounds, area);
    let svg = views[0].svg.as_ref().unwrap();
    assert!(svg.contains(r#"width="40.000" height="60.000" viewBox="0 0 40.000 60.000""#));
    assert!(
        svg.contains(
            "translate(28.000 10.000) rotate(90.000) scale(-1 1) translate(-100.000 -40.000)"
        ),
        "{svg}"
    );
    assert!(svg.contains(r#"width="200.000" height="80.000""#));
    assert!(svg.contains("data:image/png;base64,"));
    assert_eq!(book.to_json(), before);
}
#[test]
fn drawing_culling_hidden_objects_and_budget_failures_do_not_mutate_sources() {
    let book = Spreadsheet::import_xlsx(IMAGE, LIMIT).unwrap();
    let drawing = book.sheets[0].drawing.as_ref().unwrap();
    let coordinates = coordinates(&book);
    assert!(
        drawing
            .render(
                &book,
                0,
                &coordinates,
                [1000., 1000., 100., 100.],
                false,
                &mut { LIMIT }
            )
            .unwrap()
            .is_empty()
    );
    assert!(
        drawing
            .render(
                &book,
                0,
                &coordinates,
                [0., 0., 1000., 1000.],
                false,
                &mut 1
            )
            .is_err()
    );
    assert!(
        drawing
            .render(
                &book,
                0,
                &coordinates,
                [0., 0., f64::INFINITY, 1.],
                false,
                &mut { LIMIT }
            )
            .is_err()
    );
    let hidden = altered(
        IMAGE,
        "name=\"Picture 1\"",
        "name=\"Picture 1\" hidden=\"1\"",
    );
    assert!(render(&hidden).is_empty());
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), IMAGE);
}

#[test]
fn alternate_content_selects_one_supported_branch_and_retains_binding_ordinals() {
    for (requires, expected) in [("xdr", "drawing:0"), ("unknown", "drawing:1")] {
        let mut parts = parse_zip_archive(IMAGE).unwrap();
        let part = parts
            .iter_mut()
            .find(|p| p.name == "xl/drawings/drawing1.xml")
            .unwrap();
        let source = String::from_utf8(part.content.clone()).unwrap();
        let start = source.find("<xdr:twoCellAnchor").unwrap();
        let end = source.find("</xdr:twoCellAnchor>").unwrap() + "</xdr:twoCellAnchor>".len();
        let anchor = &source[start..end];
        let wrapper = format!(
            r#"<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:unknown="urn:unsupported"><mc:Choice Requires="{requires}">{anchor}</mc:Choice><mc:Fallback>{anchor}</mc:Fallback></mc:AlternateContent>"#
        );
        part.content = format!("{}{}{}", &source[..start], wrapper, &source[end..]).into_bytes();
        let book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
        let views = render(&book);
        assert_eq!(views.len(), 1);
        assert_eq!(views[0].id, expected);
        assert!(views[0].svg.as_ref().unwrap().contains("<image "));
    }
}
#[test]
fn namespaced_relationships_and_per_object_failures_preserve_other_drawings() {
    let mut parts = parse_zip_archive(MIXED).unwrap();
    let part = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    part.content = String::from_utf8(part.content.clone())
        .unwrap()
        .replace("xmlns:r=", "xmlns:link=")
        .replace("r:embed=", "link:embed=")
        .replace("r:id=", "link:id=")
        .into_bytes();
    let book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    assert!(render(&book).iter().all(|v| v.svg.is_ok()));
    let unsupported = altered(MIXED, "<a:stretch>", "<a:tile/><a:stretch>");
    let views = render(&unsupported);
    assert!(views[0].svg.is_err());
    assert!(views[1].svg.is_ok());
}
#[test]
fn supported_raster_assets_keep_order_and_binary_content() {
    for source in [
        include_bytes!("../fixtures/drawings/image03.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/image04.xlsx"),
        include_bytes!("../fixtures/drawings/image05.xlsx"),
    ] {
        let book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        let views = render(&book);
        assert_eq!(
            views.len(),
            book.sheets[0]
                .drawing
                .as_ref()
                .unwrap()
                .anchors(&book.sheets[0], &mut { LIMIT })
                .unwrap()
                .len()
        );
        assert!(
            views
                .iter()
                .all(|v| v.svg.as_ref().unwrap().contains("data:image/"))
        );
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), source);
    }
}

#[test]
fn unknown_offscreen_objects_do_not_report_visible_failures() {
    let book = altered(IMAGE, "xdr:pic", "xdr:unsupported");
    assert!(render(&book)[0].svg.is_err());
    assert!(
        book.sheets[0]
            .drawing
            .as_ref()
            .unwrap()
            .render(
                &book,
                0,
                &coordinates(&book),
                [1000., 1000., 100., 100.],
                false,
                &mut { LIMIT }
            )
            .unwrap()
            .is_empty()
    );
}
