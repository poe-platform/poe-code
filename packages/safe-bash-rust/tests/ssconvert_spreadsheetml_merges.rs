use safe_bash_rust::commands::spreadsheet::Spreadsheet;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const LIMIT: usize = 64 * 1024 * 1024;

fn workbook(rows: &str) -> String {
    format!(
        r#"<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S"><Table>{rows}</Table></Worksheet></Workbook>"#
    )
}

fn setup(rows: &str) -> (Arc<MemoryVfs>, Shell) {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.xml",
        workbook(rows).as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (fs, shell)
}

#[test]
fn spreadsheetml_merge_across_advances_the_implicit_cell_cursor() {
    // Recorded Gnumeric 1.12.61: MergeAcross=1 puts Wide in A1 and Right in C1,
    // producing "Wide,,Right\n". Zero/two spans and explicit indexes exercise
    // the same SpreadsheetML coordinate rule without invoking a reference tool.
    for (across, next, expected) in [
        (0, "", "Wide,Right\n"),
        (1, "", "Wide,,Right\n"),
        (2, "", "Wide,,,Right\n"),
        (1, r#"ss:Index="5""#, "Wide,,,,Right\n"),
    ] {
        let (_, mut shell) = setup(&format!(
            r#"<Row><Cell ss:MergeAcross="{across}"><Data ss:Type="String">Wide</Data></Cell><Cell {next}><Data ss:Type="String">Right</Data></Cell></Row>"#
        ));
        let result = shell
            .exec("ssconvert -I Gnumeric_Excel:excel_xml -T Gnumeric_stf:stf_csv /input.xml fd://1")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, expected);
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn spreadsheetml_rectangular_and_blank_merges_survive_structured_exports() {
    let (fs, mut shell) = setup(
        r#"<Row><Cell ss:Index="2" ss:MergeAcross="1" ss:MergeDown="1"><Data ss:Type="String">Wide</Data></Cell><Cell><Data ss:Type="String">Right</Data></Cell></Row><Row><Cell><Data ss:Type="String">Left</Data></Cell><Cell ss:Index="4"><Data ss:Type="String">Below right</Data></Cell></Row><Row><Cell ss:MergeAcross="2"/><Cell><Data ss:Type="String">After blank</Data></Cell></Row>"#,
    );
    for (exporter, path) in [
        ("Gnumeric_Excel:xlsx", "/out.xlsx"),
        ("Gnumeric_OpenCalc:odf", "/out.ods"),
        ("Gnumeric_XmlIO:sax:0", "/out.gnumeric"),
    ] {
        let result = shell
            .exec(&format!(
                "ssconvert -I Gnumeric_Excel:excel_xml -T {exporter} /input.xml {path}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{exporter}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let result = shell
            .exec(&format!("ssconvert {path} /reopened.xlsx"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{exporter}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/reopened.xlsx",
            &Default::default(),
        ))
        .unwrap();
        let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        assert_eq!(
            book.sheets[0].merges,
            [[0, 1, 2, 2], [2, 0, 3, 1]],
            "{exporter}"
        );
        for (row, col, expected) in [
            (0, 1, "Wide"),
            (0, 3, "Right"),
            (1, 0, "Left"),
            (1, 3, "Below right"),
            (2, 0, ""),
            (2, 3, "After blank"),
        ] {
            assert_eq!(
                book.display(0, row, col, LIMIT).unwrap(),
                expected,
                "{exporter}"
            );
        }
    }
}

#[test]
fn spreadsheetml_rejects_malformed_merge_spans_before_output_publication() {
    for attrs in [
        r#"ss:MergeAcross="-1""#,
        r#"ss:MergeDown="bad""#,
        r#"ss:MergeAcross="18446744073709551615""#,
        r#"ss:MergeAcross="16384""#,
        r#"ss:MergeDown="1048576""#,
        r#"ss:Index="16384" ss:MergeAcross="1""#,
    ] {
        let (fs, mut shell) = setup(&format!(
            r#"<Row><Cell {attrs}><Data>Wide</Data></Cell></Row>"#
        ));
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/keep.csv",
            b"keep\n",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("ssconvert -I Gnumeric_Excel:excel_xml -T Gnumeric_stf:stf_csv /input.xml /keep.csv").unwrap();
        assert_ne!(result.exit_code, 0, "{attrs}");
        assert!(!result.used_typescript_bridge);
        assert!(result.stdout.is_empty());
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/keep.csv",
                &Default::default()
            ))
            .unwrap(),
            b"keep\n"
        );
    }
}

#[test]
fn spreadsheetml_merged_formulas_use_the_final_coordinates_and_preserve_literal_text() {
    let (_, mut shell) = setup(
        r#"<Row><Cell ss:MergeAcross="1"><Data ss:Type="Number">4</Data></Cell><Cell ss:Formula="=RC[-2]+2"><Data ss:Type="String"></Data></Cell><Cell><Data ss:Type="String">=1+2</Data></Cell><Cell><Data ss:Type="String"></Data></Cell></Row>"#,
    );
    for (option, expected) in [("", "4,,,=1+2,\n"), ("--recalc", "4,,6,=1+2,\n")] {
        let result = shell.exec(&format!("ssconvert {option} -I Gnumeric_Excel:excel_xml -T Gnumeric_stf:stf_csv /input.xml fd://1")).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, expected);
        assert!(!result.used_typescript_bridge);
    }
}
