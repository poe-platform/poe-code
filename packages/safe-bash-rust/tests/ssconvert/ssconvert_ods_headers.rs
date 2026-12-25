use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn xlsx_literal_headers_export_to_ods_master_regions() {
    // LibreOffice 27.2.0.0.alpha0, commit 7528c0d406012e10c6ce34c3f24bf277302ec695:
    // XlsxWriter 3.2.5 &CHeader audit / &CFooter audit are retained in the master page.
    for (header, footer, expected_header, expected_footer) in [
        (
            "&amp;CHeader audit",
            "&amp;CFooter audit",
            ["", "Header<text:s/>audit", ""],
            ["", "Footer<text:s/>audit", ""],
        ),
        (
            "&amp;LLeft &amp;&amp; &lt;tag&gt;&amp;CCenter&amp;RRight",
            "&amp;LBottom left&amp;RBottom right",
            ["Left<text:s/>&amp;<text:s/>&lt;tag&gt;", "Center", "Right"],
            ["Bottom<text:s/>left", "", "Bottom<text:s/>right"],
        ),
        ("", "", ["", "", ""], ["", "", ""]),
    ] {
        let worksheet = format!(
            r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Value</t></is></c></row></sheetData><headerFooter><oddHeader>{header}</oddHeader><oddFooter>{footer}</oddFooter></headerFooter></worksheet>"#
        );
        let input = office_package_rust::write_zip_stored(&[
            ("_rels/.rels", br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#),
            ("[Content_Types].xml", br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>"#),
            ("xl/workbook.xml", br#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>"#),
            ("xl/_rels/workbook.xml.rels", br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#),
            ("xl/worksheets/sheet1.xml", worksheet.as_bytes()),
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
        let result = shell.exec("ssconvert /input.xlsx /input.gnumeric").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        for (source, exporter) in [
            ("input.xlsx", "Gnumeric_OpenCalc:odf"),
            ("input.xlsx", "Gnumeric_OpenCalc:openoffice"),
            ("input.gnumeric", "Gnumeric_OpenCalc:odf"),
        ] {
            let result = shell
                .exec(&format!("ssconvert -T {exporter} /{source} /output.ods"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let result = shell.exec("unzip -p /output.ods styles.xml").unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let master = result
                .stdout
                .split("<office:master-styles>")
                .nth(1)
                .unwrap()
                .split("</office:master-styles>")
                .next()
                .unwrap();
            for (name, expected) in [("header", expected_header), ("footer", expected_footer)] {
                if expected.iter().all(|value| value.is_empty()) {
                    assert!(!master.contains(&format!("<style:{name}>")), "{master}");
                    continue;
                }
                let content = master
                    .split(&format!("<style:{name}>"))
                    .nth(1)
                    .unwrap_or_else(|| panic!("missing {name}: {master}"))
                    .split(&format!("</style:{name}>"))
                    .next()
                    .unwrap();
                for (region, text) in ["left", "center", "right"].into_iter().zip(expected) {
                    if text.is_empty() {
                        assert!(
                            !content.contains(&format!("<style:region-{region}>")),
                            "{content}"
                        );
                    } else {
                        assert!(content.contains(&format!("<style:region-{region}><text:p>{text}</text:p></style:region-{region}>")), "{content}");
                    }
                }
            }
        }
    }
}
