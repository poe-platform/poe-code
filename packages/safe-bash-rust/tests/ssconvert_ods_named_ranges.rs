use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn xlsx_named_range_on_spaced_sheet_keeps_its_reference_and_workbook_scope() {
    // Recorded LibreOffice 27.2.0.0.alpha0 (7528c0d406012e10c6ce34c3f24bf277302ec695)
    // result for XlsxWriter 3.2.5's AuditValue = 'Audit Sheet'!$A$1:
    // table:named-range, cell-range-address="$'Audit Sheet'.$A$1", workbook scope.
    let input = office_package_rust::write_zip_stored(&[
        ("[Content_Types].xml", br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>"#),
        ("_rels/.rels", br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#),
        ("xl/workbook.xml", br#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Audit Sheet" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="AuditValue">'Audit Sheet'!$A$1</definedName></definedNames></workbook>"#),
        ("xl/_rels/workbook.xml.rels", br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#),
        ("xl/worksheets/sheet1.xml", br#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Value</t></is></c></row></sheetData></worksheet>"#),
    ]);
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.xlsx",
        &input,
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
    let result = shell.exec("ssconvert /input.xlsx /output.ods").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let result = shell.exec("unzip -p /output.ods content.xml").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let names = result.stdout.split("</table:table>").nth(1).unwrap();
    assert!(names.contains(r#"<table:named-range table:name="AuditValue" table:cell-range-address="$'Audit Sheet'.$A$1""#), "{names}");
    let result = shell.exec("ssconvert /output.ods /reopened.xlsx").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let result = shell
        .exec("unzip -p /reopened.xlsx xl/workbook.xml")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(
        result
            .stdout
            .contains(r#"<definedName name="AuditValue">'Audit Sheet'!$A$1</definedName>"#),
        "{}",
        result.stdout
    );
}
