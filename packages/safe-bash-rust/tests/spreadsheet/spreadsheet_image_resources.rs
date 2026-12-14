use mcp_protocol_rust::json::Value as Json;
use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};
const LIMIT: usize = 64 * 1024 * 1024;
const FIXTURE: &[u8] = include_bytes!("../fixtures/in-cell-image/embed_image01.xlsx");
const RESOURCE: &str = "assets/picture.png";
fn references(value: &mut Json, source: &str) {
    match value {
        Json::Object(fields) => {
            if fields.iter().any(|(k, v)| {
                String::from_utf16_lossy(k) == "type"
                    && v == &Json::String("image".encode_utf16().collect())
            }) {
                for (key, value) in fields {
                    if String::from_utf16_lossy(key) == "source" {
                        *value = Json::String(source.encode_utf16().collect());
                    }
                }
            } else {
                for (_, value) in fields {
                    references(value, source);
                }
            }
        }
        Json::Array(values) => {
            for value in values {
                references(value, source);
            }
        }
        _ => {}
    }
}
fn document() -> Json {
    let mut doc = Spreadsheet::import_xlsx(FIXTURE, LIMIT).unwrap().to_json();
    references(&mut doc, &format!("resource:{RESOURCE}"));
    doc
}
#[test]
fn unloaded_images_remain_typed_through_calculation_copy_and_json() {
    let mut book = Spreadsheet::from_json(&document(), LIMIT).unwrap();
    book.edit(
        &[
            (0, 1, 0, "=A1"),
            (0, 0, 2, "=VSTACK(A1,A1)"),
            (0, 0, 4, "=TYPE(A1)"),
            (0, 0, 5, "=ISERROR(A1)"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 4, LIMIT).unwrap(), "128");
    assert_eq!(book.display(0, 0, 5, LIMIT).unwrap(), "FALSE");
    let copied = book.cell(0, 1, 2).unwrap().into_owned();
    book.replace_cells(vec![(0, 4, 0, Some(copied))], LIMIT)
        .unwrap();
    let restored = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    for (r, c) in [(0, 0), (1, 0), (0, 2), (1, 2), (4, 0)] {
        let image = restored.formula_image(0, r, c).unwrap();
        assert_eq!(image.source, format!("resource:{RESOURCE}"));
        assert!(image.embedded().is_none());
    }
    assert!(restored.export_xlsx(LIMIT).unwrap_err().contains("image"));
}
#[test]
fn resource_sources_do_not_relax_remote_image_formula_policy() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(0, 0, 0, "=IMAGE(\"resource:assets/picture.png\")")],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "#VALUE!");
    for source in [
        "resource:",
        "resource:bad\nname",
        "file:///picture.png",
        "https://example.org/picture.png",
    ] {
        let mut doc = document();
        references(&mut doc, source);
        assert!(Spreadsheet::from_json(&doc, LIMIT).is_err(), "{source}");
    }
}
fn image() -> safe_bash_rust::commands::spreadsheet::DrawingImage {
    let bytes = parse_zip_archive(FIXTURE)
        .unwrap()
        .into_iter()
        .find(|p| p.name == "xl/media/image1.png")
        .unwrap()
        .content;
    safe_bash_rust::commands::spreadsheet::DrawingImage::read(&bytes, &mut { LIMIT }).unwrap()
}
#[test]
fn hydration_updates_all_references_without_changing_authored_json_or_recalculating() {
    let mut book = Spreadsheet::from_json(&document(), LIMIT).unwrap();
    book.edit(
        &[
            (0, 1, 0, "=A1"),
            (0, 0, 2, "=VSTACK(A1,A1)"),
            (0, 0, 4, "=RAND()"),
        ],
        LIMIT,
    )
    .unwrap();
    let before = book.to_json();
    let random = book.display(0, 0, 4, LIMIT).unwrap();
    book.resolve_image_resource(RESOURCE, Some(&image()), LIMIT)
        .unwrap();
    assert_eq!(book.to_json(), before);
    assert_eq!(book.display(0, 0, 4, LIMIT).unwrap(), random);
    for (r, c) in [(0, 0), (1, 0), (0, 2), (1, 2)] {
        let image = book.formula_image(0, r, c).unwrap();
        assert_eq!(image.resource_id(), Some(RESOURCE));
        assert_eq!(image.embedded().unwrap().0, "image/png");
        assert!(
            image
                .source_url()
                .unwrap()
                .starts_with("data:image/png;base64,")
        );
    }
    let exported = book.export_xlsx(LIMIT).unwrap();
    let parts = parse_zip_archive(&exported).unwrap();
    assert_eq!(
        parts
            .iter()
            .filter(|p| p.name.starts_with("xl/media/"))
            .count(),
        1
    );
    let reopened = Spreadsheet::import_xlsx(&exported, LIMIT).unwrap();
    for (r, c) in [(0, 0), (1, 0), (0, 2), (1, 2)] {
        assert_eq!(
            reopened.formula_image(0, r, c).unwrap().embedded(),
            book.formula_image(0, r, c).unwrap().embedded()
        );
    }
    book.resolve_image_resource(RESOURCE, None, LIMIT).unwrap();
    assert_eq!(book.to_json(), before);
    for (r, c) in [(0, 0), (1, 0), (0, 2), (1, 2)] {
        assert!(book.formula_image(0, r, c).unwrap().embedded().is_none());
    }
    assert!(book.export_xlsx(LIMIT).unwrap_err().contains("image"));
    book.resolve_image_resource(RESOURCE, Some(&image()), LIMIT)
        .unwrap();
    book.edit(&[(0, 9, 9, "Unrelated edit")], LIMIT).unwrap();
    assert!(book.formula_image(0, 1, 2).unwrap().embedded().is_some());
}
#[test]
fn bounded_hydration_is_atomic_and_does_not_load_unreferenced_resources() {
    let mut book = Spreadsheet::from_json(&document(), LIMIT).unwrap();
    let before = book.to_json();
    assert!(
        book.resolve_image_resource(RESOURCE, Some(&image()), 1)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
    assert!(book.formula_image(0, 0, 0).unwrap().embedded().is_none());
    book.resolve_image_resource("other", Some(&image()), LIMIT)
        .unwrap();
    assert!(book.formula_image(0, 0, 0).unwrap().embedded().is_none());
    book.resolve_image_resource(RESOURCE, Some(&image()), LIMIT)
        .unwrap();
    let source = book
        .formula_image(0, 0, 0)
        .unwrap()
        .source_url()
        .unwrap()
        .to_owned();
    assert!(book.resolve_image_resource(RESOURCE, None, 1).is_err());
    assert_eq!(
        book.formula_image(0, 0, 0).unwrap().source_url(),
        Some(source.as_str())
    );
}
