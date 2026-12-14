use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn serialize(objects: Vec<String>) -> Vec<u8> {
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

fn fixture(label: &str, mode: &str) -> Vec<u8> {
    let fixture = json::parse(
        include_bytes!("../../../tests/fixtures/media/tagged-duplicates.json"),
        Default::default(),
    )
    .unwrap();
    let mut bodies: Vec<String> = array(&fixture)
        .iter()
        .map(|value| {
            let Value::String(text) = value else {
                panic!("body")
            };
            String::from_utf16(text).unwrap()
        })
        .collect();
    bodies[7] = bodies[7].replacen(
        "/Type",
        "/RoleMap << /Custom /P >> /ClassMap << /red << /O /Layout /Color [1 0 0] >> >> /Type",
        1,
    );
    bodies[0] = bodies[0].replacen("/Type", "/Lang (en) /Type", 1);
    bodies[8] = bodies[8]
        .replace("/S /Document", &format!("/S /{label}"))
        .replace("/K [10 0 R 11 0 R 12 0 R]", "/K [16 0 R]");
    for body in &mut bodies[9..12] {
        *body = body.replace("/P 9 0 R", "/P 16 0 R");
    }
    bodies[11] = bodies[11].replace("/Pg 3 0 R", "");
    bodies.push(
        "<< /Type /StructElem /S /Sect /P 9 0 R /Pg 3 0 R /K [10 0 R 11 0 R 12 0 R] >>".to_owned(),
    );
    bodies[9] = bodies[9].replace("/S /P", "/S /Custom /C /red");
    bodies[0] = bodies[0].replace(
        "/Marked true",
        &format!("/Marked true /UserProperties {}", label == "B"),
    );
    match mode {
        "orphan" => bodies[0] = bodies[0].replace("/StructTreeRoot 8 0 R", ""),
        "duplicate-key" => bodies[13] = bodies[13].replace("/Nums [", "/Nums [0 [10 0 R] "),
        "ids" => bodies[7] = bodies[7].replacen("/Type", "/IDTree << >> /Type", 1),
        "conflict" => bodies[7] = bodies[7].replace("/Custom /P", "/Custom /Span"),
        "broken" => {
            bodies[7] = bodies[7].replace("/ParentTree 13 0 R", "/ParentTree << /Nums [0 []] >>")
        }
        "cycle" => bodies[8] = bodies[8].replace("/K [16 0 R]", "/K [9 0 R]"),
        _ => (),
    }
    serialize(bodies)
}

#[test]
fn pdftk_assemblies_preserve_tagged_content_and_annotation_ownership() {
    let input = fixture("A", "valid");
    for (selection, indices) in [
        ("cat", vec![0, 1]),
        ("cat 1-2", vec![0, 1]),
        ("cat 2 1", vec![1, 0]),
        ("cat 2 1 1", vec![1, 0, 0]),
        ("cat 2", vec![1]),
        ("cat 1", vec![0]),
        ("shuffle A1-2 B1-2", vec![0, 0, 1, 1]),
    ] {
        let (mut shell, fs) = shell(&input);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/other.pdf",
            &fixture("B", "valid"),
            &Default::default(),
        ))
        .unwrap();
        let operands = if selection == "cat" {
            "in.pdf"
        } else {
            "A=in.pdf B=other.pdf"
        };
        let result = shell
            .exec(&format!("pdftk {operands} {selection} output out.pdf"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{selection}"
        );
        assert!(!result.used_typescript_bridge);
        let report = report(&mut shell, "out.pdf");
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
        assert_eq!(
            catalog.get("/MarkInfo").unwrap().get("/UserProperties"),
            Some(&Value::Bool(selection.starts_with("shuffle")))
        );
        let root_ref = catalog.get("/StructTreeRoot").unwrap();
        let root = resolve(objects, root_ref);
        assert_eq!(
            root.get("/RoleMap").unwrap().get("/Custom"),
            Some(&Value::String("/P".encode_utf16().collect()))
        );
        assert!(root.get("/ClassMap").unwrap().get("/red").is_some());
        let mut parents = Vec::new();
        fn number_tree<'a>(
            objects: &'a Value,
            node: &'a Value,
            pairs: &mut Vec<(&'a Value, &'a Value)>,
        ) {
            let tree = resolve(objects, node);
            if let Some(nums) = tree.get("/Nums") {
                for pair in array(nums).as_chunks::<2>().0 {
                    assert!(!pairs.iter().any(|(key, _)| key == &&pair[0]));
                    pairs.push((&pair[0], &pair[1]));
                }
            }
            for kid in tree.get("/Kids").map(array).unwrap_or_default() {
                number_tree(objects, kid, pairs);
            }
        }
        number_tree(objects, root.get("/ParentTree").unwrap(), &mut parents);
        fn walk<'a>(
            objects: &'a Value,
            node: &'a Value,
            parent: &'a Value,
            seen: &mut Vec<&'a Value>,
        ) {
            let value = resolve(objects, node);
            if let Value::Array(kids) = value {
                for kid in kids {
                    walk(objects, kid, parent, seen);
                }
            } else if value.get("/S").is_some() {
                assert_eq!(value.get("/P"), Some(parent));
                assert!(!seen.contains(&node));
                seen.push(node);
                walk(objects, value.get("/K").unwrap(), node, seen);
            }
        }
        let mut seen = Vec::new();
        walk(objects, root.get("/K").unwrap(), root_ref, &mut seen);
        let pages = array(report.get("pages").unwrap());
        assert_eq!(pages.len(), indices.len());
        let mut keys = Vec::new();
        for (index, page_info) in pages.iter().enumerate() {
            let page_ref = page_info.get("object").unwrap();
            let page = resolve(objects, page_ref);
            let key = page.get("/StructParents").unwrap();
            assert!(!keys.contains(&key));
            keys.push(key);
            let content = parents.iter().find(|(k, _)| *k == key).unwrap().1;
            let element_ref = &array(resolve(objects, content))[0];
            assert!(seen.contains(&element_ref));
            let element = resolve(objects, element_ref);
            let section = resolve(objects, element.get("/P").unwrap());
            assert_eq!(
                section.get("/S"),
                Some(&Value::String("/Sect".encode_utf16().collect()))
            );
            let ancestor = resolve(objects, section.get("/P").unwrap());
            assert!(ancestor.get("/Lang").is_some());
            let source = if selection.starts_with("shuffle") && index % 2 == 1 {
                "/B"
            } else {
                "/A"
            };
            assert_eq!(
                ancestor.get("/S"),
                Some(&Value::String(source.encode_utf16().collect()))
            );
            assert_eq!(element.get("/Pg"), Some(page_ref));
            let kid = resolve(objects, element.get("/K").unwrap());
            if kid.get("/MCID").is_some() {
                assert_eq!(kid.get("/Pg"), Some(page_ref));
            }
            for annotation_ref in page
                .get("/Annots")
                .map(|node| array(resolve(objects, node)))
                .unwrap_or_default()
            {
                let annotation = resolve(objects, annotation_ref);
                let key = annotation.get("/StructParent").unwrap();
                assert!(!keys.contains(&key));
                keys.push(key);
                let element_ref = parents.iter().find(|(k, _)| *k == key).unwrap().1;
                assert!(seen.contains(&element_ref));
                let element = resolve(objects, element_ref);
                let section = resolve(objects, element.get("/P").unwrap());
                assert_eq!(section.get("/Pg"), Some(page_ref));
                let objr = resolve(objects, element.get("/K").unwrap());
                assert_eq!(objr.get("/Pg"), Some(page_ref));
                assert_eq!(objr.get("/Obj"), Some(annotation_ref));
                assert_eq!(annotation.get("/P"), Some(page_ref));
            }
            let Value::String(stream_ref) = page.get("/Contents").unwrap() else {
                panic!("stream reference")
            };
            let stream_id = String::from_utf16(stream_ref)
                .unwrap()
                .split_whitespace()
                .next()
                .unwrap()
                .to_owned();
            let stream = shell
                .exec(&format!(
                    "qpdf out.pdf --show-object={stream_id} --filtered-stream-data"
                ))
                .unwrap();
            assert_eq!(stream.exit_code, 0);
            assert!(stream.stdout.contains(if indices[index] == 0 {
                "1 0 0 rg 10 10 30 30 re f"
            } else {
                "0 0 1 rg 30 30 30 30 re f"
            }));
        }
    }
}

#[test]
fn unsupported_pdftk_structure_preserves_existing_files() {
    for mode in [
        "ids",
        "conflict",
        "broken",
        "cycle",
        "orphan",
        "duplicate-key",
    ] {
        let first = fixture("A", "valid");
        let second = fixture("B", mode);
        let (mut shell, fs) = shell(&first);
        for (path, bytes) in [
            (b"/other.pdf".as_slice(), second.as_slice()),
            (b"/out.pdf", b"KEEP"),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        for output in ["out.pdf", "-"] {
            let result = shell
                .exec(&format!(
                    "pdftk A=in.pdf B=other.pdf shuffle A1-2 B1-2 output {output}"
                ))
                .unwrap();
            assert_ne!(result.exit_code, 0, "{mode}");
            assert!(
                result
                    .stderr
                    .contains("Cannot preserve PDFtk tagged structure"),
                "{mode}: {}",
                result.stderr
            );
            assert!(result.stdout.is_empty());
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                first
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/other.pdf",
                    &Default::default()
                ))
                .unwrap(),
                second
            );
        }
    }
}

#[test]
fn pdftk_structure_limits_and_cancellation_preserve_destination() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let input = fixture("A", "valid");
    let (_, fs) = shell(&input);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out.pdf",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    let args = ["in.pdf", "cat", "2", "1", "1", "output", "out.pdf"].map(str::to_owned);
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
            "pdftk",
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"KEEP"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
    }
}
