use mcp_protocol_rust::json::{self, Value as Json};
use safe_bash_rust::commands::spreadsheet::RecordValue;

fn parse(source: &str) -> Json {
    json::parse(source.as_bytes(), json::Limits::default()).unwrap()
}

#[test]
fn image_records_preserve_typed_resource_identity_and_caption() {
    let input = parse(
        r#"{"type":"image","source":"resource:picture-one","alt_text":"Same caption","decorative":false}"#,
    );
    let value = RecordValue::from_json(&input).unwrap();
    assert_eq!(value.to_json(), input);
    let other = RecordValue::from_json(&parse(r#"{"type":"image","source":"resource:picture-two","alt_text":"Same caption","decorative":false}"#)).unwrap();
    assert_ne!(value, other);
    assert_ne!(value, RecordValue::String("Same caption".into()));
}

#[test]
fn image_records_reject_invalid_resources_and_non_image_sources() {
    for source in [
        "resource:",
        "resource:bad\nname",
        "file:///private.png",
        "data:text/html;base64,PGgxPng8L2gxPg==",
    ] {
        let source = json::stringify(&Json::String(source.encode_utf16().collect()));
        assert!(
            RecordValue::from_json(&parse(&format!(r#"{{"type":"image","source":{source}}}"#)))
                .is_err()
        );
    }
}

#[test]
fn image_record_keys_ignore_captions_layout_and_resource_loading() {
    use safe_bash_rust::commands::{
        codecs::parse_zip_archive,
        spreadsheet::{DrawingImage, Spreadsheet},
    };
    use std::sync::Arc;
    const LIMIT: usize = 50_000_000;
    let fixture = include_bytes!("fixtures/in-cell-image/embed_image01.xlsx");
    let mut book = Spreadsheet::import_xlsx(fixture, LIMIT).unwrap();
    let mut cell = book.cell(0, 0, 0).unwrap().into_owned();
    cell.value = Some(safe_bash_rust::commands::spreadsheet::Value::Image(
        Arc::new(
            safe_bash_rust::commands::spreadsheet::FormulaImage::from_resource(
                "picture", "Caption",
            )
            .unwrap(),
        ),
    ));
    book.replace_cells(vec![(0, 0, 0, Some(cell))], LIMIT)
        .unwrap();
    let before = RecordValue::Image(Arc::new(book.formula_image(0, 0, 0).unwrap().clone()));
    let bytes = parse_zip_archive(fixture)
        .unwrap()
        .into_iter()
        .find(|p| p.name == "xl/media/image1.png")
        .unwrap()
        .content;
    let image = DrawingImage::read(&bytes, &mut { LIMIT }).unwrap();
    book.resolve_image_resource("picture", Some(&image), LIMIT)
        .unwrap();
    let mut loaded = book.formula_image(0, 0, 0).unwrap().clone();
    loaded.alt_text = "Another caption".into();
    loaded.sizing = 1;
    let loaded = RecordValue::Image(Arc::new(loaded));
    assert_eq!(before.key().unwrap(), loaded.key().unwrap());
    assert!(!json::stringify(&loaded.to_json()).contains("base64"));
    assert_eq!(
        RecordValue::from_json(&loaded.to_json())
            .unwrap()
            .key()
            .unwrap(),
        before.key().unwrap()
    );
    let other = RecordValue::from_json(&parse(
        r#"{"type":"image","source":"resource:other","alt_text":"Caption"}"#,
    ))
    .unwrap();
    assert_ne!(other.key().unwrap(), before.key().unwrap());
}

#[test]
fn exact_scalar_keys_still_distinguish_display_collisions() {
    for (a, b) in [
        (RecordValue::Number(1.), RecordValue::String("1".into())),
        (
            RecordValue::Boolean(true),
            RecordValue::String("TRUE".into()),
        ),
        (
            RecordValue::Error("#N/A".into()),
            RecordValue::String("#N/A".into()),
        ),
        (RecordValue::Blank, RecordValue::String(String::new())),
    ] {
        assert_ne!(a.key().unwrap(), b.key().unwrap());
    }
    assert_eq!(
        RecordValue::Number(-0.).key().unwrap(),
        RecordValue::Number(0.).key().unwrap()
    );
    assert!(RecordValue::Number(f64::NAN).key().is_err());
}
