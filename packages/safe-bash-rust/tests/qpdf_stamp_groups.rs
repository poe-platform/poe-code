use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn document(group: Option<bool>, stamp: bool, underlay: bool) -> Vec<u8> {
    let paint = if stamp {
        "/GS gs 1 0 0 rg 20 20 160 160 re f 0 0 1 rg 60 60 80 80 re f"
    } else if underlay {
        "/QStp1 Do 0 1 0 rg 0 0 20 200 re f"
    } else {
        "/QStp1 Do 0 1 0 rg 0 0 200 200 re f"
    };
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources 10 0 R >>".into(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R {} >>",
            if group.is_some() { "/Group 6 0 R" } else { "" }),
        format!("<< /Length {} >>\nstream\n{paint}\nendstream", paint.len()),
        "<< /ca 0.5 /BM /Multiply >>".into(),
        "<< /S /Transparency /CS 8 0 R /I 7 0 R /K 9 0 R >>".into(),
        group.unwrap_or(false).to_string(),
        "/DeviceRGB".into(),
        "false".into(),
        "<< /ExtGState << /GS 5 0 R >> /ColorSpace << /BlendRGB 8 0 R >> /XObject << /QStp1 11 0 R >> >>".into(),
        "<< /Type /XObject /Subtype /Form /BBox [0 0 200 200] /Resources << >> /Length 0 >>\nstream\n\nendstream".into(),
    ];
    let mut pdf = "%PDF-1.4\n".to_string();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 12\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size 12 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

fn resolve<'a>(objects: &'a Value, value: &'a Value) -> &'a Value {
    if let Value::String(text) = value
        && let Some(object) = objects.get(&format!("obj:{}", String::from_utf16_lossy(text)))
    {
        return object
            .get("value")
            .or_else(|| object.get("stream").and_then(|s| s.get("dict")))
            .unwrap();
    }
    value
}

#[test]
fn qpdf_preserves_stamp_groups_and_their_indirect_resources() {
    for (isolated, target_group) in [
        (Some(true), None),
        (Some(false), None),
        (None, None),
        (Some(true), Some(true)),
    ] {
        for layer in ["overlay", "underlay"] {
            let fs = Arc::new(MemoryVfs::new());
            for (path, bytes) in [
                (
                    b"/input.pdf".as_slice(),
                    document(target_group, false, layer == "underlay"),
                ),
                (b"/stamp.pdf".as_slice(), document(isolated, true, false)),
            ] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    &bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = shell
                .exec(&format!("qpdf input.pdf --{layer} stamp.pdf -- result.pdf"))
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            for file in ["result.pdf", "rewritten.pdf"] {
                if file == "rewritten.pdf" {
                    let result = shell
                        .exec("qpdf result.pdf --object-streams=generate rewritten.pdf")
                        .unwrap();
                    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
                }
                for command in [
                    format!("pdftoppm -r 72 -png -singlefile {file} rendered"),
                    "convert rendered.png rendered.ppm".into(),
                ] {
                    let result = shell.exec(&command).unwrap();
                    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
                }
                let ppm = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/rendered.ppm",
                    &Default::default(),
                ))
                .unwrap();
                let pixels = ppm.strip_prefix(b"P6\n200 200\n255\n").unwrap();
                // Native qpdf and independent Poppler/PDFium renders agree on
                // these interior colors, within one byte of blend rounding.
                let (red, center) = if layer == "underlay" {
                    ([255_u8, 128, 128], [128_u8, 64, 127])
                } else if isolated == Some(true) {
                    ([128, 128, 0], [64, 64, 63])
                } else {
                    ([0, 128, 0], [0, 64, 0])
                };
                for (x, y, expected) in [(40, 100, red), (100, 100, center), (10, 100, [0, 255, 0])]
                {
                    let actual = &pixels[(y * 200 + x) * 3..][..3];
                    assert!(
                        actual.iter().zip(expected).all(|(a, b)| a.abs_diff(b) <= 1),
                        "{layer} {isolated:?} {file} ({x}, {y}): {actual:?} != {expected:?}"
                    );
                }
                let report = shell
                    .exec(&format!(
                        "qpdf {file} --json --json-key=pages --json-key=qpdf"
                    ))
                    .unwrap();
                assert_eq!((report.exit_code, report.stderr.as_str()), (0, ""));
                let report = json::parse(report.stdout.as_bytes(), Default::default()).unwrap();
                let Value::Array(qpdf) = report.get("qpdf").unwrap() else {
                    panic!("qpdf")
                };
                let objects = &qpdf[1];
                let Value::Array(pages) = report.get("pages").unwrap() else {
                    panic!("pages")
                };
                let page = resolve(objects, pages[0].get("object").unwrap());
                assert_eq!(page.get("/Group").is_some(), target_group.is_some());
                let resources = resolve(objects, page.get("/Resources").unwrap());
                let Value::Object(forms) = resolve(objects, resources.get("/XObject").unwrap())
                else {
                    panic!("forms")
                };
                let target = forms
                    .iter()
                    .find(|(key, _)| String::from_utf16_lossy(key) == "/QTgt")
                    .map(|(_, v)| resolve(objects, v))
                    .unwrap();
                assert_eq!(target.get("/Group").is_some(), target_group.is_some());
                if target_group.is_some() {
                    let group = resolve(objects, target.get("/Group").unwrap());
                    assert_eq!(
                        resolve(objects, group.get("/I").unwrap()),
                        &Value::Bool(true)
                    );
                }
                let target_resources = resolve(objects, target.get("/Resources").unwrap());
                let original_forms = resolve(objects, target_resources.get("/XObject").unwrap());
                assert!(
                    original_forms.get("/QStp1").is_some(),
                    "original resources remain inside the target Form"
                );
                if isolated.is_none() {
                    assert!(
                        forms
                            .iter()
                            .all(|(_, v)| resolve(objects, v).get("/Group").is_none())
                    );
                    continue;
                }
                assert_eq!(
                    forms.len(),
                    2,
                    "retain the destination XObject on a name collision"
                );
                let form = forms
                    .iter()
                    .filter(|(key, _)| String::from_utf16_lossy(key) != "/QTgt")
                    .map(|(_, v)| resolve(objects, v))
                    .find(|v| v.get("/Group").is_some())
                    .expect("stamp transparency group must be retained on a Form XObject");
                assert_eq!(
                    form.get("/BBox"),
                    Some(&json::parse(b"[0,0,200,200]", Default::default()).unwrap())
                );
                let group = resolve(objects, form.get("/Group").unwrap());
                assert_eq!(
                    resolve(objects, group.get("/I").unwrap()),
                    &Value::Bool(isolated.unwrap())
                );
                assert_eq!(
                    resolve(objects, group.get("/K").unwrap()),
                    &Value::Bool(false)
                );
                assert_eq!(
                    resolve(objects, group.get("/CS").unwrap()),
                    &Value::String("/DeviceRGB".encode_utf16().collect())
                );
                let resources = resolve(objects, form.get("/Resources").unwrap());
                let spaces = resolve(objects, resources.get("/ColorSpace").unwrap());
                assert_eq!(
                    resolve(objects, spaces.get("/BlendRGB").unwrap()),
                    resolve(objects, group.get("/CS").unwrap())
                );
                let state = resolve(objects, resources.get("/ExtGState").unwrap());
                let state = resolve(objects, state.get("/GS").unwrap());
                assert_eq!(state.get("/ca"), Some(&Value::Number(0.5)));
                assert_eq!(
                    state.get("/BM"),
                    Some(&Value::String("/Multiply".encode_utf16().collect()))
                );
            }
        }
    }
}

#[test]
fn grouped_stamps_obey_budgets_and_leave_failed_outputs_untouched() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let fs = MemoryVfs::new();
    let input = document(None, false, false);
    let stamp = document(Some(true), true, false);
    for (path, bytes) in [
        (b"/input.pdf".as_slice(), input.as_slice()),
        (b"/stamp.pdf", stamp.as_slice()),
        (b"/result.pdf", b"existing"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let args = ["/input.pdf", "--overlay", "/stamp.pdf", "--", "/result.pdf"].map(str::to_owned);
    for (memory, output, cancelled) in [
        (64 * 1024, 16 * 1024 * 1024, false),
        (16 * 1024 * 1024, 1024, false),
        (16 * 1024 * 1024, 16 * 1024 * 1024, true),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: memory,
                max_output_bytes: output,
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = try_run_archive_command(
            "qpdf",
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_ne!(
            result.exit_code, 0,
            "memory {memory}, output {output}, cancelled {cancelled}"
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/result.pdf",
                &Default::default()
            ))
            .unwrap(),
            b"existing"
        );
    }
    let budget = ExecutionBudget::new(ShellLimits::default(), None);
    let held = budget.alloc_guard.scope();
    let reserved = budget.limits.max_memory_bytes - 1024;
    held.reserve(reserved).unwrap();
    let result = try_run_archive_command(
        "qpdf",
        &args,
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &budget,
    )
    .unwrap();
    assert_ne!(result.exit_code, 0);
    assert_eq!(budget.alloc_guard.current_bytes(), reserved);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/result.pdf",
            &Default::default()
        ))
        .unwrap(),
        b"existing"
    );
    drop(held);
    // Repeated successes release reservations, and neither input is edited.
    for _ in 0..2 {
        let result = try_run_archive_command(
            "qpdf",
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            &Default::default()
        ))
        .unwrap(),
        input
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/stamp.pdf",
            &Default::default()
        ))
        .unwrap(),
        stamp
    );
}
