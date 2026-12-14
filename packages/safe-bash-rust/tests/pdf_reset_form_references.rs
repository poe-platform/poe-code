use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, ShellLimits};
use std::{collections::BTreeMap, fmt::Write};

fn fixture(indirect_action: bool, indirect_fields: bool, cross_page: bool) -> Vec<u8> {
    let targets = if cross_page {
        "[5 0 R 6 0 R]"
    } else {
        "[5 0 R]"
    };
    let fields = if indirect_fields { "10 0 R" } else { targets };
    let action = format!("<< /S /ResetForm /Fields {fields} /Flags 0 >>");
    let link_action = if indirect_action { "9 0 R" } else { &action };
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [5 0 R 6 0 R] >> >>".to_owned(),
        "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Annots [5 0 R 7 0 R] >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Annots [6 0 R 8 0 R] >>".to_owned(),
        "<< /Type /Annot /Subtype /Widget /FT /Tx /T (calcA) /V (first) /P 3 0 R /Rect [0 0 10 10] >>".to_owned(),
        "<< /Type /Annot /Subtype /Widget /FT /Tx /T (calcB) /V (other) /P 4 0 R /Rect [0 0 10 10] >>".to_owned(),
        format!("<< /Type /Annot /Subtype /Link /P 3 0 R /Rect [10 10 20 20] /A {link_action} /AA 11 0 R >>"),
        // qpdf reuses an already copied action across pages; PDFtk's positive
        // control selects only the local field in each independently copied page.
        format!("<< /Type /Annot /Subtype /Link /P 4 0 R /Rect [10 10 20 20] /A {} >>", if cross_page { "9 0 R" } else { "<< /S /ResetForm /Fields [6 0 R] /Flags 0 >>" }),
        action,
        targets.to_owned(),
        "<< /U 12 0 R >>".to_owned(),
        "<< /S /GoTo /D [3 0 R /Fit] /Next [9 0 R] >>".to_owned(),
    ];
    let mut pdf = "%PDF-1.7\n".to_owned();
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 {}\n0000000000 65535 f ", objects.len() + 1).unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer << /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    )
    .unwrap();
    pdf.into_bytes()
}

fn run(
    fs: &MemoryVfs,
    command: &str,
    budget: &ExecutionBudget,
) -> safe_bash_rust::shell::builtins::BuiltinOutcome {
    let mut words = command.split_whitespace();
    try_run_archive_command(
        words.next().unwrap(),
        &words.map(String::from).collect::<Vec<_>>(),
        "",
        "/",
        &BTreeMap::new(),
        &fs.fuse(),
        budget,
    )
    .unwrap()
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
    String::from_utf16(text).unwrap()
}

fn resolve<'a>(objects: &'a Value, value: &'a Value) -> &'a Value {
    if matches!(value, Value::String(_))
        && let Some(object) = objects.get(&format!("obj:{}", text(value)))
    {
        return object.get("value").unwrap();
    }
    value
}

#[test]
fn reset_form_references_follow_the_duplicated_field_only() {
    for indirect_action in [true, false] {
        for indirect_fields in [false, true] {
            for command in [
                "qpdf in.pdf --pages . 1,1,2 -- out.pdf",
                "pdftk in.pdf cat 1 1 2 output out.pdf",
            ] {
                let fs = MemoryVfs::new();
                let cross_page = command.starts_with("qpdf");
                let input = fixture(indirect_action, indirect_fields, cross_page);
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/in.pdf",
                    &input,
                    &Default::default(),
                ))
                .unwrap();
                let budget = ExecutionBudget::default();
                let result = run(&fs, command, &budget);
                assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
                let result = run(&fs, "qpdf out.pdf --check", &budget);
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                let result = run(&fs, "qpdf out.pdf --json", &budget);
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
                let objects = &array(report.get("qpdf").unwrap())[1];
                let pages = array(report.get("pages").unwrap());
                let annots: Vec<_> = pages
                    .iter()
                    .map(|page| {
                        array(resolve(
                            objects,
                            resolve(objects, page.get("object").unwrap())
                                .get("/Annots")
                                .unwrap(),
                        ))
                    })
                    .collect();
                assert_ne!(annots[0][0], annots[1][0]);
                for index in 0..3 {
                    let link = resolve(objects, &annots[index][1]);
                    let action = resolve(objects, link.get("/A").unwrap());
                    let expected = if cross_page {
                        vec![&annots[if index == 1 { 1 } else { 0 }][0], &annots[2][0]]
                    } else {
                        vec![&annots[index][0]]
                    };
                    let targets = array(resolve(objects, action.get("/Fields").unwrap()));
                    assert_eq!(
                        targets.iter().collect::<Vec<_>>(),
                        expected,
                        "{command}, indirect_action={indirect_action}, indirect_fields={indirect_fields}, page={index}"
                    );
                    assert_eq!(action.get("/Flags"), Some(&Value::Number(0.)));
                    if index < 2 {
                        let events = resolve(objects, link.get("/AA").unwrap());
                        let goto = resolve(objects, events.get("/U").unwrap());
                        if cross_page {
                            assert_eq!(
                                &array(goto.get("/D").unwrap())[0],
                                pages[0].get("object").unwrap()
                            );
                        }
                        let next = resolve(
                            objects,
                            &array(resolve(objects, goto.get("/Next").unwrap()))[0],
                        );
                        assert_eq!(
                            array(resolve(objects, next.get("/Fields").unwrap()))
                                .iter()
                                .collect::<Vec<_>>(),
                            expected
                        );
                    }
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                        .unwrap(),
                    input
                );
                assert_eq!(budget.alloc_guard.current_bytes(), 0);
            }
        }
    }
}

#[test]
fn reset_form_copy_failure_preserves_files_and_releases_memory() {
    for command in [
        "qpdf in.pdf --pages . 1,1,2 -- out.pdf",
        "pdftk in.pdf cat 1 1 2 output out.pdf",
    ] {
        for limits in [
            ShellLimits {
                max_memory_bytes: 1024,
                ..Default::default()
            },
            ShellLimits {
                max_output_bytes: 128,
                ..Default::default()
            },
        ] {
            let fs = MemoryVfs::new();
            let input = fixture(true, true, true);
            for (path, bytes) in [
                (b"/in.pdf".as_slice(), input.as_slice()),
                (b"/out.pdf", b"KEEP".as_slice()),
            ] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            let budget = ExecutionBudget::new(limits, None);
            let result = run(&fs, command, &budget);
            assert_ne!(result.exit_code, 0, "{command}");
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}
