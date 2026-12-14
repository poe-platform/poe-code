use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, ShellLimits};
use std::collections::BTreeMap;
use std::fmt::Write;

fn pdf(depth: usize, cyclic: bool) -> Vec<u8> {
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /XObject << /X 5 0 R /Alias 5 0 R >> >> /Contents 4 0 R >>".to_owned(),
        "<< /Length 6 >>\nstream\n/X Do\n\nendstream".to_owned(),
    ];
    for index in 0..depth {
        let content = if index + 1 == depth {
            "0 1 0 rg 20 20 60 60 re f\n"
        } else {
            "/X Do\n"
        };
        let resources = if index + 1 < depth {
            format!(
                "/Resources << /XObject << /X {} 0 R /Alias {} 0 R >> >>",
                index + 6,
                index + 6
            )
        } else if cyclic {
            // A retained cycle, deliberately not executed by the painting stream.
            "/Resources << /XObject << /Back 5 0 R >> >>".into()
        } else {
            String::new()
        };
        objects.push(format!(
            "<< /Type /XObject /Subtype /Form /BBox [0 0 100 100] {resources} /Length {} >>\nstream\n{content}\nendstream",
            content.len()
        ));
    }
    let mut pdf = "%PDF-1.4\n".to_owned();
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
    writeln!(
        pdf,
        "trailer << /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF",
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

fn assert_graph(fs: &MemoryVfs, depth: usize, pages: usize, cyclic: bool) {
    let budget = ExecutionBudget::default();
    let check = run(fs, "qpdf out.pdf --check", &budget);
    assert_eq!(check.exit_code, 0, "{}", check.stderr);
    let report = run(
        fs,
        "qpdf out.pdf --json --json-key=pages --json-key=qpdf",
        &budget,
    );
    assert_eq!(report.exit_code, 0, "{}", report.stderr);
    let report = json::parse(report.stdout.as_bytes(), Default::default()).unwrap();
    let objects = &array(report.get("qpdf").unwrap())[1];
    let pages = {
        let actual = array(report.get("pages").unwrap());
        assert_eq!(actual.len(), pages);
        actual
    };
    let mut first = None;
    for page in pages {
        let object = objects
            .get(&format!("obj:{}", text(page.get("object").unwrap())))
            .unwrap();
        let mut resources = object.get("value").unwrap().get("/Resources").unwrap();
        for level in 0..depth {
            let xobjects = resources.get("/XObject").unwrap();
            let reference = xobjects.get("/X").unwrap();
            assert_eq!(xobjects.get("/Alias"), Some(reference));
            if level == 0 {
                if let Some(first) = &first {
                    assert_eq!(reference, first);
                } else {
                    first = Some(reference.clone());
                }
            }
            let form = objects
                .get(&format!("obj:{}", text(reference)))
                .unwrap()
                .get("stream")
                .unwrap()
                .get("dict")
                .unwrap();
            assert_eq!(text(form.get("/Subtype").unwrap()), "/Form");
            if level + 1 == depth {
                let id = text(reference)
                    .split_whitespace()
                    .next()
                    .unwrap()
                    .to_owned();
                let paint = run(
                    fs,
                    &format!("qpdf out.pdf --show-object={id} --filtered-stream-data"),
                    &budget,
                );
                assert_eq!(paint.exit_code, 0, "{}", paint.stderr);
                assert_eq!(paint.stdout, "0 1 0 rg 20 20 60 60 re f\n");
            }
            resources = form.get("/Resources").unwrap_or(&Value::Null);
        }
        if cyclic {
            assert_eq!(
                resources.get("/XObject").unwrap().get("/Back"),
                first.as_ref()
            );
        } else {
            assert_eq!(resources, &Value::Null);
        }
    }
}

#[test]
fn nested_forms_survive_selection_duplication_and_rewrite() {
    for depth in [31, 32, 40, 512] {
        for (command, pages) in [
            ("qpdf in.pdf --pages . 1 -- out.pdf", 1),
            ("qpdf in.pdf --pages . 1,1 -- out.pdf", 2),
            ("pdftk in.pdf cat output out.pdf", 1),
            ("qpdf in.pdf out.pdf", 1),
        ] {
            let input = pdf(depth, false);
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.pdf",
                &input,
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::default();
            let result = run(&fs, command, &budget);
            assert_eq!(result.exit_code, 0, "{depth}/{command}: {}", result.stderr);
            assert!(result.stderr.is_empty());
            assert_graph(&fs, depth, pages, false);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
        }
    }
}

#[test]
fn shared_and_cyclic_forms_keep_their_identity() {
    for (command, pages) in [
        ("qpdf in.pdf --pages . 1,1 -- out.pdf", 2),
        ("pdftk in.pdf cat output out.pdf", 1),
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &pdf(40, true),
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::default();
        let result = run(&fs, command, &budget);
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert_graph(&fs, 40, pages, true);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}

#[test]
fn nested_copy_retires_budgets_and_preserves_files_on_failure() {
    let input = pdf(40, false);
    for command in [
        "qpdf in.pdf --pages . 1 -- out.pdf",
        "pdftk in.pdf cat output out.pdf",
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &input,
            &Default::default(),
        ))
        .unwrap();
        for (memory, output, cancelled, succeeds) in [
            (1024, 1024 * 1024, false, false),
            (64 * 1024, 1024 * 1024, false, false),
            (8 * 1024 * 1024, 100, false, false),
            (8 * 1024 * 1024, 1024 * 1024, true, false),
            (8 * 1024 * 1024, 1024 * 1024, false, true),
        ] {
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_memory_bytes: memory,
                    max_output_bytes: output,
                    ..Default::default()
                },
                None,
            );
            let held = budget.alloc_guard.scope();
            held.reserve(512).unwrap();
            if cancelled {
                budget.cancel_token.cancel();
            }
            for _ in 0..2 {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/out.pdf",
                    b"KEEP",
                    &Default::default(),
                ))
                .unwrap();
                let result = run(&fs, command, &budget);
                assert_eq!(
                    result.exit_code == 0,
                    succeeds,
                    "{command}/{memory}/{output}/{cancelled}: {}",
                    result.stderr
                );
                assert_eq!(budget.alloc_guard.current_bytes(), 512);
                let out =
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                        .unwrap();
                if succeeds {
                    assert_graph(&fs, 40, 1, false);
                } else {
                    assert_eq!(out, b"KEEP");
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                        .unwrap(),
                    input
                );
            }
            drop(held);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}
