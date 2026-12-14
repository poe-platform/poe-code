use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn text(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("expected string: {value:?}")
    };
    String::from_utf16(value).unwrap()
}
fn array(value: &Value) -> &[Value] {
    let Value::Array(value) = value else {
        panic!("expected array: {value:?}")
    };
    value
}
fn resolve<'a>(objects: &'a Value, value: &'a Value) -> &'a Value {
    if matches!(value, Value::String(_))
        && let Some(object) = objects.get(&format!("obj:{}", text(value)))
    {
        return object.get("value").unwrap();
    }
    value
}

fn linked_pdf(legacy: bool, unique: &str) -> Vec<u8> {
    let named = if legacy { "/target" } else { "(target)" };
    let unique_name = if legacy {
        format!("/{unique}")
    } else {
        format!("({unique})")
    };
    let catalog = if legacy {
        format!("/Dests << /{unique} [4 0 R /XYZ 12 34 2] /target << /D [4 0 R /XYZ 12 34 2] >> >>")
    } else {
        format!(
            "/Names << /Dests << /Kids [ << /Names [({unique}) [4 0 R /XYZ 12 34 2] (target) << /D [4 0 R /XYZ 12 34 2] >>] >> ] >> >>"
        )
    };
    let objects = [
        format!("<< /Type /Catalog /Pages 2 0 R {catalog} >>"),
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>".into(),
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Annots [<< /Subtype /Link /Dest {named} >> << /Subtype /Link /A 5 0 R >> << /Subtype /Link /Dest [4 0 R /XYZ 12 34 2] >> << /Subtype /Link /A << /S /GoToR /F (other.pdf) /D {named} >> >> << /Subtype /Link /Dest {unique_name} >> << /Subtype /Link /A << /S /URI /URI (https://example.com/target) >> >>] >>"
        ),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>".into(),
        format!("<< /S /GoTo /D {named} >>"),
    ];
    let mut pdf = "%PDF-1.7\n".to_owned();
    let mut offsets = vec![0];
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 {}\n0000000000 65535 f ", objects.len() + 1).unwrap();
    for offset in offsets.into_iter().skip(1) {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF",
        objects.len() + 1
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn named_destinations_follow_each_source_and_selected_page() {
    for legacy in [false, true] {
        for (operation, ranges, order) in [
            ("pdfunite", "a.pdf b.pdf", vec!["A1", "A2", "B1", "B2"]),
            ("pdfunite", "a.pdf a.pdf", vec!["A1", "A2", "A1", "A2"]),
            ("cat", "A B", vec!["A1", "A2", "B1", "B2"]),
            ("shuffle", "A B", vec!["A1", "B1", "A2", "B2"]),
            ("cat", "B2-1 A2-1", vec!["B2", "B1", "A2", "A1"]),
            ("cat", "A1 B2 A2 B1 A2", vec!["A1", "B2", "A2", "B1", "A2"]),
            ("cat", "A1 B1", vec!["A1", "B1"]),
        ] {
            let fs = Arc::new(MemoryVfs::new());
            for path in [b"/a.pdf", b"/b.pdf"] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    &linked_pdf(legacy, if path == b"/a.pdf" { "A" } else { "B" }),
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
            let result = shell
                .exec(&if operation == "pdfunite" {
                    format!("pdfunite {ranges} out.pdf")
                } else {
                    format!("pdftk A=a.pdf B=b.pdf {operation} {ranges} output out.pdf")
                })
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            let result = shell
                .exec("qpdf out.pdf --json --json-key=pages --json-key=qpdf")
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
            let objects = &array(report.get("qpdf").unwrap())[1];
            let pages = array(report.get("pages").unwrap());
            assert_eq!(pages.len(), order.len());
            for (index, label) in order.iter().enumerate() {
                if !label.ends_with('1') {
                    continue;
                }
                let page = resolve(objects, pages[index].get("object").unwrap());
                let annotations = array(resolve(objects, page.get("/Annots").unwrap()));
                let target = if operation == "pdfunite" { Some(index + 1) } else { order.iter().position(|p| *p == format!("{}2", &label[..1])) };
                for position in [0, 1, 2, 4] {
                    let annot = resolve(objects, &annotations[position]);
                    let dest = if position == 1 {
                        resolve(objects, annot.get("/A").unwrap())
                            .get("/D")
                            .unwrap()
                    } else {
                        annot.get("/Dest").unwrap()
                    };
                    let dest = array(resolve(objects, dest));
                    assert_eq!(
                        &dest[0],
                        target
                            .map(|i| pages[i].get("object").unwrap())
                            .unwrap_or(&Value::Null),
                        "{legacy} {operation} {ranges} {label} link {position}"
                    );
                    assert_eq!(text(&dest[1]), "/XYZ");
                }
                let uri = resolve(
                    objects,
                    resolve(objects, &annotations[5]).get("/A").unwrap(),
                );
                assert_eq!(
                    text(uri.get("/URI").unwrap()),
                    "u:https://example.com/target"
                );
                let remote = resolve(
                    objects,
                    resolve(objects, &annotations[3]).get("/A").unwrap(),
                );
                assert_eq!(
                    text(remote.get("/D").unwrap()),
                    if legacy { "/target" } else { "u:target" }
                );
            }
        }
    }
}
