use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};
use safe_bash_rust::vfs::fuse_runtime::*;

const LIMIT: usize = 50_000_000;
const SOURCE: &[u8] = include_bytes!("../fixtures/in-cell-image/embed_image01.xlsx");

#[test]
fn embedded_image_survives_edit_json_and_xlsx_round_trips() {
    let parts = parse_zip_archive(SOURCE).unwrap();
    let bytes = &parts
        .iter()
        .find(|part| part.name == "xl/media/image1.png")
        .unwrap()
        .content;
    let source = format!(
        "data:image/png;base64,{}",
        safe_bash_rust::commands::archive::base64_encode(bytes)
    );
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    for cycle in 0..3 {
        assert_eq!(book.formula_image(0, 0, 0).unwrap().source, source);
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "");
        book.edit(
            &[
                (0, 1, 0, "=A1"),
                (0, 2, 0, "=TYPE(A1)"),
                (0, 0, 2, "unrelated edit"),
            ],
            LIMIT,
        )
        .unwrap();
        assert_eq!(book.formula_image(0, 1, 0).unwrap().source, source);
        assert_eq!(book.display(0, 2, 0, LIMIT).unwrap(), "128");
        book = if cycle == 0 {
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
        } else {
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
        };
    }
    book.edit(&[(0, 0, 0, "42")], LIMIT).unwrap();
    assert!(book.formula_image(0, 0, 0).is_none());
    assert!(book.formula_image(0, 1, 0).is_none());
    assert!(book.to_json().get("xlsx_package").is_none());
    let saved = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    assert!(
        !saved.iter().any(|part| part.content == *bytes),
        "deleted image payload must not be retained"
    );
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
    let book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    assert!(book.formula_image(0, 0, 0).is_some());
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
    use safe_bash_rust::{MemoryVfs, Shell, ShellOptions};
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/image.xlsx",
        SOURCE,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(std::sync::Arc::new(fs.fuse()), ShellOptions::default());
    for command in ["in2csv /image.xlsx", "soffice --cat /image.xlsx"] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, "#VALUE!\n", "{command}");
    }
}

#[test]
fn original_xlsxwriter_embedded_image_corpus_survives_edits_and_reopening() {
    let fixtures: &[(&str, &[u8])] = &[
        (
            "01",
            include_bytes!("../fixtures/in-cell-image/embed_image01.xlsx"),
        ),
        (
            "02",
            include_bytes!("../fixtures/in-cell-image/embed_image02.xlsx"),
        ),
        (
            "03",
            include_bytes!("../fixtures/in-cell-image/embed_image03.xlsx"),
        ),
        (
            "04",
            include_bytes!("../fixtures/in-cell-image/embed_image04.xlsx"),
        ),
        (
            "05",
            include_bytes!("../fixtures/in-cell-image/embed_image05.xlsx"),
        ),
        (
            "06",
            include_bytes!("../fixtures/in-cell-image/embed_image06.xlsx"),
        ),
        (
            "07",
            include_bytes!("../fixtures/in-cell-image/embed_image07.xlsx"),
        ),
        (
            "08",
            include_bytes!("../fixtures/in-cell-image/embed_image08.xlsx"),
        ),
        (
            "09",
            include_bytes!("../fixtures/in-cell-image/embed_image09.xlsx"),
        ),
        (
            "10",
            include_bytes!("../fixtures/in-cell-image/embed_image10.xlsx"),
        ),
        (
            "11",
            include_bytes!("../fixtures/in-cell-image/embed_image11.xlsx"),
        ),
        (
            "12",
            include_bytes!("../fixtures/in-cell-image/embed_image12.xlsx"),
        ),
        (
            "13",
            include_bytes!("../fixtures/in-cell-image/embed_image13.xlsx"),
        ),
    ];
    for (name, fixture) in fixtures {
        let mut book =
            Spreadsheet::import_xlsx(fixture, LIMIT).unwrap_or_else(|e| panic!("{name}: {e}"));
        let images: Vec<_> = book
            .sheets
            .iter()
            .enumerate()
            .flat_map(|(sheet, data)| {
                data.cells.iter().filter_map(move |(&(row, column), cell)| {
                    if let Some(safe_bash_rust::commands::spreadsheet::Value::Image(image)) =
                        &cell.value
                    {
                        Some((sheet, row, column, image.clone()))
                    } else {
                        None
                    }
                })
            })
            .collect();
        assert!(!images.is_empty(), "{name}");
        if matches!(*name, "08" | "09") {
            assert_eq!(images[0].3.alt_text, "Some alt text");
            assert_eq!(images[0].3.decorative, *name == "09");
        }
        book.edit(&[(0, 40, 40, "changed")], LIMIT).unwrap();
        for round in 0..3 {
            book = if round == 0 {
                Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
            } else {
                Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
            };
            for (sheet, row, column, image) in &images {
                assert_eq!(
                    book.formula_image(*sheet, *row, *column),
                    Some(image.as_ref()),
                    "{name}, round {round}"
                );
            }
        }
        let exported = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
        let unique: std::collections::BTreeSet<_> = images
            .iter()
            .map(|(_, _, _, image)| &image.source)
            .collect();
        assert_eq!(
            exported
                .iter()
                .filter(|p| p.name.starts_with("xl/media/"))
                .count(),
            unique.len(),
            "{name}: shared media is written once"
        );
    }
}

#[test]
fn image_metadata_coexists_with_rich_errors_and_dynamic_spills() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    book.edit(
        &[
            (0, 0, 1, "#CALC!"),
            (0, 1, 1, "#SPILL!"),
            (0, 0, 2, "=VSTACK(A1,A1)"),
            (0, 0, 4, "=SEQUENCE(2)"),
        ],
        LIMIT,
    )
    .unwrap();
    for _ in 0..2 {
        book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        for (row, col) in [(0, 0), (0, 2), (1, 2)] {
            assert!(book.formula_image(0, row, col).is_some());
        }
        for (row, col, expected) in [(0, 1, "#CALC!"), (1, 1, "#SPILL!"), (1, 4, "2")] {
            assert_eq!(book.display(0, row, col, LIMIT).unwrap(), expected);
        }
    }
}

#[test]
fn broken_image_metadata_is_rejected_before_a_lossy_save() {
    for (path, before, after) in [
        (
            "xl/richData/_rels/richValueRel.xml.rels",
            "image1.png",
            "missing.png",
        ),
        (
            "xl/richData/_rels/richValueRel.xml.rels",
            "Target=",
            "TargetMode=\"External\" Target=",
        ),
        ("xl/worksheets/sheet1.xml", "vm=\"1\"", "vm=\"99\""),
        ("xl/metadata.xml", "i=\"0\"", "i=\"99\""),
        ("xl/richData/rdrichvalue.xml", "s=\"0\"", "s=\"99\""),
        (
            "xl/richData/rdrichvaluestructure.xml",
            "CalcOrigin",
            "unknownImageField",
        ),
    ] {
        let mut parts = parse_zip_archive(SOURCE).unwrap();
        let part = parts.iter_mut().find(|p| p.name == path).unwrap();
        let source = String::from_utf8(part.content.clone()).unwrap();
        assert!(source.contains(before), "{path}");
        part.content = source.replace(before, after).into_bytes();
        let result = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT);
        assert!(result.is_err(), "{path}: {before} -> {after}");
    }
}

#[test]
fn typed_image_copy_and_bounded_replacement_preserve_identity() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    let image = book.formula_image(0, 0, 0).unwrap().clone();
    let mut cell = book.cell(0, 0, 0).unwrap().into_owned();
    cell.format = Some("\"text prefix\"@".into());
    book.replace_cells(vec![(0, 3, 2, Some(cell.clone()))], LIMIT)
        .unwrap();
    assert_eq!(book.formula_image(0, 3, 2), Some(&image));
    assert_eq!(book.display(0, 3, 2, LIMIT).unwrap(), "");
    let before = book.to_json();
    assert!(book.replace_cells(vec![(0, 4, 2, Some(cell))], 64).is_err());
    assert_eq!(book.to_json(), before);
    book.replace_cells(vec![(0, 0, 0, None)], LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert!(reopened.formula_image(0, 0, 0).is_none());
    assert_eq!(reopened.formula_image(0, 3, 2), Some(&image));
}
