use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, ShellLimits};
use std::collections::BTreeMap;

const INPUT: &[u8] = include_bytes!("fixtures/qpdf-form-relationships.pdf");

fn run(
    fs: &MemoryVfs,
    options: &str,
    budget: &ExecutionBudget,
) -> safe_bash_rust::shell::builtins::BuiltinOutcome {
    try_run_archive_command(
        "qpdf",
        &options
            .split_whitespace()
            .map(String::from)
            .collect::<Vec<_>>(),
        "",
        "/",
        &BTreeMap::new(),
        &fs.fuse(),
        budget,
    )
    .unwrap()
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
    if matches!(value, Value::String(_)) {
        objects
            .get(&format!("obj:{}", text(value)))
            .unwrap()
            .get("value")
            .unwrap()
    } else {
        value
    }
}

fn assert_form(fs: &MemoryVfs, pages: &[&str], order: &[&str]) {
    let budget = ExecutionBudget::default();
    let result = run(fs, "out.pdf --check", &budget);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let result = run(
        fs,
        "out.pdf --json --json-key=pages --json-key=qpdf",
        &budget,
    );
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
    let objects = &array(report.get("qpdf").unwrap())[1];
    let trailer = objects.get("trailer").unwrap().get("value").unwrap();
    let catalog = resolve(objects, trailer.get("/Root").unwrap());
    let form = resolve(objects, catalog.get("/AcroForm").unwrap());
    let fields = array(resolve(objects, form.get("/Fields").unwrap()));
    assert_eq!(fields.len(), pages.len());
    assert_eq!(text(form.get("/DA").unwrap()), "u:/Helv 12 Tf 0 g");
    let resources = resolve(objects, form.get("/DR").unwrap());
    let fonts = resolve(objects, resources.get("/Font").unwrap());
    assert_eq!(
        text(
            resolve(objects, fonts.get("/Helv").unwrap())
                .get("/BaseFont")
                .unwrap()
        ),
        "/Helvetica"
    );
    let output_pages = array(report.get("pages").unwrap());
    assert_eq!(output_pages.len(), pages.len());
    let mut active = BTreeMap::new();
    for (page, expected) in output_pages.iter().zip(pages) {
        let page_ref = page.get("object").unwrap();
        let page = resolve(objects, page_ref);
        let annots = array(resolve(objects, page.get("/Annots").unwrap()));
        let widget_ref = annots
            .iter()
            .find(|annot| {
                resolve(objects, annot).get("/Subtype").map(text).as_deref() == Some("/Widget")
            })
            .unwrap();
        assert!(fields.contains(widget_ref));
        let widget = resolve(objects, widget_ref);
        assert_eq!(widget.get("/P"), Some(page_ref));
        assert_eq!(text(widget.get("/T").unwrap()), format!("u:{expected}"));
        let (name, value) = if expected.starts_with("calcA") {
            ("calcA", "1")
        } else {
            ("calcB", "2")
        };
        assert_eq!(text(widget.get("/V").unwrap()), format!("u:{value}"));
        assert_eq!(text(widget.get("/DV").unwrap()), "u:0");
        let actions = resolve(objects, widget.get("/AA").unwrap());
        let calculation = resolve(objects, actions.get("/C").unwrap());
        assert_eq!(text(calculation.get("/S").unwrap()), "/JavaScript");
        assert_eq!(
            text(calculation.get("/JS").unwrap()),
            format!("u:event.value = {value};")
        );
        let appearance = resolve(objects, widget.get("/AP").unwrap());
        let appearance = text(appearance.get("/N").unwrap());
        let number = appearance.split_whitespace().next().unwrap();
        let painted = run(
            fs,
            &format!("out.pdf --show-object={number} --filtered-stream-data"),
            &budget,
        );
        assert_eq!(painted.exit_code, 0, "{}", painted.stderr);
        assert_eq!(
            painted.stdout,
            format!("q 0 g BT /Helv 12 Tf 4 9 Td ({name} = {value}) Tj ET Q")
        );
        active.insert(text(widget_ref), *expected);
    }
    let co = form
        .get("/CO")
        .expect("retained fields lost their calculation order");
    let actual: Vec<_> = array(resolve(objects, co))
        .iter()
        .map(|reference| {
            assert!(
                fields.contains(reference),
                "calculation reference is not an active field"
            );
            *active
                .get(&text(reference))
                .expect("calculation reference has no retained widget")
        })
        .collect();
    assert_eq!(actual, order);
}

#[test]
fn calculation_order_survives_selection_and_rewrite() {
    // Original /CO is calcB then calcA, independent of page order. The full-page
    // cases match native qpdf; partial/duplicate controls require active targets.
    for (options, pages, order) in [
        ("", vec!["calcA", "calcB"], vec!["calcB", "calcA"]),
        (
            "--pages . 1-2 --",
            vec!["calcA", "calcB"],
            vec!["calcB", "calcA"],
        ),
        (
            "--pages . 2,1 --",
            vec!["calcB", "calcA"],
            vec!["calcB", "calcA"],
        ),
        ("--pages . 1 --", vec!["calcA"], vec!["calcA"]),
        ("--pages . 2 --", vec!["calcB"], vec!["calcB"]),
        (
            "--pages . 1,1,2 --",
            vec!["calcA", "calcA+1", "calcB"],
            vec!["calcB", "calcA"],
        ),
        (
            "--pages . 1 . 2 --",
            vec!["calcA", "calcB"],
            vec!["calcB", "calcA"],
        ),
        (
            "--collate --pages . 1-2 . 1-2 --",
            vec!["calcA", "calcA+1", "calcB", "calcB+1"],
            vec!["calcB", "calcA"],
        ),
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            INPUT,
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::default();
        let result = run(&fs, &format!("in.pdf {options} out.pdf"), &budget);
        assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
        assert!(result.stderr.is_empty(), "{options}: {}", result.stderr);
        assert_form(&fs, &pages, &order);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            INPUT
        );
    }
}

#[test]
fn calculation_order_selection_failures_are_atomic() {
    for (range, memory, output, cancelled) in [
        ("1-3", 8 * 1024 * 1024, 1024 * 1024, false),
        ("2,1", 1024, 1024 * 1024, false),
        ("2,1", 8 * 1024 * 1024, 100, false),
        ("2,1", 8 * 1024 * 1024, 1024 * 1024, true),
    ] {
        let fs = MemoryVfs::new();
        for (path, bytes) in [(b"/in.pdf".as_slice(), INPUT), (b"/out.pdf", b"KEEP")] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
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
        let result = run(
            &fs,
            &format!("in.pdf --pages . {range} -- out.pdf"),
            &budget,
        );
        assert_ne!(result.exit_code, 0, "{range}/{memory}/{output}/{cancelled}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            INPUT
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}

#[test]
fn indirect_calculation_order_keeps_active_parent_fields_only() {
    use std::fmt::Write;
    // The shared root reaches both siblings even when only one widget is active.
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [9 0 R] /CO 10 0 R >> >>",
        "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Annots [7 0 R] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Annots [8 0 R] >>",
        "<< /T (A) /FT /Tx /Parent 9 0 R /Kids [7 0 R] /AA << /C << /S /JavaScript /JS (event.value = 1;) >> >> >>",
        "<< /T (B) /FT /Tx /Parent 9 0 R /Kids [8 0 R] /AA << /C << /S /JavaScript /JS (event.value = 2;) >> >> >>",
        "<< /Type /Annot /Subtype /Widget /Parent 5 0 R /P 3 0 R /Rect [0 0 10 10] >>",
        "<< /Type /Annot /Subtype /Widget /Parent 6 0 R /P 4 0 R /Rect [0 0 10 10] >>",
        "<< /T (group) /Kids [5 0 R 6 0 R] >>",
        "[6 0 R 5 0 R]",
    ];
    let mut input = "%PDF-1.7\n".to_owned();
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(input.len());
        writeln!(input, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = input.len();
    writeln!(input, "xref\n0 11\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(input, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        input,
        "trailer << /Size 11 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    for (selection, expected) in [
        ("2,1", vec!["B", "A"]),
        ("1", vec!["A"]),
        ("2", vec!["B"]),
        ("1,1", vec!["A"]),
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::default();
        let result = run(
            &fs,
            &format!("in.pdf --pages . {selection} -- out.pdf"),
            &budget,
        );
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let result = run(
            &fs,
            "out.pdf --json --json-key=pages --json-key=qpdf",
            &budget,
        );
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
        let objects = &array(report.get("qpdf").unwrap())[1];
        let catalog = resolve(
            objects,
            objects
                .get("trailer")
                .unwrap()
                .get("value")
                .unwrap()
                .get("/Root")
                .unwrap(),
        );
        let form = resolve(objects, catalog.get("/AcroForm").unwrap());
        let co = array(resolve(objects, form.get("/CO").unwrap()));
        let parents: Vec<_> = array(report.get("pages").unwrap())
            .iter()
            .map(|page| {
                let page = resolve(objects, page.get("object").unwrap());
                let widget = &array(resolve(objects, page.get("/Annots").unwrap()))[0];
                resolve(objects, widget).get("/Parent").unwrap()
            })
            .collect();
        let actual: Vec<_> = co
            .iter()
            .map(|field| {
                assert!(
                    parents.contains(&field),
                    "calculation target has no active widget"
                );
                text(resolve(objects, field).get("/T").unwrap())
            })
            .collect();
        assert_eq!(
            actual,
            expected
                .iter()
                .map(|name| format!("u:{name}"))
                .collect::<Vec<_>>()
        );
    }
}
