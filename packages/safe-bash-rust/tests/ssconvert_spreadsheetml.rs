use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn spreadsheetml_sum_keeps_nested_aggregate_arguments_when_recalculating() {
    for (formula, recalculated) in [
        ("SUM(1,MAX(2,3))", "4\n"),
        ("SUM(1,2,3)", "6\n"),
        ("SUM(MAX(2,3),1)", "4\n"),
        ("SUM(1,MAX(2,MIN(3,4)),5)", "9\n"),
    ] {
        let input = format!(
            r#"<?xml version='1.0' encoding='utf-8'?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Audit"><Table><Row><Cell ss:Index="1" ss:Formula="={formula}"><Data ss:Type="Number">-777</Data></Cell></Row></Table></Worksheet></Workbook>"#
        );
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/input.xml",
            input.as_bytes(),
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
        for (option, expected) in [("", "-777\n"), ("--recalc", recalculated)] {
            let result = shell.exec(&format!("ssconvert {option} -I Gnumeric_Excel:excel_xml -T Gnumeric_stf:stf_csv /input.xml /output.csv")).unwrap();
            assert!(!result.used_typescript_bridge, "{result:?}");
            assert_eq!(result.exit_code, 0, "{formula} {option}: {result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "");
            let output =
                run_fuse_future(read_fuse_file(&*fs, b"/output.csv", &Default::default())).unwrap();
            assert_eq!(output, expected.as_bytes(), "{formula} {option}");
            let original =
                run_fuse_future(read_fuse_file(&*fs, b"/input.xml", &Default::default())).unwrap();
            assert_eq!(original, input.as_bytes());
        }
    }
}

#[test]
fn spreadsheetml_if_omitted_false_and_short_circuiting_when_recalculating() {
    for (formula, recalculated) in [
        ("IF(0,7)", "FALSE\n"),
        ("IF(1,7)", "7\n"),
        ("IF(0,7,0)", "0\n"),
        ("IF(1=1,&quot;OK&quot;,1/0)", "OK\n"),
        ("IF(0,1/0)", "FALSE\n"),
        ("IF(0,1/0,7)", "7\n"),
        ("IF(1,IF(0,7),1/0)", "FALSE\n"),
    ] {
        let input = format!(
            r#"<?xml version='1.0' encoding='utf-8'?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Audit"><Table><Row><Cell ss:Index="1" ss:Formula="={formula}"><Data ss:Type="Number">-777</Data></Cell></Row></Table></Worksheet></Workbook>"#
        );
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/input.xml",
            input.as_bytes(),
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
        for (option, expected) in [("", "-777\n"), ("--recalc", recalculated)] {
            let result = shell.exec(&format!("ssconvert {option} -I Gnumeric_Excel:excel_xml -T Gnumeric_stf:stf_csv /input.xml /output.csv")).unwrap();
            assert!(!result.used_typescript_bridge, "{result:?}");
            assert_eq!(result.exit_code, 0, "{formula} {option}: {result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "");
            let output =
                run_fuse_future(read_fuse_file(&*fs, b"/output.csv", &Default::default())).unwrap();
            assert_eq!(output, expected.as_bytes(), "{formula} {option}");
            let original =
                run_fuse_future(read_fuse_file(&*fs, b"/input.xml", &Default::default())).unwrap();
            assert_eq!(original, input.as_bytes());
        }
    }
}

#[test]
fn spreadsheetml_sum_propagates_range_errors_when_recalculating() {
    let input = r#"<?xml version='1.0' encoding='utf-8'?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Audit"><Table><Row><Cell ss:Index="1"><Data ss:Type="Error">#N/A</Data></Cell><Cell ss:Index="2"><Data ss:Type="Number">2</Data></Cell><Cell ss:Index="3" ss:Formula="=SUM(RC[-2]:RC[-1])"><Data ss:Type="Number">-777</Data></Cell></Row></Table></Worksheet></Workbook>"#;
    for (input, cached, recalculated) in [
        (input.to_owned(), "#N/A,2,-777\n", "#N/A,2,#N/A\n"),
        (
            input.replace(r#"ss:Type="Error">#N/A"#, r#"ss:Type="Number">3"#),
            "3,2,-777\n",
            "3,2,5\n",
        ),
        (
            input.replace(r#"ss:Type="Error""#, r#"ss:Type="String""#),
            "#N/A,2,-777\n",
            "#N/A,2,2\n",
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/input.xml",
            input.as_bytes(),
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
        for (option, expected) in [("", cached), ("--recalc", recalculated)] {
            let result = shell.exec(&format!("ssconvert {option} -I Gnumeric_Excel:excel_xml -T Gnumeric_stf:stf_csv /input.xml /output.csv")).unwrap();
            assert!(!result.used_typescript_bridge, "{result:?}");
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "");
            let output =
                run_fuse_future(read_fuse_file(&*fs, b"/output.csv", &Default::default())).unwrap();
            assert_eq!(output, expected.as_bytes(), "{option}");
            let original =
                run_fuse_future(read_fuse_file(&*fs, b"/input.xml", &Default::default())).unwrap();
            assert_eq!(original, input.as_bytes());
        }
    }
}

#[test]
fn spreadsheetml_sum_excludes_numeric_text_when_recalculating() {
    let input = r#"<?xml version='1.0' encoding='utf-8'?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Audit"><Table><Row><Cell ss:Index="1"><Data ss:Type="Number">2</Data></Cell><Cell ss:Index="2"><Data ss:Type="String">3</Data></Cell><Cell ss:Index="3"><Data ss:Type="Number">4</Data></Cell><Cell ss:Index="4" ss:Formula="=SUM(RC[-3]:RC[-1])"><Data ss:Type="Number">-777</Data></Cell></Row></Table></Worksheet></Workbook>"#;
    for (input, recalculated) in [
        (input.to_owned(), b"2,3,4,6\n".as_slice()),
        (
            input.replace(r#"ss:Type="String">3"#, r#"ss:Type="Number">3"#),
            b"2,3,4,9\n".as_slice(),
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/input.xml",
            input.as_bytes(),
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
        for (option, expected) in [("", b"2,3,4,-777\n".as_slice()), ("--recalc", recalculated)] {
            let result = shell.exec(&format!("ssconvert {option} -I Gnumeric_Excel:excel_xml -T Gnumeric_stf:stf_csv /input.xml /output.csv")).unwrap();
            assert!(!result.used_typescript_bridge, "{result:?}");
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "");
            let output =
                run_fuse_future(read_fuse_file(&*fs, b"/output.csv", &Default::default())).unwrap();
            assert_eq!(output, expected, "{option}");
        }
    }
}

#[test]
fn spreadsheetml_average_without_numbers_recalculates_to_division_error() {
    let input = r#"<?xml version='1.0' encoding='utf-8'?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Audit"><Table><Row><Cell ss:Index="1"><Data ss:Type="String">x</Data></Cell><Cell ss:Index="3" ss:Formula="=AVERAGE(RC[-2]:RC[-1])"><Data ss:Type="Number">-777</Data></Cell></Row></Table></Worksheet></Workbook>"#;
    for (input, cached, recalculated) in [
        (input.to_owned(), "x,,-777\n", "x,,#DIV/0!\n"),
        (
            input.replace(r#"ss:Type="String">x"#, r#"ss:Type="Number">0"#),
            "0,,-777\n",
            "0,,0\n",
        ),
        (
            input.replace(
                r#"<Data ss:Type="String">x</Data></Cell>"#,
                r#"<Data ss:Type="Number">2</Data></Cell><Cell><Data ss:Type="Number">4</Data></Cell>"#,
            ),
            "2,4,-777\n",
            "2,4,3\n",
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/input.xml",
            input.as_bytes(),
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
        for (option, expected) in [("", cached), ("--recalc", recalculated)] {
            let result = shell.exec(&format!("ssconvert {option} -I Gnumeric_Excel:excel_xml -T Gnumeric_stf:stf_csv /input.xml /output.csv")).unwrap();
            assert!(!result.used_typescript_bridge, "{result:?}");
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "");
            let output =
                run_fuse_future(read_fuse_file(&*fs, b"/output.csv", &Default::default())).unwrap();
            assert_eq!(output, expected.as_bytes(), "{option}");
        }
    }
}

#[test]
fn spreadsheetml_count_excludes_numeric_text_when_recalculating() {
    let input = r#"<?xml version='1.0' encoding='utf-8'?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Audit"><Table><Row><Cell ss:Index="1"><Data ss:Type="Number">2</Data></Cell><Cell ss:Index="2"><Data ss:Type="String">3</Data></Cell><Cell ss:Index="3"><Data ss:Type="String">x</Data></Cell><Cell ss:Index="4" ss:Formula="=COUNT(RC[-3]:RC[-1])"><Data ss:Type="Number">-777</Data></Cell></Row></Table></Worksheet></Workbook>"#;
    // The first case is the exact Gnumeric 1.12.61 reference fixture. The
    // controls change only the declared types, keeping the cell text identical.
    for (input, recalculated) in [
        (input.to_owned(), b"2,3,x,1\n".as_slice()),
        (
            input.replace(r#"ss:Type="String">3"#, r#"ss:Type="Number">3"#),
            b"2,3,x,2\n".as_slice(),
        ),
        (
            input.replace(r#"ss:Type="Number">2"#, r#"ss:Type="String">2"#),
            b"2,3,x,0\n".as_slice(),
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/input.xml",
            input.as_bytes(),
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
        for (option, expected) in [("", b"2,3,x,-777\n".as_slice()), ("--recalc", recalculated)] {
            let result = shell.exec(&format!("ssconvert {option} -I Gnumeric_Excel:excel_xml -T Gnumeric_stf:stf_csv /input.xml /output.csv")).unwrap();
            assert!(!result.used_typescript_bridge, "{result:?}");
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "");
            let output =
                run_fuse_future(read_fuse_file(&*fs, b"/output.csv", &Default::default())).unwrap();
            assert_eq!(output, expected, "{option}");
        }
    }
}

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
