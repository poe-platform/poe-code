use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{collections::BTreeSet, fmt::Write, sync::Arc};

fn tagged_pdf(two_pages: bool) -> Vec<u8> {
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 5 0 R /MarkInfo << /Marked true >> >>".to_owned(),
        if two_pages { "<< /Type /Pages /Count 2 /Kids [3 0 R 8 0 R] >>" } else { "<< /Type /Pages /Count 1 /Kids [3 0 R] >>" }.to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Annots [4 0 R] >>".to_owned(),
        "<< /Type /Annot /Subtype /Link /P 3 0 R /Rect [10 10 100 40] /Border [0 0 1] /StructParent 0 /A << /S /URI /URI (https://example.org/) >> >>".to_owned(),
        "<< /Type /StructTreeRoot /K [6 0 R] /ParentTree 7 0 R /ParentTreeNextKey 1 >>".to_owned(),
        "<< /Type /StructElem /S /Link /P 5 0 R /Pg 3 0 R /K << /Type /OBJR /Obj 4 0 R /Pg 3 0 R >> >>".to_owned(),
        "<< /Nums [0 6 0 R] >>".to_owned(),
    ];
    if two_pages {
        objects.push(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> >>".to_owned(),
        );
    }
    let mut pdf = "%PDF-1.7\n".to_owned();
    let mut offsets = Vec::new();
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
        "trailer << /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    )
    .unwrap();
    pdf.into_bytes()
}

fn shell(input: &[u8]) -> (Shell, Arc<MemoryVfs>) {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        input,
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

fn array(value: &Value) -> &[Value] {
    let Value::Array(items) = value else {
        panic!("expected array: {value:?}")
    };
    items
}

fn resolve<'a>(objects: &'a Value, value: &'a Value) -> &'a Value {
    if let Value::String(reference) = value {
        objects
            .get(&format!("obj:{}", String::from_utf16(reference).unwrap()))
            .unwrap()
            .get("value")
            .unwrap()
    } else {
        value
    }
}

fn report(shell: &mut Shell, file: &str) -> Value {
    let result = shell.exec(&format!("qpdf {file} --json")).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(!result.used_typescript_bridge);
    json::parse(result.stdout.as_bytes(), Default::default()).unwrap()
}

fn assert_identity(report: &Value, tagged_pages: &[usize], structure: bool) {
    let objects = &array(report.get("qpdf").unwrap())[1];
    let pages = array(report.get("pages").unwrap());
    let mut identities = BTreeSet::new();
    for &index in tagged_pages {
        let reference = pages[index].get("object").unwrap();
        let page = resolve(objects, reference);
        let annotations = array(resolve(objects, page.get("/Annots").unwrap()));
        assert_eq!(annotations.len(), 1);
        let Value::String(id) = &annotations[0] else {
            panic!("indirect annotation")
        };
        assert!(
            identities.insert(id.clone()),
            "duplicate pages must own independent annotations"
        );
        let annotation = resolve(objects, &annotations[0]);
        assert_eq!(annotation.get("/P"), Some(reference));
    }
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
    if !structure {
        // qpdf --split-pages starts a new catalog without document-level tags.
        assert!(catalog.get("/StructTreeRoot").is_none());
        return;
    }
    let tree = resolve(objects, catalog.get("/StructTreeRoot").unwrap());
    let element_ref = &array(tree.get("/K").unwrap())[0];
    let element = resolve(objects, element_ref);
    let objr = resolve(objects, element.get("/K").unwrap());
    let page_ref = pages[tagged_pages[0]].get("object").unwrap();
    assert_eq!(element.get("/Pg"), Some(page_ref));
    assert_eq!(objr.get("/Pg"), Some(page_ref));
    let page = resolve(objects, page_ref);
    let annotations = array(resolve(objects, page.get("/Annots").unwrap()));
    assert_eq!(
        objr.get("/Obj"),
        Some(&annotations[0]),
        "OBJR must point to the page's annotation, not a detached clone"
    );
    let parent_tree = resolve(objects, tree.get("/ParentTree").unwrap());
    assert_eq!(&array(parent_tree.get("/Nums").unwrap())[1], element_ref);
}

#[test]
fn selected_tagged_annotation_retains_catalog_identity() {
    let input = tagged_pdf(false);
    let (mut shell, fs) = shell(&input);
    let result = shell.exec("qpdf in.pdf --pages . 1 -- out.pdf").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(!result.used_typescript_bridge);
    assert_identity(&report(&mut shell, "out.pdf"), &[0], true);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
        input
    );
}

#[test]
fn reordered_and_duplicated_tagged_annotations_keep_first_catalog_target() {
    for (selection, tagged) in [
        ("--pages . 2,1 --", vec![1]),
        ("--pages . 2,1,1 --", vec![1, 2]),
        ("--pages . 1 . 1 --", vec![0, 1]),
        ("--collate --pages . 2,1 . 1,1 --", vec![1, 2, 3]),
        ("", vec![0]),
    ] {
        let (mut shell, _) = shell(&tagged_pdf(true));
        let result = shell
            .exec(&format!("qpdf in.pdf {selection} out.pdf"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{selection}"
        );
        assert!(!result.used_typescript_bridge);
        assert_identity(&report(&mut shell, "out.pdf"), &tagged, true);
    }
}

#[test]
fn split_tagged_annotations_keep_page_ownership() {
    for selection in ["", "--pages . 2,1,1 --"] {
        let (mut shell, _) = shell(&tagged_pdf(true));
        let result = shell
            .exec(&format!("qpdf in.pdf {selection} --split-pages part.pdf"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert!(!result.used_typescript_bridge);
        let files = if selection.is_empty() {
            vec!["part-1.pdf"]
        } else {
            vec!["part-2.pdf", "part-3.pdf"]
        };
        for file in files {
            assert_identity(&report(&mut shell, file), &[0], false);
        }
    }
}

#[test]
fn tagged_selection_limits_and_cancellation_preserve_output() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let input = tagged_pdf(true);
    let (_, fs) = shell(&input);
    for path in [b"/out.pdf".as_slice(), b"/out-1.pdf"] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
    }
    for split in [false, true] {
        let mut args = vec!["in.pdf", "--pages", ".", "2,1,1", "--"];
        if split {
            args.push("--split-pages");
        }
        args.push("out.pdf");
        let args = args.into_iter().map(str::to_owned).collect::<Vec<_>>();
        for (memory, output, cancelled) in [
            (1024, 1024 * 1024, false),
            (1024 * 1024, 100, false),
            (1024 * 1024, 1024 * 1024, true),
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
            assert_ne!(result.exit_code, 0, "{memory}/{output}/{cancelled}/{split}");
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            for path in [b"/out.pdf".as_slice(), b"/out-1.pdf"] {
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                    b"KEEP"
                );
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
        }
    }
}
