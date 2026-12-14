use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn pdf(owner: bool) -> Vec<u8> {
    let owner = if owner { "/P 3 0 R" } else { "" };
    let paint = "1 0 0 rg 0 0 40 30 re f\n";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Rotate 90 /Resources << >> /Annots 7 0 R >>".to_owned(),
        format!("<< /Type /Annot /Subtype /Square /Rect [20 40 60 70] /AP << /N 6 0 R >> {owner} >>"),
        format!("<< /Type /Annot /Subtype /Link /Rect [100 100 150 120] /Dest [3 0 R /Fit] {owner} >>"),
        format!("<< /Type /XObject /Subtype /Form /BBox [0 0 40 30] /Length {} >>\nstream\n{paint}endstream", paint.len()),
        "[4 0 R 5 0 R]".to_owned(),
    ];
    let mut pdf = "%PDF-1.7\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 {}\n0000000000 65535 f ", objects.len() + 1).unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    )
    .unwrap();
    pdf.into_bytes()
}
fn array(value: &Value) -> &[Value] {
    let Value::Array(items) = value else {
        panic!("expected array: {value:?}")
    };
    items
}
fn text(value: &Value) -> String {
    let Value::String(text) = value else {
        panic!("expected string: {value:?}")
    };
    String::from_utf16_lossy(text)
}
fn resolve<'a>(objects: &'a Value, value: &'a Value) -> &'a Value {
    if matches!(value, Value::String(_)) {
        objects
            .get(&format!("obj:{}", text(value)))
            .and_then(|v| {
                v.get("value")
                    .or_else(|| v.get("stream").and_then(|s| s.get("dict")))
            })
            .unwrap_or(value)
    } else {
        value
    }
}
fn numbers(value: &Value) -> Vec<f64> {
    array(value)
        .iter()
        .map(|v| {
            let Value::Number(n) = v else {
                panic!("expected number")
            };
            *n
        })
        .collect()
}

#[test]
fn duplicate_then_flatten_keeps_annotation_geometry_and_appearance_independent() {
    for owner in [false, true] {
        for selective in [false, true] {
            let fs = Arc::new(MemoryVfs::new());
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.pdf",
                &pdf(owner),
                &Default::default(),
            ))
            .unwrap();
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let rotation = if selective { "--rotate=0:2" } else { "" };
            let result = shell.exec(&format!("qpdf in.pdf --pages . 1,1 -- duplicate.pdf && qpdf duplicate.pdf {rotation} --flatten-rotation flat.pdf && qpdf flat.pdf --json --json-key=pages --json-key=qpdf")).unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert!(!result.used_typescript_bridge);
            let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
            let objects = &array(report.get("qpdf").unwrap())[1];
            let pages = array(report.get("pages").unwrap());
            assert_eq!(pages.len(), 2);
            let mut identities = std::collections::BTreeSet::new();
            for (index, entry) in pages.iter().enumerate() {
                let rotated = !selective || index == 0;
                let reference = entry.get("object").unwrap();
                let page = resolve(objects, reference);
                let annotations = array(resolve(objects, page.get("/Annots").unwrap()));
                assert_eq!(annotations.len(), 2);
                for (offset, reference) in annotations.iter().enumerate() {
                    let annotation = resolve(objects, reference);
                    let expected = if offset == 0 {
                        if rotated {
                            [40., 240., 70., 280.]
                        } else {
                            [20., 40., 60., 70.]
                        }
                    } else if rotated {
                        [100., 150., 120., 200.]
                    } else {
                        [100., 100., 150., 120.]
                    };
                    assert_eq!(
                        numbers(annotation.get("/Rect").unwrap()),
                        expected,
                        "owner={owner}, selective={selective}, page={index}, annotation={offset}"
                    );
                    assert!(identities.insert(text(reference)));
                    if owner {
                        assert_eq!(annotation.get("/P"), entry.get("object"));
                    } else {
                        assert!(annotation.get("/P").is_none());
                    }
                    if offset == 1 {
                        assert_eq!(
                            &array(resolve(objects, annotation.get("/Dest").unwrap()))[0],
                            pages[0].get("object").unwrap()
                        );
                    } else {
                        let ap = resolve(objects, annotation.get("/AP").unwrap());
                        let stream = resolve(objects, ap.get("/N").unwrap());
                        if rotated {
                            assert_eq!(
                                numbers(stream.get("/Matrix").unwrap()),
                                [0., -1., 1., 0., 0., 300.]
                            );
                        } else {
                            assert!(stream.get("/Matrix").is_none());
                        }
                        assert_eq!(numbers(stream.get("/BBox").unwrap()), [0., 0., 40., 30.]);
                    }
                }
            }
        }
    }
}
