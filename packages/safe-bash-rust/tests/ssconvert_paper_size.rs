use office_package_rust::{
    write_zip_stored,
    xml::{self, Element, Node},
};
use safe_bash_rust::commands::codecs::parse_zip_archive;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn find<'a>(nodes: &'a [Node], name: &str) -> Option<&'a Element> {
    for node in nodes {
        if let Node::Element(element) = node {
            if element.tag.rsplit(':').next() == Some(name) {
                return Some(element);
            }
            if let Some(found) = find(&element.children, name) {
                return Some(found);
            }
        }
    }
    None
}

#[test]
fn xlsx_a4_paper_dimensions_survive_native_ods_export() {
    // Recorded LibreOffice 27.2.0.0.alpha0 (7528c0d406012e10c6ce34c3f24bf277302ec695),
    // XlsxWriter 3.2.5 set_paper(9), set_landscape(): 11.6929in x 8.2681in.
    for orientation in ["landscape", "portrait"] {
        for explicit in [true, false] {
            let paper = if explicit { r#"paperSize="9""# } else { "" };
            let worksheet = format!(
                r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Value</t></is></c></row></sheetData><pageSetup {paper} orientation="{orientation}"/></worksheet>"#
            );
            let input = write_zip_stored(&[
                ("_rels/.rels", br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="book" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#),
                ("[Content_Types].xml", br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>"#),
                ("xl/workbook.xml", br#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>"#),
                ("xl/_rels/workbook.xml.rels", br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#),
                ("xl/worksheets/sheet1.xml", worksheet.as_bytes()),
            ]);
            let fs = Arc::new(MemoryVfs::new());
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/paper.xlsx",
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
            let result = shell.exec("ssconvert /paper.xlsx /paper.ods").unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let output = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/paper.ods",
                &Default::default(),
            ))
            .unwrap();
            let archive = parse_zip_archive(&output).unwrap();
            let styles = archive.iter().find(|p| p.name == "styles.xml").unwrap();
            let nodes =
                xml::parse(std::str::from_utf8(&styles.content).unwrap(), None, None).unwrap();
            let page = find(&nodes.nodes, "page-layout-properties").unwrap();
            let attr = |name: &str| {
                page.attrs
                    .iter()
                    .find(|(key, _)| key == name)
                    .map(|(_, value)| value.as_str())
            };
            assert_eq!(attr("style:print-orientation"), Some(orientation));
            let expected = if orientation == "landscape" {
                [11.6929, 8.2681]
            } else {
                [8.2681, 11.6929]
            };
            for (side, inches) in ["fo:page-width", "fo:page-height"]
                .into_iter()
                .zip(expected)
            {
                if explicit {
                    let points: f64 = attr(side)
                        .expect("explicit A4 dimension")
                        .strip_suffix("pt")
                        .unwrap()
                        .parse()
                        .unwrap();
                    assert!((points / 72. - inches).abs() < 0.0005);
                } else {
                    assert_eq!(attr(side), None);
                }
            }
        }
    }
}
