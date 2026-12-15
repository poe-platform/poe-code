use super::{PageOutput, PageSource, Value, write_objects};
use crate::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::collections::{BTreeMap, BTreeSet};

fn fixture(untagged: bool, unsupported: bool) -> Vec<u8> {
    use mcp_protocol_rust::json;
    let json::Value::Array(items) = json::parse(
        include_bytes!("../../../../tests/fixtures/media/tagged-duplicates.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    let mut bodies: Vec<Vec<u8>> = items
        .iter()
        .map(|item| {
            let json::Value::String(text) = item else {
                panic!()
            };
            let mut body = String::from_utf16(text).unwrap();
            if untagged {
                for entry in [
                    "/StructTreeRoot 8 0 R",
                    "/StructParents 0",
                    "/StructParents 1",
                    "/StructParent 2",
                ] {
                    body = body.replace(entry, "");
                }
            }
            body.into_bytes()
        })
        .collect();
    if unsupported {
        bodies[7] =
            b"<< /Type /StructTreeRoot /IDTree << /Names [] >> /K [9 0 R] /ParentTree 13 0 R >>"
                .to_vec();
    }
    write_objects("1.7", &bodies, 65536).unwrap()
}
fn parents<'a>(
    source: &mut PageSource<'a>,
    node: &Value<'a>,
    result: &mut BTreeMap<usize, Value<'static>>,
) {
    let tree = source.objects.resolve(node).unwrap();
    if let Some(nums) = tree.get(b"Nums") {
        let Value::Array(nums) = source.objects.resolve(nums).unwrap() else {
            panic!()
        };
        for pair in nums.as_chunks::<2>().0 {
            assert!(
                result
                    .insert(
                        pair[0].number().unwrap() as usize,
                        pair[1].clone().into_owned()
                    )
                    .is_none()
            );
        }
    }
    if let Some(kids) = tree.get(b"Kids") {
        let Value::Array(kids) = source.objects.resolve(kids).unwrap() else {
            panic!()
        };
        for kid in kids {
            parents(source, &kid, result);
        }
    }
}
fn walk<'a>(
    source: &mut PageSource<'a>,
    node: &Value<'a>,
    parent: &Value<'_>,
    reached: &mut BTreeSet<(usize, usize)>,
) {
    let value = source.objects.resolve(node).unwrap();
    if let Value::Array(kids) = value {
        for kid in kids {
            walk(source, &kid, parent, reached);
        }
        return;
    }
    if let Some(pg) = value.get(b"Pg") {
        assert!(source.pages.contains(&pg.reference().unwrap()));
    }
    if value.get(b"S").is_none() {
        return;
    }
    assert_eq!(
        value.get(b"P").and_then(Value::reference),
        parent.reference()
    );
    assert!(reached.insert(node.reference().unwrap()));
    if let Some(kids) = value.get(b"K") {
        walk(source, kids, node, reached);
    }
}

#[test]
fn pdfunite_merges_tagged_occurrences() {
    for inputs in [vec![0], vec![0, 0], vec![0, 1], vec![0, 2], vec![2, 0]] {
        let data: Vec<_> = inputs
            .iter()
            .map(|kind| {
                if *kind == 1 {
                    include_bytes!("../../../../tests/fixtures/media/tagged-merge.pdf").to_vec()
                } else {
                    fixture(*kind == 2, false)
                }
            })
            .collect();
        let mut output = PageOutput::new(1024 * 1024);
        for input in &data {
            output
                .append(
                    &mut PageSource::open(input, "", false, None, &Default::default(), None).unwrap(),
                    None,
                )
                .unwrap();
        }
        let bytes = output.finish().unwrap();
        let mut source = PageSource::open(&bytes, "", false, None, &Default::default(), None).unwrap();
        let root_ref = source
            .catalog
            .get(b"StructTreeRoot")
            .expect("merged root")
            .clone();
        let root = source.objects.resolve(&root_ref).unwrap();
        let mut mappings = BTreeMap::new();
        parents(&mut source, root.get(b"ParentTree").unwrap(), &mut mappings);
        let mut reached = BTreeSet::new();
        walk(
            &mut source,
            root.get(b"K").unwrap(),
            &root_ref,
            &mut reached,
        );
        let mut keys = BTreeSet::new();
        for (index, reference) in source.pages.clone().iter().enumerate() {
            let page = source.objects.object(*reference).unwrap().0;
            let content = page.get(b"Contents").unwrap().reference().unwrap();
            let stream = source.objects.decoded_stream(content).unwrap();
            assert!(
                String::from_utf8_lossy(&stream).contains(if inputs[index / 2] == 1 {
                    if index % 2 == 0 { "FIRST" } else { "SECOND" }
                } else if index % 2 == 0 {
                    "1 0 0 rg"
                } else {
                    "0 0 1 rg"
                })
            );
            if inputs[index / 2] == 2 {
                assert!(page.get(b"StructParents").is_none());
                continue;
            }
            let key = page.get(b"StructParents").unwrap().number().unwrap() as usize;
            assert!(keys.insert(key));
            let Value::Array(parents) = source.objects.resolve(&mappings[&key]).unwrap() else {
                panic!()
            };
            assert!(reached.contains(&parents[0].reference().unwrap()));
            let parent = source.objects.resolve(&parents[0]).unwrap();
            assert_eq!(
                parent.get(b"Pg").and_then(Value::reference),
                Some(*reference)
            );
            if let Some(annots) = page.get(b"Annots") {
                let Value::Array(annots) = source.objects.resolve(annots).unwrap() else {
                    panic!()
                };
                for annot in annots {
                    let value = source.objects.resolve(&annot).unwrap();
                    let key = value.get(b"StructParent").unwrap().number().unwrap() as usize;
                    assert!(keys.insert(key));
                    assert!(reached.contains(&mappings[&key].reference().unwrap()));
                    let parent = source.objects.resolve(&mappings[&key]).unwrap();
                    let objr = source.objects.resolve(parent.get(b"K").unwrap()).unwrap();
                    assert_eq!(
                        objr.get(b"Obj").and_then(Value::reference),
                        annot.reference()
                    );
                    assert_eq!(objr.get(b"Pg").and_then(Value::reference), Some(*reference));
                    assert_eq!(value.get(b"P").and_then(Value::reference), Some(*reference));
                }
            }
        }
        assert_eq!(mappings.len(), keys.len());
    }
}

#[test]
fn pdfunite_rejects_unsupported_tags_before_publication() {
    let (mut shell, _) = crate::Shell::with_memory_fs();
    shell.exec("cd /").unwrap();
    let input = fixture(false, true);
    for (path, bytes) in [
        (b"/in.pdf".as_slice(), input.as_slice()),
        (b"/out.pdf", b"KEEP"),
    ] {
        run_fuse_future(write_fuse_file(
            shell.fs().as_ref(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let result = shell.exec("pdfunite in.pdf in.pdf out.pdf").unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(
        result
            .stderr
            .contains("Cannot merge PDF structure: unsupported StructTreeRoot /IDTree"),
        "{}",
        result.stderr
    );
    assert!(result.stdout.is_empty());
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            shell.fs().as_ref(),
            b"/out.pdf",
            &Default::default()
        ))
        .unwrap(),
        b"KEEP"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            shell.fs().as_ref(),
            b"/in.pdf",
            &Default::default()
        ))
        .unwrap(),
        input
    );
}

#[test]
fn pdfunite_tagged_budget_failures_preserve_files() {
    use crate::{ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command};
    let input = fixture(false, false);
    let (mut shell, _) = crate::Shell::with_memory_fs();
    shell.exec("cd /").unwrap();
    for (path, bytes) in [
        (b"/in.pdf".as_slice(), input.as_slice()),
        (b"/out.pdf", b"KEEP"),
    ] {
        run_fuse_future(write_fuse_file(
            shell.fs().as_ref(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    for (memory, output, tokens, cancel) in [
        (1024, 1_000_000, 1_000_000, false),
        (1_000_000, 128, 1_000_000, false),
        (1_000_000, 1_000_000, 100, false),
        (1_000_000, 1_000_000, 1_000_000, true),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: memory,
                max_output_bytes: output,
                max_pdf_parser_tokens: tokens,
                ..Default::default()
            },
            None,
        );
        if cancel {
            budget.cancel_token.cancel();
        }
        let result = try_run_archive_command(
            "pdfunite",
            &["in.pdf".into(), "in.pdf".into(), "out.pdf".into()],
            "",
            "/",
            &Default::default(),
            shell.fs().as_ref(),
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0);
        assert!(result.stdout.is_empty());
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                shell.fs().as_ref(),
                b"/out.pdf",
                &Default::default()
            ))
            .unwrap(),
            b"KEEP"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                shell.fs().as_ref(),
                b"/in.pdf",
                &Default::default()
            ))
            .unwrap(),
            input
        );
    }
}

#[test]
fn pdfunite_refuses_tag_loss_in_legacy_input_mixtures() {
    let (mut shell, _) = crate::Shell::with_memory_fs();
    shell.exec("cd /").unwrap();
    for (path, bytes) in [
        (b"/tagged.pdf".as_slice(), fixture(false, false)),
        (b"/legacy.pdf", b"%PDF-1.4\n%%PAGE%%\nplain".to_vec()),
        (b"/out.pdf", b"KEEP".to_vec()),
    ] {
        run_fuse_future(write_fuse_file(
            shell.fs().as_ref(),
            path,
            &bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let result = shell
        .exec("pdfunite tagged.pdf legacy.pdf out.pdf")
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(
        result
            .stderr
            .contains("Cannot merge PDF structure: tagged documents mixed with legacy PDF inputs"),
        "{}",
        result.stderr
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            shell.fs().as_ref(),
            b"/out.pdf",
            &Default::default()
        ))
        .unwrap(),
        b"KEEP"
    );
}

#[test]
fn pdfunite_dense_tags_fit_bounded_memory() {
    let count = 512;
    let refs = (7..7 + count)
        .map(|id| format!("{id} 0 R"))
        .collect::<Vec<_>>()
        .join(" ");
    let mut bodies = vec![
        b"<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 4 0 R >>".to_vec(),
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /StructParents 0 >>".to_vec(),
        format!("<< /Type /StructTreeRoot /K [{refs}] /ParentTree 5 0 R /ParentTreeNextKey 1 >>").into_bytes(),
        b"<< /Nums [0 6 0 R] >>".to_vec(),
        format!("[{refs}]").into_bytes(),
    ];
    for mcid in 0..count {
        bodies.push(
            format!("<< /Type /StructElem /S /P /P 4 0 R /Pg 3 0 R /K {mcid} >>").into_bytes(),
        );
    }
    let input = write_objects("1.7", &bodies, 1024 * 1024).unwrap();
    let guard = crate::AllocationGuard::new(16 * 1024 * 1024);
    {
        let mut source =
            PageSource::open(&input, "", false, Some(guard.scope()), &Default::default(), None).unwrap();
        let mut output = PageOutput::new(1024 * 1024);
        output.append(&mut source, None).unwrap();
        assert!(!output.finish().unwrap().is_empty());
    }
    assert_eq!(guard.current_bytes(), 0);
}
