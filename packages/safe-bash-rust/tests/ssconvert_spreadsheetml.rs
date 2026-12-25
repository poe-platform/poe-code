use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn spreadsheetml_boolean_values_and_refusals_stay_native() {
    // Numeric CSV expectation recorded from Gnumeric 1.12.56, not 1.12.61.
    // Text booleans preserve the existing case-insensitive importer behavior.
    let cases: &[(&[&str], Option<&str>)] = &[
        (&["1", "0"], Some("1,0\n")),
        (
            &["true", "false", "TrUe", "FaLsE"],
            Some("TRUE,FALSE,TRUE,FALSE\n"),
        ),
        (&["1", ""], None),
        (&["1", "1x"], None),
        (&["1", "0x"], None),
        (&["1", "yes"], None),
        (&["1", "truefalse"], None),
    ];
    for &(values, expected) in cases {
        let cells: String = values
            .iter()
            .map(|value| format!(r#"<Cell><Data ss:Type="Boolean">{value}</Data></Cell>"#))
            .collect();
        let input = format!(
            r#"<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S"><Table><Row>{cells}</Row></Table></Worksheet></Workbook>"#
        );
        let fs = Arc::new(MemoryVfs::new().fuse());
        for (path, data) in [
            (b"/input.xml".as_slice(), input.as_bytes()),
            (b"/output.csv".as_slice(), b"existing output".as_slice()),
        ] {
            run_fuse_future(write_fuse_file(&*fs, path, data, &Default::default())).unwrap();
        }
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec("ssconvert -I Gnumeric_Excel:excel_xml -T Gnumeric_stf:stf_csv /input.xml /output.csv").unwrap();
        assert!(!result.used_typescript_bridge, "{values:?}");
        assert_eq!(result.stdout, "", "{values:?}");
        match expected {
            Some(_) => {
                assert_eq!(result.exit_code, 0, "{values:?}: {result:?}");
                assert_eq!(result.stderr, "", "{values:?}");
            }
            None => {
                assert_eq!(result.exit_code, 1, "{values:?}: {result:?}");
                assert_eq!(
                    result.stderr, "ssconvert: invalid SpreadsheetML boolean\n",
                    "{values:?}"
                );
            }
        }
        let output = shell.exec("cat /output.csv").unwrap();
        assert_eq!(output.exit_code, 0, "{output:?}");
        assert_eq!(
            output.stdout,
            expected.unwrap_or("existing output"),
            "{values:?}"
        );
    }
}
