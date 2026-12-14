//! Apache POI TestXSSFDrawing.testXSSFSAddPicture, Apache-2.0,
//! 52401ba0d834014c098a60873f24022ee401df3f: repeat picture references,
//! relationship ownership, and saved/reopened picture anchors.
use safe_bash_rust::commands::{
    codecs::parse_zip_archive,
    spreadsheet::{
        Drawing, DrawingAnchor, DrawingCoordinates, DrawingImage, DrawingMarker, Spreadsheet,
    },
};
use std::sync::Arc;
const LIMIT: usize = 64 * 1024 * 1024;
const SOURCE: &[u8] = include_bytes!("../fixtures/drawings/image01.xlsx");
fn source_image() -> Vec<u8> {
    parse_zip_archive(SOURCE)
        .unwrap()
        .into_iter()
        .find(|p| p.name.ends_with(".png"))
        .unwrap()
        .content
}
fn anchor() -> DrawingAnchor {
    DrawingAnchor::OneCell {
        from: DrawingMarker {
            row: 4,
            column: 2,
            row_offset: 0,
            column_offset: 0,
        },
        width: 1905000,
        height: 952500,
    }
}
fn rendered(book: &Spreadsheet) -> Vec<String> {
    let coordinates = DrawingCoordinates::new(
        &book.sheets[0].columns,
        &book.sheets[0].rows,
        [48., 12.75],
        &Default::default(),
        &mut { LIMIT },
    )
    .unwrap();
    book.sheets[0]
        .drawing
        .as_ref()
        .unwrap()
        .render(book, 0, &coordinates, [0., 0., 1200., 1200.], false, &mut {
            LIMIT
        })
        .unwrap()
        .into_iter()
        .map(|o| o.svg.unwrap())
        .collect()
}
#[test]
fn poi_repeated_pictures_share_media_and_relationships_through_json_and_excel() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    let image = DrawingImage::read(&source_image(), &mut { LIMIT }).unwrap();
    assert!(image.size().iter().all(|&n| n > 0));
    let mut drawing = Drawing::default();
    for i in 0..3 {
        assert_eq!(
            drawing
                .append_image(
                    &book.sheets[0],
                    &image,
                    "Quarterly \"report\" & <preview>",
                    anchor(),
                    &mut { LIMIT }
                )
                .unwrap(),
            i
        );
    }
    book.sheets[0].drawing = Some(Arc::new(drawing));
    let svg = rendered(&book);
    assert_eq!(svg.len(), 3);
    assert!(svg.iter().all(|v| v.contains("data:image/png;base64,")));
    let saved = book.to_json();
    let reopened = Spreadsheet::from_json(&saved, LIMIT).unwrap();
    assert_eq!(rendered(&reopened), svg);
    let exported = book.export_xlsx(LIMIT).unwrap();
    let parts = parse_zip_archive(&exported).unwrap();
    let media: Vec<_> = parts.iter().filter(|p| p.name.ends_with(".png")).collect();
    assert_eq!(media.len(), 1);
    assert_eq!(media[0].content, source_image());
    let rels = parts
        .iter()
        .find(|p| {
            p.name.ends_with(".rels")
                && String::from_utf8_lossy(&p.content).contains("/relationships/image")
        })
        .unwrap();
    assert_eq!(
        String::from_utf8_lossy(&rels.content)
            .matches("/relationships/image")
            .count(),
        1
    );
    let reopened = Spreadsheet::import_xlsx(&exported, LIMIT).unwrap();
    assert_eq!(rendered(&reopened), svg);
    assert_eq!(
        reopened.sheets[0]
            .drawing
            .as_ref()
            .unwrap()
            .anchors(&reopened.sheets[0], &mut { LIMIT })
            .unwrap(),
        vec![anchor(); 3]
    );
    assert!(parts.iter().any(|p| {
        String::from_utf8_lossy(&p.content)
            .contains("descr=\"Quarterly &quot;report&quot; &amp; &lt;preview&gt;\"")
    }));
}
#[test]
fn inserting_into_existing_drawings_reuses_media_and_keeps_other_objects() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    let before = rendered(&book);
    let image = DrawingImage::read(&source_image(), &mut { LIMIT }).unwrap();
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    let count = drawing
        .anchors(&book.sheets[0], &mut { LIMIT })
        .unwrap()
        .len();
    assert_eq!(
        drawing
            .append_image(&book.sheets[0], &image, "Added", anchor(), &mut { LIMIT })
            .unwrap(),
        count
    );
    book.sheets[0].drawing = Some(Arc::new(drawing));
    assert_eq!(&rendered(&book)[..count], &before);
    assert_eq!(
        parse_zip_archive(&book.export_xlsx(LIMIT).unwrap())
            .unwrap()
            .iter()
            .filter(|p| p.name.ends_with(".png"))
            .count(),
        1
    );
}
#[test]
fn raster_formats_are_validated_and_renderable_with_orientation_applied() {
    for bytes in [
        include_bytes!("../fixtures/html-images/pixel.gif").as_slice(),
        include_bytes!("../fixtures/html-images/pixel.bmp"),
        include_bytes!("../fixtures/subsampled-progressive.jpg"),
        include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-6-ru.jpg"),
        include_bytes!("../../../terminal-png-rust/tests/fixtures/tiff/tiff-rgb-raw.tiff"),
    ] {
        let image = DrawingImage::read(bytes, &mut { LIMIT }).unwrap();
        let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
        let mut drawing = Drawing::default();
        drawing
            .append_image(&book.sheets[0], &image, "", anchor(), &mut { LIMIT })
            .unwrap();
        book.sheets[0].drawing = Some(Arc::new(drawing));
        assert!(rendered(&book)[0].contains("<image"));
        let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(rendered(&book), rendered(&reopened));
    }
    let image = DrawingImage::read(
        include_bytes!("../fixtures/wpt-image-orientation/exif-orientation-6-ru.jpg"),
        &mut { LIMIT },
    )
    .unwrap();
    assert_eq!(image.content_type(), "image/png");
}
#[test]
fn invalid_images_text_anchors_and_budgets_do_not_change_the_package() {
    let source = source_image();
    for bytes in [
        b"not an image".as_slice(),
        &source[..source.len() / 2],
        b"\x89PNG\r\n\x1a\n",
    ] {
        assert!(DrawingImage::read(bytes, &mut { LIMIT }).is_err());
    }
    assert!(DrawingImage::read(&source, &mut { 1 }).is_err());
    let image = DrawingImage::read(&source, &mut { LIMIT }).unwrap();
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    let before = book.to_json();
    for (caption, anchor, budget) in [
        ("bad\0caption", anchor(), LIMIT),
        ("", anchor(), 1),
        (
            "",
            DrawingAnchor::Absolute {
                x: 0,
                y: 0,
                width: -1,
                height: 1,
            },
            LIMIT,
        ),
    ] {
        let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
        assert!(
            drawing
                .append_image(&book.sheets[0], &image, caption, anchor, &mut { budget })
                .is_err()
        );
        book.sheets[0].drawing = Some(Arc::new(drawing));
        assert_eq!(book.to_json(), before);
    }
}

#[test]
fn picture_descriptions_keep_attribute_whitespace_and_late_failures_are_atomic() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    let image = DrawingImage::read(&source_image(), &mut { LIMIT }).unwrap();
    let mut drawing = Drawing::default();
    let mut remaining = LIMIT;
    drawing
        .append_image(
            &book.sheets[0],
            &image,
            "First\nSecond\tThird\rEnd",
            anchor(),
            &mut remaining,
        )
        .unwrap();
    book.sheets[0].drawing = Some(Arc::new(drawing));
    let xml = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap())
        .unwrap()
        .into_iter()
        .find(|p| String::from_utf8_lossy(&p.content).contains("descr="))
        .unwrap();
    assert!(
        String::from_utf8_lossy(&xml.content)
            .contains("descr=\"First&#10;Second&#9;Third&#13;End\"")
    );
    let mut original = Drawing::default();
    book.sheets[0].drawing = Some(Arc::new(original.clone()));
    let before = book.to_json();
    assert!(
        original
            .append_image(
                &book.sheets[0],
                &image,
                "First\nSecond\tThird\rEnd",
                anchor(),
                &mut { LIMIT - remaining - 1 }
            )
            .is_err()
    );
    book.sheets[0].drawing = Some(Arc::new(original));
    assert_eq!(book.to_json(), before);
}

#[test]
fn prefixed_relationships_and_escaped_existing_ids_survive_picture_additions() {
    use safe_bash_rust::commands::codecs::serialize_zip_archive;
    let mut parts = parse_zip_archive(SOURCE).unwrap();
    for part in &mut parts {
        if part.name.starts_with("xl/drawings/") {
            let mut xml = String::from_utf8(part.content.clone()).unwrap();
            if part.name.ends_with(".rels") {
                xml = xml
                    .replace("<Relationships ", "<p:Relationships ")
                    .replace("</Relationships>", "</p:Relationships>")
                    .replace("<Relationship ", "<p:Relationship ")
                    .replace("xmlns=", "xmlns:p=");
            }
            part.content = xml.replace("rId1", "image&amp;source").into_bytes();
        }
    }
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    let before = rendered(&book);
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    for bytes in [
        source_image(),
        include_bytes!("../fixtures/html-images/pixel.gif").to_vec(),
    ] {
        let image = DrawingImage::read(&bytes, &mut { LIMIT }).unwrap();
        drawing
            .append_image(&book.sheets[0], &image, "Added", anchor(), &mut { LIMIT })
            .unwrap();
    }
    book.sheets[0].drawing = Some(Arc::new(drawing));
    let svg = rendered(&book);
    assert_eq!(svg.len(), 3);
    assert_eq!(svg[0], before[0]);
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(rendered(&reopened), svg);
}
