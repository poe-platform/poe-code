use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn convert(formula: &str, recalc: bool) -> (safe_bash_rust::ExecOutput, Arc<MemoryVfs>) {
    let formula = formula.replace('&', "&amp;").replace('"', "&quot;");
    let xml = format!(
        r#"<?xml version='1.0' encoding='utf-8'?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Audit"><Table><Row><Cell ss:Index="1" ss:Formula="={formula}"><Data ss:Type="String">CACHE</Data></Cell></Row></Table></Worksheet></Workbook>"#
    );
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.xml",
        xml.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let recalc = if recalc { "--recalc" } else { "" };
    let result = shell.exec(&format!(
        "ssconvert {recalc} -I Gnumeric_Excel:excel_xml -T Gnumeric_stf:stf_csv input.xml output.csv"
    )).unwrap();
    (result, fs)
}

#[test]
fn spreadsheetml_recalculates_concatenation_without_changing_quoted_literals() {
    for (formula, csv) in [
        (r#""A"&"B""#, "AB\n"),
        (r#""AB""#, "AB\n"),
        (r#""A&B""#, "A&B\n"),
        (r#""A""&""B""#, "\"A\"\"&\"\"B\"\n"),
        (r#""A""&"&"B""C""#, "\"A\"\"&B\"\"C\"\n"),
        (r#"""&"A"&"""#, "A\n"),
        (r#""żółć"&"日本語""#, "żółć日本語\n"),
        (r#""A" & 1+2 & "B""#, "A3B\n"),
        (r#"IF(1,"A"&"B","C&D")"#, "AB\n"),
        (r#"IF(0,"A&B","C")&"D""#, "CD\n"),
        (r#"("A"&"B")&"C""#, "ABC\n"),
        (r#""A"&((1)+(2))"#, "A3\n"),
    ] {
        for recalc in [false, true] {
            let (result, fs) = convert(formula, recalc);
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.exit_code, 0, "{formula}: {}", result.stderr);
            assert!(result.stdout.is_empty(), "{formula}: {}", result.stdout);
            assert!(result.stderr.is_empty(), "{formula}: {}", result.stderr);
            let bytes = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/output.csv",
                &Default::default(),
            ))
            .unwrap();
            let expected = if recalc { csv } else { "CACHE\n" };
            assert_eq!(bytes, expected.as_bytes(), "{formula}, recalc={recalc}");
        }
    }
}

#[test]
fn spreadsheetml_concatenation_obeys_the_formula_length_limit() {
    let formula = format!(r#""{}"&"{}""#, "A".repeat(4093), "B".repeat(4093));
    let (result, fs) = convert(&formula, true);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let bytes = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/output.csv",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        bytes,
        format!("{}{}\n", "A".repeat(4093), "B".repeat(4093)).as_bytes()
    );

    let (result, _) = convert(&format!("{formula}&\"A\""), true);
    assert_eq!(result.exit_code, 1);
    assert!(result.stdout.is_empty());
    assert_eq!(
        result.stderr,
        "ssconvert: SpreadsheetML workbook exceeds input limit\n"
    );
}
