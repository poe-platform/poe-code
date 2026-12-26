use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn forward_chain(length: usize) -> String {
    let rows = format!(
        "{}<Row><Cell ss:Index=\"1\"><Data ss:Type=\"Number\">1</Data></Cell></Row>",
        r#"<Row><Cell ss:Index="1" ss:Formula="=R[1]C+1"><Data ss:Type="Number">-777</Data></Cell></Row>"#.repeat(length - 1)
    );
    format!(
        r#"<?xml version='1.0' encoding='utf-8'?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Audit"><Table>{rows}</Table></Worksheet></Workbook>"#
    )
}

#[test]
fn spreadsheetml_recalculates_forward_dependencies_and_preserves_default_caches() {
    // Import performs four scans; the command's typed recalculation must resolve
    // the complete dependency chain before publishing the exported values.
    for length in [2, 7, 40] {
        let xml = forward_chain(length);
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/input.xml",
            xml.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let recalculated: String = (1..=length).rev().map(|n| format!("{n}\n")).collect();
        let cached = format!("{}1\n", "-777\n".repeat(length - 1));
        for (option, expected) in [("", cached), ("--recalc", recalculated)] {
            let result = shell.exec(&format!("ssconvert {option} -I Gnumeric_Excel:excel_xml -T Gnumeric_stf:stf_csv /input.xml /output.csv")).unwrap();
            assert!(!result.used_typescript_bridge, "{result:?}");
            assert_eq!(result.exit_code, 0, "length={length} {option}: {result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "");
            let output =
                run_fuse_future(read_fuse_file(&*fs, b"/output.csv", &Default::default())).unwrap();
            assert_eq!(output, expected.as_bytes(), "length={length} {option}");
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/input.xml", &Default::default())).unwrap(),
            xml.as_bytes()
        );
    }
}

#[test]
fn spreadsheetml_recalculation_limits_preserve_existing_output() {
    for (length, limit, error) in [
        (
            200,
            1_048_576,
            "ssconvert: formula calculation exceeds input limit\n",
        ),
        (
            7,
            4096,
            "ssconvert: SpreadsheetML workbook exceeds input limit\n",
        ),
    ] {
        let xml = forward_chain(length);
        let fs = Arc::new(MemoryVfs::new().fuse());
        for (path, data) in [
            (b"/input.xml".as_slice(), xml.as_bytes()),
            (b"/output.csv".as_slice(), b"existing output".as_slice()),
        ] {
            run_fuse_future(write_fuse_file(&*fs, path, data, &Default::default())).unwrap();
        }
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(ShellLimits {
            max_input_bytes: limit,
            ..Default::default()
        });
        let result = shell.exec("ssconvert --recalc -I Gnumeric_Excel:excel_xml -T Gnumeric_stf:stf_csv /input.xml /output.csv").unwrap();
        assert!(!result.used_typescript_bridge, "{result:?}");
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, error);
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/output.csv", &Default::default())).unwrap(),
            b"existing output"
        );
    }
}
