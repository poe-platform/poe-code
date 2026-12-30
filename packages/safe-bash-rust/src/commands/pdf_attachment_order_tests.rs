use super::super::{Value, index};
use crate::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use crate::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

type Entry = (Vec<u8>, Vec<u8>, Vec<u8>);

fn input(entries: &[(&[u8], &[u8], &[u8])], nested: bool) -> Vec<u8> {
    let hex = |bytes: &[u8]| {
        format!(
            "<{}>",
            bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()
        )
    };
    let pairs: Vec<_> = entries
        .iter()
        .enumerate()
        .map(|(i, (key, _, _))| format!("{} {} 0 R", hex(key), 8 + 2 * i))
        .collect();
    let root = if nested { &pairs[..1] } else { &pairs[..] };
    let children = if nested { &pairs[1..] } else { &pairs[0..0] };
    let mut objects = vec![
        b"<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 4 0 R >> >>".to_vec(),
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> >>".to_vec(),
        format!(
            "<< /Names 5 0 R {} >>",
            if nested { "/Kids [6 0 R]" } else { "" }
        )
        .into_bytes(),
        format!("[{}]", root.join(" ")).into_bytes(),
        b"<< /Names 7 0 R >>".to_vec(),
        format!("[{}]", children.join(" ")).into_bytes(),
    ];
    for (i, (_, name, data)) in entries.iter().enumerate() {
        objects.push(
            format!(
                "<< /Type /Filespec /F {} /UF {} /EF << /F {} 0 R >> >>",
                hex(name),
                hex(name),
                9 + 2 * i
            )
            .into_bytes(),
        );
        let mut stream =
            format!("<< /Type /EmbeddedFile /Length {} >>\nstream\n", data.len()).into_bytes();
        stream.extend_from_slice(data);
        stream.extend_from_slice(b"\nendstream");
        objects.push(stream);
    }
    super::super::pdf_copy::write_objects("1.7", &objects, 65536).unwrap()
}

fn setup(pdf: &[u8]) -> (Shell, Arc<MemoryVfs>) {
    let fs = Arc::new(MemoryVfs::new());
    for (path, bytes) in [
        (b"/in.pdf".as_slice(), pdf),
        (b"/z.txt", b"new Z"),
        (b"/a.txt", b"new A"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

fn run(shell: &mut Shell, fs: &MemoryVfs, command: &str) -> Vec<u8> {
    let result = shell.exec(command).unwrap();
    assert_eq!(result.exit_code, 0, "{command}: {result:?}");
    assert!(!result.used_typescript_bridge);
    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap()
}

// Read the serialized PDF strings, not a text-decoded or sorted attachment report.
fn entries(pdf: &[u8]) -> (Vec<Entry>, bool) {
    let (mut objects, trailer) = index(pdf, "", false, &Default::default(), None).unwrap();
    let catalog = objects.resolve(trailer.get(b"Root").unwrap()).unwrap();
    let names = objects.resolve(catalog.get(b"Names").unwrap()).unwrap();
    let tree = objects
        .resolve(names.get(b"EmbeddedFiles").unwrap())
        .unwrap();
    let kids = tree.get(b"Kids").is_some();
    let pairs = objects.tree_pairs(Some(&tree), b"Names").unwrap();
    let entries = pairs
        .into_iter()
        .map(|(key, spec)| {
            let Some(Value::String { bytes: key, .. }) = objects.resolve(&key) else {
                panic!("string key")
            };
            let (filename, stream) = objects.filespec(&spec, &key).unwrap();
            (
                key,
                filename,
                objects.decoded_stream(stream).unwrap().into_owned(),
            )
        })
        .collect();
    (entries, kids)
}

fn expected(values: &[(&[u8], &[u8], &[u8])]) -> Vec<Entry> {
    values
        .iter()
        .map(|(k, n, d)| (k.to_vec(), n.to_vec(), d.to_vec()))
        .collect()
}

#[test]
fn pdf_attachment_order_assembly_and_append() {
    let original = input(&[(b"K1", b"z.txt", b"Z"), (b"K2", b"a.txt", b"A")], false);
    for (command, want) in [
        (
            "pdftk in.pdf cat output out.pdf",
            expected(&[(b"a.txt", b"a.txt", b"A"), (b"z.txt", b"z.txt", b"Z")]),
        ),
        (
            "pdfunite in.pdf in.pdf out.pdf",
            expected(&[(b"a.txt", b"a.txt", b"A"), (b"z.txt", b"z.txt", b"Z")]),
        ),
        (
            "pdftk in.pdf attach_files z.txt a.txt output out.pdf",
            expected(&[
                (b"K1", b"z.txt", b"Z"),
                (b"K2", b"a.txt", b"A"),
                (b"a.txt", b"a.txt", b"new A"),
                (b"z.txt", b"z.txt", b"new Z"),
            ]),
        ),
        (
            "qpdf in.pdf out.pdf --add-attachment z.txt --key=z -- --add-attachment a.txt --key=a --",
            expected(&[
                (b"K1", b"z.txt", b"Z"),
                (b"K2", b"a.txt", b"A"),
                (b"a", b"a.txt", b"new A"),
                (b"z", b"z.txt", b"new Z"),
            ]),
        ),
    ] {
        let (mut shell, fs) = setup(&original);
        assert_eq!(
            entries(&run(&mut shell, &fs, command)),
            (want, false),
            "{command}"
        );
    }
}

#[test]
fn pdf_attachment_order_uses_unsigned_pdf_bytes_and_preserves_equal_keys() {
    // PDFDocEncoding euro (a0) sorts before e-acute (e9); UTF-16BE sorts after both.
    let original = input(
        &[
            (b"A", b"\xe9", b"accent"),
            (b"B", b"\xa0", b"euro"),
            (b"C", b"\xfe\xff\x01\x00", b"unicode"),
        ],
        false,
    );
    let (mut shell, fs) = setup(&original);
    assert_eq!(
        entries(&run(&mut shell, &fs, "pdftk in.pdf cat output out.pdf")).0,
        expected(&[
            (b"\xa0", b"\xa0", b"euro"),
            (b"\xe9", b"\xe9", b"accent"),
            (b"\xfe\xff\x01\x00", b"\xfe\xff\x01\x00", b"unicode")
        ])
    );
    let (mut shell, fs) = setup(&input(&[], false));
    assert_eq!(entries(&run(&mut shell, &fs, "qpdf in.pdf out.pdf --add-attachment a.txt --key=é -- --add-attachment z.txt --key=€ -- --add-attachment a.txt --key=Ā --")).0,
        expected(&[(b"\xa0", b"z.txt", b"new Z"), (b"\xe9", b"a.txt", b"new A"), (b"\xfe\xff\x01\x00", b"a.txt", b"new A")]));
    let original = input(
        &[
            (b"z.txt", b"old", b"first"),
            (b"z.txt", b"later", b"second"),
        ],
        false,
    );
    let (mut shell, fs) = setup(&original);
    assert_eq!(
        entries(&run(
            &mut shell,
            &fs,
            "pdftk in.pdf attach_files z.txt a.txt output out.pdf"
        ))
        .0,
        expected(&[
            (b"a.txt", b"a.txt", b"new A"),
            (b"z.txt", b"old", b"first"),
            (b"z.txt", b"later", b"second"),
            (b"z.txt-1", b"z.txt", b"new Z")
        ])
    );
}

#[test]
fn pdf_attachment_order_edits_keep_duplicate_precedence_and_flattening() {
    let original = input(
        &[
            (b"z", b"first", b"Z1"),
            (b"z", b"second", b"Z2"),
            (b"a", b"last", b"A"),
        ],
        true,
    );
    for (flags, want) in [
        (
            "--remove-attachment=z",
            expected(&[(b"a", b"last", b"A"), (b"z", b"second", b"Z2")]),
        ),
        (
            "--add-attachment z.txt --key=z --replace --",
            expected(&[
                (b"a", b"last", b"A"),
                (b"z", b"z.txt", b"new Z"),
                (b"z", b"second", b"Z2"),
            ]),
        ),
    ] {
        let (mut shell, fs) = setup(&original);
        assert_eq!(
            entries(&run(
                &mut shell,
                &fs,
                &format!("qpdf in.pdf out.pdf {flags}")
            )),
            (want, false)
        );
    }
}

#[test]
fn pdf_attachment_order_copy_and_append_keep_existing_children() {
    let original = input(&[(b"m", b"root", b"M"), (b"x", b"child", b"X")], true);
    let copied = input(&[(b"a", b"copied", b"A")], false);
    let (mut shell, fs) = setup(&original);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/copy.pdf",
        &copied,
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        entries(&run(
            &mut shell,
            &fs,
            "qpdf in.pdf out.pdf --copy-attachments-from=copy.pdf --"
        )),
        (
            expected(&[
                (b"a", b"copied", b"A"),
                (b"m", b"root", b"M"),
                (b"x", b"child", b"X")
            ]),
            true
        )
    );
    assert_eq!(
        entries(&run(
            &mut shell,
            &fs,
            "pdftk in.pdf attach_files a.txt output out.pdf"
        )),
        (
            expected(&[
                (b"a.txt", b"a.txt", b"new A"),
                (b"m", b"root", b"M"),
                (b"x", b"child", b"X")
            ]),
            false
        )
    );
}

#[test]
fn pdf_attachment_order_resolves_indirect_keys_without_replacing_references() {
    let pdf = super::super::pdf_copy::write_objects(
        "1.7",
        &[
            b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
            b"<< /Type /Pages /Count 0 /Kids [] >>".to_vec(),
            b"(z)".to_vec(),
            b"<61>".to_vec(),
        ],
        4096,
    )
    .unwrap();
    let (mut objects, _) = index(&pdf, "", false, &Default::default(), None).unwrap();
    let sorted = super::sorted_names(
        &mut objects,
        vec![
            Value::Ref((3, 0)),
            Value::Ref((8, 0)),
            Value::Ref((4, 0)),
            Value::Ref((10, 0)),
        ],
    )
    .unwrap();
    assert_eq!(
        sorted.iter().map(Value::reference).collect::<Vec<_>>(),
        [Some((4, 0)), Some((10, 0)), Some((3, 0)), Some((8, 0))]
    );
}

#[test]
fn pdf_attachment_copy_preserves_source_metadata_and_target_pages() {
    // Recorded QPDF 11.9.0 results: copy-A, display.bin, exact binary payload,
    // indirect Unicode description (or no Desc), MIME subtype and creation date.
    let base = include_bytes!("../../tests/fixtures/qpdf-attachment-copy/base.pdf");
    for (donor, description) in [
        (
            include_bytes!("../../tests/fixtures/qpdf-attachment-copy/indirect.pdf").as_slice(),
            Some("Receipt Ω 東京"),
        ),
        (
            include_bytes!("../../tests/fixtures/qpdf-attachment-copy/absent.pdf").as_slice(),
            None,
        ),
    ] {
        let (mut shell, fs) = setup(base);
        for (path, bytes) in [(b"/donor.pdf".as_slice(), donor), (b"/keep", b"KEEP")] {
            run_fuse_future(write_fuse_file(&fs.fuse(), path, bytes, &Default::default()))
                .unwrap();
        }
        let output = run(
            &mut shell,
            &fs,
            "qpdf in.pdf out.pdf --copy-attachments-from donor.pdf --prefix=copy- --",
        );
        assert_eq!(entries(&output).0, expected(&[(b"copy-A", b"display.bin", b"\x00ABC\xff")]));
        let (mut objects, trailer) = index(&output, "", false, &Default::default(), None).unwrap();
        let catalog = objects.resolve(trailer.get(b"Root").unwrap()).unwrap();
        let names = objects.resolve(catalog.get(b"Names").unwrap()).unwrap();
        let pairs = objects.tree_pairs(names.get(b"EmbeddedFiles"), b"Names").unwrap();
        let spec = objects.resolve(&pairs[0].1).unwrap();
        let actual_description = spec.get(b"Desc").map(|value| {
            let Value::String { bytes, .. } = objects.resolve(value).unwrap() else {
                panic!("description must remain a PDF string");
            };
            super::text(&bytes)
        });
        assert_eq!(actual_description.as_deref(), description);
        let (_, stream) = objects.filespec(&spec, b"").unwrap();
        let stream = objects.object(stream).unwrap().0;
        assert_eq!(stream.get(b"Subtype").and_then(Value::word), Some(b"/application#2Foctet-stream".as_slice()));
        let params = objects.resolve(stream.get(b"Params").unwrap()).unwrap();
        assert_eq!(params.get(b"Size").and_then(Value::word), Some(b"5".as_slice()));
        let Value::String { bytes, .. } = objects.resolve(params.get(b"CreationDate").unwrap()).unwrap() else {
            panic!("creation date must remain a PDF string");
        };
        assert_eq!(bytes, b"D:20261214120000Z");

        // Rewriting attachments retains the target's original page objects.
        let (mut original, _) = index(base, "", false, &Default::default(), None).unwrap();
        for id in [(2, 0), (4, 0)] {
            let mut before = Vec::new();
            let mut after = Vec::new();
            super::encode(&original.object(id).unwrap().0, &mut before).unwrap();
            super::encode(&objects.object(id).unwrap().0, &mut after).unwrap();
            assert_eq!(after, before);
        }
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), base.as_slice()),
            (b"/donor.pdf", donor),
            (b"/keep", b"KEEP"),
        ] {
            assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(), bytes);
        }
    }
}

#[test]
fn pdf_attachment_order_retires_memory_on_success_failure_and_cancellation() {
    let original = input(&[(b"K1", b"z.txt", b"Z"), (b"K2", b"a.txt", b"A")], false);
    for command in [
        "pdftk in.pdf cat output out.pdf",
        "pdftk in.pdf attach_files z.txt a.txt output out.pdf",
        "qpdf in.pdf out.pdf --add-attachment z.txt -- --add-attachment a.txt --",
        "qpdf in.pdf out.pdf --copy-attachments-from donor.pdf --prefix=copy- --",
    ] {
        let (name, args) = command.split_once(' ').unwrap();
        let args = args
            .split_whitespace()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        for (memory, output, cancelled, succeeds) in [
            (8 * 1024 * 1024, 100_000, false, true),
            (8192, 100_000, false, false),
            (8 * 1024 * 1024, 100, false, false),
            (8 * 1024 * 1024, 100_000, true, false),
        ] {
            let (_, fs) = setup(&original);
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/donor.pdf",
                include_bytes!("../../tests/fixtures/qpdf-attachment-copy/indirect.pdf"),
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out.pdf",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let budget = crate::ExecutionBudget::new(
                crate::ShellLimits {
                    max_memory_bytes: memory,
                    max_output_bytes: output,
                    ..Default::default()
                },
                None,
            );
            if cancelled {
                budget.cancel_token.cancel();
            }
            let result =
                super::super::super::cmd_media_doc(name, &args, "", "/", &fs.fuse(), &budget);
            assert_eq!(result.exit_code == 0, succeeds, "{command}: {result:?}");
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            let bytes =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap();
            if succeeds {
                assert!(
                    entries(&bytes)
                        .0
                        .windows(2)
                        .all(|pair| pair[0].0 <= pair[1].0)
                );
            } else {
                assert_eq!(bytes, b"KEEP");
            }
        }
    }
}

#[test]
fn pdf_attachment_order_append_allocates_unique_keys() {
    for nested in [false, true] {
        let original = input(&[(b"z.txt", b"z.txt", b"old"), (b"z.txt-1", b"z.txt", b"suffix")], nested);
        let (mut shell, fs) = setup(&original);
        assert_eq!(entries(&run(&mut shell, &fs, "pdftk in.pdf attach_files z.txt z.txt output out.pdf")),
            (expected(&[(b"z.txt", b"z.txt", b"old"), (b"z.txt-1", b"z.txt", b"suffix"), (b"z.txt-2", b"z.txt", b"new Z"), (b"z.txt-3", b"z.txt", b"new Z")]), false));
    }
    let (mut shell, fs) = setup(&input(&[], false));
    assert_eq!(entries(&run(&mut shell, &fs, "pdftk in.pdf attach_files z.txt z.txt output out.pdf")).0,
        expected(&[(b"z.txt", b"z.txt", b"new Z"), (b"z.txt-1", b"z.txt", b"new Z")]));
}

#[test]
fn pdftk_document_attachments_append_associations_without_changing_page_scope() {
    for existing in ["", "/AF null", "/AF [4 0 R]", "/AF 5 0 R"] {
        for pinned in [false, true] {
            let bodies = [
                format!("<< /Type /Catalog /Pages 2 0 R {existing} >>").into_bytes(),
                b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_vec(),
                b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>".to_vec(),
                b"<< /Type /Filespec /F (prior) /AFRelationship /Source >>".to_vec(),
                b"[4 0 R]".to_vec(),
            ];
            let original = super::super::pdf_copy::write_objects("1.7", &bodies, 65536).unwrap();
            let (mut shell, fs) = setup(&original);
            let selector = if pinned { "to_page 1" } else { "" };
            let files = if pinned { "a.txt z.txt z.txt" } else { "z.txt a.txt z.txt" };
            let command = format!("pdftk in.pdf attach_files {files} {selector} output out.pdf");
            let output = run(&mut shell, &fs, &command);
            let (mut objects, trailer) = index(&output, "", false, &Default::default(), None).unwrap();
            let root = trailer.get(b"Root").unwrap();
            let catalog = objects.resolve(root).unwrap();
            let had_array = existing.contains('4') || existing.contains('5');
            let associated = match catalog.get(b"AF").and_then(|value| objects.resolve(value)) {
                Some(Value::Array(items)) => items,
                _ => vec![],
            };
            let prior = usize::from(had_array);
            assert_eq!(associated.len(), prior + if pinned { 0 } else { 3 }, "{command} {existing}");
            if had_array {
                let spec = objects.resolve(&associated[0]).unwrap();
                assert_eq!(spec.get(b"AFRelationship").and_then(Value::word), Some(b"/Source".as_slice()));
            }
            if existing == "/AF 5 0 R" {
                assert_eq!(catalog.get(b"AF").and_then(Value::reference), Some((5, 0)));
            }
            let specs = if pinned {
                assert!(catalog.get(b"Names").is_none());
                let (pages, tree) = objects.page_tree(root.reference().unwrap(), &catalog, 0).unwrap();
                let page = objects.page_dict(pages[0], &tree).unwrap();
                let Value::Array(annots) = objects.resolve(page.get(b"Annots").unwrap()).unwrap() else { panic!("annotations") };
                annots.iter().map(|annot| objects.resolve(annot).unwrap().get(b"FS").unwrap().clone()).collect::<Vec<_>>()
            } else {
                let names = objects.resolve(catalog.get(b"Names").unwrap()).unwrap();
                let pairs = objects.tree_pairs(names.get(b"EmbeddedFiles"), b"Names").unwrap();
                for spec in &associated[prior..] {
                    assert!(pairs.iter().any(|(_, named)| named.reference() == spec.reference()));
                }
                associated[prior..].to_vec()
            };
            assert_eq!(specs.len(), 3);
            for (reference, filename) in specs.iter().zip([b"a.txt", b"z.txt", b"z.txt"]) {
                let spec = objects.resolve(reference).unwrap();
                let Some(Value::String { bytes, .. }) = spec.get(b"F") else { panic!("filename") };
                assert_eq!(bytes, filename);
                assert_eq!(spec.get(b"AFRelationship").and_then(Value::word), (!pinned).then_some(b"/Unspecified".as_slice()));
            }
        }
    }
}
