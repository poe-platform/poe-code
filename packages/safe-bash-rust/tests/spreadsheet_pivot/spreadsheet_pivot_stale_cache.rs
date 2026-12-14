use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};

const LIMIT: usize = 128 * 1024 * 1024;
// ClosedXML 057f5976, MIT: the original workbook has two pivots sharing
// fourteen source fields and one derived grouping field.
const ORIGINAL: &[u8] = include_bytes!("../fixtures/closedxml-pivot-discrete.xlsx");

#[test]
fn resized_sources_keep_cached_results_and_the_original_package() {
    for source in ["A1:M19", "A1:O19", "A1:P19"] {
        let mut parts = parse_zip_archive(ORIGINAL).unwrap();
        let cache = parts.iter_mut()
            .find(|part| part.name == "xl/pivotCache/pivotCacheDefinition1.xml")
            .unwrap();
        let xml = String::from_utf8(cache.content.clone()).unwrap();
        assert!(xml.contains("ref=\"A1:N19\""));
        cache.content = xml.replace("ref=\"A1:N19\"", &format!("ref=\"{source}\""))
            .into_bytes();
        let input = serialize_zip_archive(&parts);
        let book = Spreadsheet::import_xlsx(&input, LIMIT)
            .unwrap_or_else(|error| panic!("{source}: {error}"));
        assert!(book.options.pivots.is_empty(), "{source}");
        let restored = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        for book in [&book, &restored] {
            for row in [7, 17] {
                assert_eq!(book.display(0, row, 1, LIMIT).unwrap(), "171", "{source}");
            }
            assert_eq!(book.display(0, 7, 14, LIMIT).unwrap(), "405", "{source}");
            assert_eq!(book.export_xlsx(LIMIT).unwrap(), input, "{source}");
        }
    }
}

#[test]
fn valid_derived_fields_still_recalculate() {
    let mut book = Spreadsheet::import_xlsx(ORIGINAL, LIMIT).unwrap();
    assert_eq!(book.options.pivots.len(), 2);
    assert!(book.options.pivots.values().all(|pivot| pivot.groupings.len() == 1));
    // Csoport1 is the first data row (Excel C2), after one header row.
    assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "20");
    book.edit(&[(1, 1, 1, "102")], LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "120");
    let saved = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(saved.options.pivots.len(), 2);
    assert_eq!(saved.display(0, 1, 2, LIMIT).unwrap(), "120");
}
