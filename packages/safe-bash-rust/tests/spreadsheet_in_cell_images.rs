use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};

const LIMIT: usize = 50_000_000;
const SOURCE: &[u8] = include_bytes!("fixtures/in-cell-image/embed_image01.xlsx");

#[test]
fn editable_import_rejects_in_cell_images_before_they_can_be_lost() {
    let parts = parse_zip_archive(SOURCE).unwrap();
    assert!(parts.iter().any(|part| part.name == "xl/media/image1.png"));
    assert!(
        !parts
            .iter()
            .any(|part| part.name.starts_with("xl/drawings/"))
    );
    let error = Spreadsheet::import_xlsx(SOURCE, LIMIT)
        .err()
        .expect("in-cell images must be rejected before a lossy save");
    assert!(error.contains("in-cell images"), "{error}");
}

#[test]
fn in_cell_images_are_detected_through_relationships_and_namespace_prefixes() {
    let mut parts = parse_zip_archive(SOURCE).unwrap();
    for part in &mut parts {
        if part.name == "xl/_rels/workbook.xml.rels" {
            part.content = String::from_utf8(part.content.clone())
                .unwrap()
                .replace("richData/rdrichvaluestructure.xml", "custom/structures.xml")
                .into_bytes();
        } else if part.name == "xl/richData/rdrichvaluestructure.xml" {
            part.name = "xl/custom/structures.xml".into();
            part.content = br#"<r:rvStructures xmlns:r="http://schemas.microsoft.com/office/spreadsheetml/2017/richdata" count="1"><r:s t="_localImage"><r:k n="_rvRel:LocalImageIdentifier" t="i"/><r:k n="CalcOrigin" t="i"/></r:s></r:rvStructures>"#.to_vec();
        }
    }
    let error = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT)
        .err()
        .expect("relocated image metadata must still be rejected");
    assert!(error.contains("in-cell images"), "{error}");
}

#[test]
fn supported_rich_errors_and_dynamic_arrays_still_round_trip() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "#SPILL!"),
            (0, 0, 1, "#CALC!"),
            (0, 0, 2, "=SEQUENCE(2)"),
        ],
        LIMIT,
    )
    .unwrap();
    let restored = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for (row, column, expected) in [(0, 0, "#SPILL!"), (0, 1, "#CALC!"), (1, 2, "2")] {
        assert_eq!(restored.display(0, row, column, LIMIT).unwrap(), expected);
    }
}

#[test]
fn read_only_cell_extraction_keeps_the_image_fallback_available() {
    use safe_bash_rust::{MemoryVfs, SafeBashFs, Shell, ShellOptions};
    let fs = MemoryVfs::new();
    fs.write_file("/image.xlsx", SOURCE).unwrap();
    let mut shell = Shell::new(std::sync::Arc::new(fs), ShellOptions::default());
    for command in ["in2csv /image.xlsx", "soffice --cat /image.xlsx"] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, "#VALUE!\n", "{command}");
    }
}
