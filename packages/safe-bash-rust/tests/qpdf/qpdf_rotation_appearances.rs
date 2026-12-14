use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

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
        let object = objects.get(&format!("obj:{}", text(value)));
        object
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
fn pdf(existing: bool, offset: bool, flags: u32) -> Vec<u8> {
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 6 0 R 8 0 R 10 0 R] >> >>"
            .to_owned(),
        "<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R 9 0 R] /Count 4 >>".to_owned(),
    ];
    for rotation in [90, 180, 270, 0] {
        let widget = objects.len() + 2;
        let boxes = if offset {
            "/MediaBox [30 20 330 220] /CropBox [40 30 310 210]"
        } else {
            "/MediaBox [0 0 300 200]"
        };
        objects.push(format!("<< /Type /Page /Parent 2 0 R {boxes} /Rotate {rotation} /Annots [{widget} 0 R << /Subtype /Square /Rect [40 40 60 120] /F 4 /AP 11 0 R >>] /Contents 14 0 R /Resources << >> >>"));
        let flags = if rotation == 0 { 4 } else { flags };
        objects.push(format!("<< /Type /Annot /Subtype /Widget /FT /Tx /T (field-{rotation}) /V (Keep me) /Rect [150 70 230 90] /F {flags} /AP 11 0 R >>"));
    }
    objects.push("<< /N 12 0 R /R 13 0 R /D 13 0 R >>".into());
    let paint = "1 0 0 rg 0 0 60 10 re f\n";
    objects.push(format!("<< /Type /XObject /Subtype /Form /BBox [0 0 80 20] {} /Length {} >>\nstream\n{paint}endstream", if existing { "/Matrix [2 0.5 0.25 3 7 11]" } else { "" }, paint.len()));
    objects.push("<< /On 12 0 R /Off 12 0 R >>".into());
    objects.push("<< /Length 0 >>\nstream\nendstream".into());
    let mut pdf = "%PDF-1.4\n".to_owned();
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

#[test]
fn rotation_preserves_shared_normal_rollover_and_down_widget_appearances() {
    for (existing, flags) in [false, true]
        .into_iter()
        .flat_map(|existing| [4, 20, 28].map(|flags| (existing, flags)))
    {
        for offset in [false, true] {
            let fs = Arc::new(MemoryVfs::new());
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.pdf",
                &pdf(existing, offset, flags),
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
            let result = shell.exec("qpdf in.pdf --flatten-rotation out.pdf && qpdf out.pdf --json --json-key=pages --json-key=qpdf").unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
            let objects = &array(report.get("qpdf").unwrap())[1];
            for (i, page) in array(report.get("pages").unwrap()).iter().enumerate() {
                let page = resolve(objects, page.get("object").unwrap());
                let annotation = resolve(
                    objects,
                    &array(resolve(objects, page.get("/Annots").unwrap()))[0],
                );
                assert_eq!(text(annotation.get("/V").unwrap()), "u:Keep me");
                let appearances = resolve(objects, annotation.get("/AP").unwrap());
                let (x, y) = if offset { (360., 240.) } else { (300., 200.) };
                let no_rotate = i != 3 && flags & 16 != 0;
                assert_eq!(
                    annotation.get("/F"),
                    Some(&Value::Number(if i == 3 { 4. } else { f64::from(flags) }))
                );
                assert_eq!(page.get("/Rotate"), Some(&Value::Number(0.)));
                let expected_rect = if no_rotate {
                    [
                        [90., x - 170., 170., x - 150.],
                        [x - 150., y - 110., x - 70., y - 90.],
                        [y - 90., 130., y - 10., 150.],
                    ][i]
                } else {
                    [
                        [70., x - 230., 90., x - 150.],
                        [x - 230., y - 90., x - 150., y - 70.],
                        [y - 90., 150., y - 70., 230.],
                        [150., 70., 230., 90.],
                    ][i]
                };
                assert_eq!(
                    numbers(annotation.get("/Rect").unwrap()),
                    expected_rect,
                    "page {i}, flags={flags}, offset={offset}"
                );
                if no_rotate {
                    let unrotated = resolve(
                        objects,
                        array(report.get("pages").unwrap())[3]
                            .get("object")
                            .unwrap(),
                    );
                    let unrotated = resolve(
                        objects,
                        &array(resolve(objects, unrotated.get("/Annots").unwrap()))[0],
                    );
                    assert_eq!(annotation.get("/AP"), unrotated.get("/AP"));
                }
                let expected = if no_rotate {
                    if existing {
                        [2., 0.5, 0.25, 3., 7., 11.]
                    } else {
                        [1., 0., 0., 1., 0., 0.]
                    }
                } else if existing {
                    [
                        [0.5, -2., 3., -0.25, 11., x - 7.],
                        [-2., -0.5, -0.25, -3., x - 7., y - 11.],
                        [-0.5, 2., -3., 0.25, y - 11., 7.],
                        [2., 0.5, 0.25, 3., 7., 11.],
                    ][i]
                } else {
                    [
                        [0., -1., 1., 0., 0., x],
                        [-1., 0., 0., -1., x, y],
                        [0., 1., -1., 0., y, 0.],
                        [1., 0., 0., 1., 0., 0.],
                    ][i]
                };
                for key in ["/N", "/R", "/D"] {
                    let entry = resolve(objects, appearances.get(key).unwrap());
                    let streams = if key == "/N" {
                        vec![entry]
                    } else {
                        vec![
                            resolve(objects, entry.get("/On").unwrap()),
                            resolve(objects, entry.get("/Off").unwrap()),
                        ]
                    };
                    for stream in streams {
                        if (i == 3 || no_rotate) && !existing {
                            assert!(stream.get("/Matrix").is_none());
                        } else {
                            assert_eq!(
                                numbers(stream.get("/Matrix").expect("rotated appearance matrix")),
                                expected,
                                "page {i}, {key}, existing={existing}, offset={offset}"
                            );
                        }
                        assert_eq!(numbers(stream.get("/BBox").unwrap()), [0., 0., 80., 20.]);
                    }
                }
            }
        }
    }
}
