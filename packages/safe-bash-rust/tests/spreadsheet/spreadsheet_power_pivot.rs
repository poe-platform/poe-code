use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const SOURCE: &[u8] = include_bytes!("../../../xlsx-ast/src/fixtures/power-pivot-model.xlsx");

#[test]
fn model_only_workbook_cannot_be_imported_as_an_empty_editable_workbook() {
    let parts = parse_zip_archive(SOURCE).unwrap();
    let model = parts
        .iter()
        .find(|part| part.name == "xl/model/item.data")
        .unwrap();
    assert_eq!(model.content.len(), 122_880);
    let error = Spreadsheet::import_xlsx(SOURCE, 50_000_000)
        .err()
        .expect("import must reject the unsupported embedded data model");
    assert!(error.contains("Power Pivot data model"), "{error}");
}

#[test]
fn ssconvert_rejects_model_loss_without_publishing_or_replacing_files() {
    for destination in ["new", "existing", "input"] {
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.xlsx",
            SOURCE,
            &Default::default(),
        ))
        .unwrap();
        if destination == "existing" {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/saved.xlsx",
                b"existing workbook",
                &Default::default(),
            ))
            .unwrap();
        }
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let output = if destination == "input" {
            "input.xlsx"
        } else {
            "saved.xlsx"
        };
        let result = shell
            .exec(&format!("ssconvert input.xlsx {output}"))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(
            result.stderr.contains("Power Pivot data model"),
            "{result:?}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/input.xlsx",
                &Default::default()
            ))
            .unwrap(),
            SOURCE
        );
        if destination == "existing" {
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/saved.xlsx",
                    &Default::default()
                ))
                .unwrap(),
                b"existing workbook"
            );
        } else if destination == "new" {
            assert!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/saved.xlsx",
                    &Default::default()
                ))
                .is_err()
            );
        }
    }
}
