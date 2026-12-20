use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::{fmt::Write, sync::Arc};

const RICH: &str = "<body xmlns=\"http://www.w3.org/1999/xhtml\"><p style=\"color:#ff0000\">OLD RICH VALUE</p></body>";

const INCOMING: &str = "<body xmlns=\"http://www.w3.org/1999/xhtml\"><p><span style=\"font-weight:bold\">NEW</span> <span style=\"color:#ff0000\">VALUE</span></p></body>";

fn input(rich: bool) -> Vec<u8> {
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R] /DA (/Helv 12 Tf 0 g) /DR << /Font << /Helv 6 0 R >> >> >> >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 260 100] /Resources << >> /Annots [4 0 R 5 0 R] >>".to_owned(),
    ];
    for (i, name) in ["value", "untouched"].iter().enumerate() {
        objects.push(format!(
            "<< /FT /Tx /T ({name}) /V (OLD RICH VALUE) /Ff {} {} /Type /Annot /Subtype /Widget /P 3 0 R /Rect [10 {} 250 {}] /AP << /N 7 0 R >> >>",
            if rich { 1 << 25 } else { 0 },
            if rich { format!("/RV ({RICH})") } else { String::new() },
            10 + i * 40, 40 + i * 40,
        ));
    }
    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_owned());
    let stream = "BT /Helv 12 Tf 0 g 2 10 Td (OLD RICH VALUE) Tj ET";
    objects.push(format!(
        "<< /Type /XObject /Subtype /Form /BBox [0 0 240 30] /Resources << /Font << /Helv 6 0 R >> >> /Length {} >>\nstream\n{stream}\nendstream",
        stream.len()
    ));
    let mut pdf = "%PDF-1.7\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 8\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    pdf.into_bytes()
}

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

fn fields(shell: &mut Shell, path: &str) -> Vec<Value> {
    let result = shell
        .exec(&format!(
            "qpdf {path} --json --json-key=pages --json-key=qpdf"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
    let objects = &array(report.get("qpdf").unwrap())[1];
    array(report.get("pages").unwrap())
        .iter()
        .flat_map(|page| {
            let page = resolve(objects, page.get("object").unwrap());
            array(resolve(objects, page.get("/Annots").unwrap()))
                .iter()
                .map(|field| resolve(objects, field).clone())
                .collect::<Vec<_>>()
        })
        .collect()
}

fn appearance(shell: &mut Shell, path: &str, field: &Value) -> String {
    let reference = text(field.get("/AP").unwrap().get("/N").unwrap());
    let object = reference.split_whitespace().next().unwrap();
    let result = shell
        .exec(&format!(
            "qpdf {path} --show-object={object} --filtered-stream-data"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    result.stdout
}

fn need_appearances(shell: &mut Shell, path: &str) -> bool {
    let result = shell
        .exec(&format!("qpdf {path} --json --json-key=qpdf"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
    let objects = &array(report.get("qpdf").unwrap())[1];
    let trailer = objects.get("trailer").unwrap().get("value").unwrap();
    let catalog = resolve(objects, trailer.get("/Root").unwrap());
    let form = resolve(objects, catalog.get("/AcroForm").unwrap());
    form.get("/NeedAppearances") == Some(&Value::Bool(true))
}

#[test]
fn fdf_fill_preserves_supplied_rich_value_and_plain_fallback() {
    for indirect in [false, true] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let source = input(true);
        let rich_entry = if indirect {
            "2 0 R".to_owned()
        } else {
            format!("({INCOMING})")
        };
        let answers = format!(
            "%FDF-1.2\n1 0 obj << /FDF << /Fields [<< /T (value) /V (NEW VALUE) /RV {rich_entry} >>] >> >> endobj\n2 0 obj ({INCOMING}) endobj\ntrailer << /Root 1 0 R >>\n%%EOF"
        );
        let plain = b"%FDF-1.2\n1 0 obj << /FDF << /Fields [<< /T (value) /V (NEW VALUE) >>] >> >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF";
        for (path, data) in [
            (b"/in".as_slice(), source.as_slice()),
            (b"/answers", answers.as_bytes()),
            (b"/plain", plain.as_slice()),
        ] {
            run_fuse_future(write_fuse_file(&fs.fuse(), path, data, &Default::default())).unwrap();
        }
        let original = fields(&mut shell, "/in");
        let untouched_ap = appearance(&mut shell, "/in", &original[1]);
        for (data, output) in [("/answers", "/rich-filled"), ("/plain", "/plain-filled")] {
            let result = shell
                .exec(&format!("pdftk /in fill_form {data} output {output}"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert!(!result.used_typescript_bridge);
            let actual = fields(&mut shell, output);
            assert_eq!(text(actual[0].get("/V").unwrap()), "u:NEW VALUE");
            assert_eq!(actual[0].get("/Ff"), original[0].get("/Ff"));
            assert_eq!(actual[1], original[1]);
            assert_eq!(appearance(&mut shell, output, &actual[1]), untouched_ap);
            if data == "/answers" {
                assert_eq!(
                    actual[0].get("/RV").map(text),
                    Some(format!("u:{INCOMING}"))
                );
            } else {
                assert!(actual[0].get("/RV").is_none());
            }
            assert_eq!(need_appearances(&mut shell, output), data == "/answers");
            assert!(appearance(&mut shell, output, &actual[0]).contains("(NEW VALUE) Tj"));
        }
        let rich = fields(&mut shell, "/rich-filled");
        let plain = fields(&mut shell, "/plain-filled");
        assert_eq!(
            appearance(&mut shell, "/rich-filled", &rich[0]),
            appearance(&mut shell, "/plain-filled", &plain[0])
        );
        let refilled = shell
            .exec("pdftk /rich-filled fill_form /plain output /refilled")
            .unwrap();
        assert_eq!(refilled.exit_code, 0, "{refilled:?}");
        assert!(fields(&mut shell, "/refilled")[0].get("/RV").is_none());
        assert!(!need_appearances(&mut shell, "/refilled"));
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
            source
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/answers", &Default::default())).unwrap(),
            answers.as_bytes()
        );
    }
}

#[test]
fn plain_fill_discards_optional_rich_value_and_preserves_appearance() {
    for (value, xml) in [
        ("NEW PLAIN VALUE", "NEW PLAIN VALUE"),
        ("A & B < C", "A &amp; B &lt; C"),
        ("OLD RICH VALUE", "OLD RICH VALUE"),
    ] {
        let fs = Arc::new(MemoryVfs::new());
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let answers = format!(
            "<xfdf><fields><field name=\"value\"><value>{xml}</value></field></fields></xfdf>"
        );
        for (path, bytes) in [
            (b"/rich".as_slice(), input(true)),
            (b"/plain", input(false)),
            (b"/answers", answers.into_bytes()),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                &bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let original = fields(&mut shell, "/rich");
        assert_eq!(text(original[0].get("/V").unwrap()), "u:OLD RICH VALUE");
        assert_eq!(text(original[0].get("/RV").unwrap()), format!("u:{RICH}"));
        for kind in ["rich", "plain"] {
            let result = shell
                .exec(&format!(
                    "pdftk /{kind} fill_form /answers output /{kind}-filled"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert!(!result.used_typescript_bridge);
        }
        let rich = fields(&mut shell, "/rich-filled");
        let plain = fields(&mut shell, "/plain-filled");
        for result in [&rich, &plain] {
            assert_eq!(text(result[0].get("/V").unwrap()), format!("u:{value}"));
            assert!(result[0].get("/RV").is_none(), "{value}: {:?}", result[0]);
        }
        assert_eq!(rich[0].get("/Ff"), original[0].get("/Ff"));
        assert_eq!(rich[1], original[1]);
        let ap = appearance(&mut shell, "/rich-filled", &rich[0]);
        assert_eq!(ap, appearance(&mut shell, "/plain-filled", &plain[0]));
        assert!(ap.contains(&format!("({value}) Tj")), "{ap}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/rich", &Default::default())).unwrap(),
            input(true)
        );
    }
}

#[test]
fn duplicated_rich_fields_can_be_refilled_independently() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        &input(true),
        &Default::default(),
    ))
    .unwrap();
    let copied = shell.exec("pdftk /in cat 1 1 output /copied").unwrap();
    assert_eq!(copied.exit_code, 0, "{copied:?}");
    for (index, (name, value)) in [("value", "FIRST"), ("1.value", "SECOND"), ("value", "LAST")]
        .iter()
        .enumerate()
    {
        let answers = format!(
            "<xfdf><fields><field name=\"{name}\"><value>{value}</value></field></fields></xfdf>"
        );
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/answers",
            answers.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let source = if index == 0 {
            "/copied".to_owned()
        } else {
            format!("/filled{}", index - 1)
        };
        let result = shell
            .exec(&format!(
                "pdftk {source} fill_form /answers output /filled{index}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(!result.used_typescript_bridge);
        let actual = fields(&mut shell, &format!("/filled{index}"));
        for (i, field) in actual.iter().enumerate() {
            let changed = i == 0 || (i == 2 && index > 0);
            assert_eq!(field.get("/RV").is_none(), changed, "{field:?}");
            let expected = match i {
                0 if index == 2 => "LAST",
                0 => "FIRST",
                2 if index > 0 => "SECOND",
                _ => "OLD RICH VALUE",
            };
            assert_eq!(text(field.get("/V").unwrap()), format!("u:{expected}"));
        }
    }
}

#[test]
fn failed_rich_fill_preserves_input_and_destination_and_allows_retry() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let bytes = input(true);
    let answers = format!("%FDF-1.2\n<< /T (value) /V (NEW VALUE) /RV ({INCOMING}) >>");
    for (path, data) in [
        (b"/in".as_slice(), bytes.as_slice()),
        (b"/answers", answers.as_bytes()),
    ] {
        run_fuse_future(write_fuse_file(&fs.fuse(), path, data, &Default::default())).unwrap();
    }
    for limits in [
        ShellLimits {
            max_input_bytes: 1,
            ..Default::default()
        },
        ShellLimits {
            max_memory_bytes: 1024,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 1,
            ..Default::default()
        },
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let before = fs.export_entries().unwrap();
        shell.set_limits(limits);
        let result = shell.exec("pdftk /in fill_form /answers output /out");
        assert!(
            !matches!(result, Ok(ref result) if result.exit_code == 0),
            "{result:?}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
            b"KEEP"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
            bytes
        );
        assert_eq!(fs.export_entries().unwrap(), before);
        shell.set_limits(Default::default());
        let retried = shell
            .exec("pdftk /in fill_form /answers output /out")
            .unwrap();
        assert_eq!(retried.exit_code, 0, "{retried:?}");
        assert_eq!(
            fields(&mut shell, "/out")[0].get("/RV").map(text),
            Some(format!("u:{INCOMING}"))
        );
    }
}
