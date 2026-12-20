use crate::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use crate::{ExecutionBudget, ShellLimits};

#[test]
fn inspection_preserves_parent_credits_and_refuses_before_stdout() {
    let input = include_bytes!("../../tests/fixtures/pdf-inspection-memory/input.pdf");
    let (shell, _) = crate::Shell::with_memory_fs();
    let fs = shell.fs().as_ref();
    run_fuse_future(write_fuse_file(fs, b"/in.pdf", input, &Default::default())).unwrap();
    run_fuse_future(write_fuse_file(
        fs,
        b"/marker",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    for (command, expected) in [
        (
            "pdfinfo",
            include_str!("../../tests/fixtures/pdf-inspection-memory/pdfinfo.txt"),
        ),
        (
            "pdffonts",
            include_str!("../../tests/fixtures/pdf-inspection-memory/pdffonts.txt"),
        ),
    ] {
        for (limit, held, success) in [
            (0, 0, false),
            (1, 0, false),
            (4096, 0, false),
            (8_388_608, 0, true),
            (8_388_608, 313, true),
            (8_388_608, 8_388_608, false),
        ] {
            for stdin in [false, true] {
                let budget = ExecutionBudget::new(
                    ShellLimits {
                        max_memory_bytes: limit,
                        ..Default::default()
                    },
                    None,
                );
                let parent = budget.alloc_guard.scope();
                parent.reserve(held).unwrap();
                let result = super::super::cmd_media_doc(
                    command,
                    &[if stdin { "-" } else { "in.pdf" }.into()],
                    &if stdin {
                        crate::vfs::bytes_to_stream_string(input)
                    } else {
                        String::new()
                    },
                    "/",
                    fs,
                    &budget,
                );
                assert_eq!(
                    result.exit_code == 0,
                    success,
                    "{command} limit={limit} held={held} stdin={stdin}: {result:?}"
                );
                if success {
                    assert_eq!(result.stdout, expected);
                } else {
                    assert!(result.stdout.is_empty());
                    assert!(result.stderr.contains("maxMemoryBytes"), "{result:?}");
                }
                assert_eq!(budget.alloc_guard.current_bytes(), held);
                drop(parent);
                assert_eq!(budget.alloc_guard.current_bytes(), 0);
            }
        }
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(fs, b"/in.pdf", &Default::default())).unwrap(),
        input
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(fs, b"/marker", &Default::default())).unwrap(),
        b"KEEP"
    );
}

#[test]
fn inspection_helpers_obey_input_output_cancellation_and_parser_limits() {
    let input = super::pdf_copy::write_objects("1.7", &[
        b"<< /Type /Catalog /Pages 2 0 R /Metadata 4 0 R /StructTreeRoot << /K << /S /P /ID (para) /T () /A [<< /O /Layout /Placement /Block /BBox [1 2 3 4] >>] >> >> /Dests << /one [3 0 R /Fit] >> >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 60] /Annots [<< /A << /URI (https://example.org) >> >>] >>".to_vec(),
        b"<< /Type /Metadata /Subtype /XML /Length 4 >>\nstream\n<x/>\nendstream".to_vec(),
    ], 4096).unwrap();
    let (shell, _) = crate::Shell::with_memory_fs();
    let fs = shell.fs().as_ref();
    run_fuse_future(write_fuse_file(fs, b"/in.pdf", &input, &Default::default())).unwrap();
    for (command, option, contains) in [
        ("pdfinfo", "-meta", "<x/>\n"),
        ("pdfinfo", "-struct", "P <para> \"\" (block):\n   /Placement /Block\n   /BBox [1 2 3 4]\n"),
        ("pdfinfo", "-struct-text", "P <para> \"\" (block):\n   /Placement /Block\n   /BBox [1 2 3 4]\n"),
        ("pdfinfo", "-dests", "one"),
        ("pdfinfo", "-url", "https://example.org"),
        ("pdfinfo", "-box", "MediaBox"),
        ("pdffonts", "-loc", "location"),
    ] {
        for mode in ["adequate", "held", "input", "output", "cancel", "tokens"] {
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_memory_bytes: 8_388_608,
                    max_input_bytes: if mode == "input" { 0 } else { 65536 },
                    max_output_bytes: if mode == "output" { 0 } else { 65536 },
                    max_pdf_parser_tokens: if mode == "tokens" { 0 } else { 100_000 },
                    ..Default::default()
                },
                None,
            );
            let held = if mode == "held" { 8_388_608 } else { 313 };
            let parent = budget.alloc_guard.scope();
            parent.reserve(held).unwrap();
            if mode == "cancel" {
                budget.cancel_token.cancel();
            }
            let result = super::super::cmd_media_doc(
                command,
                &[option.into(), "in.pdf".into()],
                "",
                "/",
                fs,
                &budget,
            );
            assert_eq!(
                result.exit_code == 0,
                mode == "adequate",
                "{command} {option} {mode}: {result:?}"
            );
            if mode == "adequate" {
                assert!(result.stdout.contains(contains), "{result:?}");
            } else {
                assert!(result.stdout.is_empty(), "{result:?}");
            }
            assert_eq!(budget.alloc_guard.current_bytes(), held);
            drop(parent);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}

#[test]
fn inspection_metadata_expansion_keeps_the_caller_allowance() {
    let input = include_bytes!("../../tests/fixtures/flate-recovery/metadata-good.pdf");
    let (shell, _) = crate::Shell::with_memory_fs();
    let fs = shell.fs().as_ref();
    run_fuse_future(write_fuse_file(fs, b"/in.pdf", input, &Default::default())).unwrap();
    for (limit, held, success) in [
        (0, 0, false),
        (65536, 0, false),
        (8_388_608, 0, false),
        (8_388_608, 8_388_608, false),
        (134_217_728, 313, true),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: limit,
                ..Default::default()
            },
            None,
        );
        let parent = budget.alloc_guard.scope();
        parent.reserve(held).unwrap();
        let result = super::super::cmd_media_doc(
            "pdfinfo",
            &["-meta".into(), "in.pdf".into()],
            "",
            "/",
            fs,
            &budget,
        );
        assert_eq!(
            result.exit_code == 0,
            success,
            "limit={limit} held={held}: {}",
            result.stderr
        );
        if success {
            assert_eq!(result.stdout.len(), 8_388_904);
            assert_eq!(
                super::super::hex_enc(&safe_bash_checksum_engine::sha256_bytes(
                    result.stdout.as_bytes()
                )),
                "8387d66cd2755ab3d4fc079b4a9fb992eee01903b92996d1c66b0e0257001d4b"
            );
        } else {
            assert!(result.stdout.is_empty());
        }
        assert_eq!(budget.alloc_guard.current_bytes(), held);
    }
}

#[test]
fn inspection_admits_stream_reads_and_releases_on_provider_cancellation() {
    use crate::commands::{CommandInput, FileCommandInput, InputSource};
    use std::cell::RefCell;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    let input = include_bytes!("../../tests/fixtures/pdf-inspection-memory/input.pdf");
    let (shell, _) = crate::Shell::with_memory_fs();
    for command in [super::super::cmd_pdfinfo, super::super::cmd_pdffonts] {
        for held in [313, 8_388_608] {
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_memory_bytes: 8_388_608,
                    ..Default::default()
                },
                None,
            );
            let parent = budget.alloc_guard.scope();
            parent.reserve(held).unwrap();
            let pulls = Arc::new(AtomicUsize::new(0));
            let observed = pulls.clone();
            let chunks = RefCell::new(move |budget: &ExecutionBudget| {
                assert!(
                    budget.alloc_guard.current_bytes() > held,
                    "admit before pulling stdin"
                );
                if observed.fetch_add(1, Ordering::SeqCst) == 0 {
                    Some(Ok(input.to_vec()))
                } else {
                    budget.cancel_token.cancel();
                    None
                }
            });
            let result = command(
                &["-".into()],
                CommandInput {
                    text: &mut String::new(),
                    file: Some(FileCommandInput {
                        position: &RefCell::new(Default::default()),
                        unread: &RefCell::new(String::new()),
                        source: InputSource::Chunks(&chunks),
                        budget: &budget,
                    }),
                },
                "/",
                shell.fs().as_ref(),
                &budget,
            );
            assert_ne!(result.exit_code, 0, "{result:?}");
            assert!(result.stdout.is_empty());
            assert!(
                result.stderr.contains(if held == 313 {
                    "Execution aborted"
                } else {
                    "maxMemoryBytes"
                }),
                "{result:?}"
            );
            assert_eq!(
                pulls.load(Ordering::SeqCst),
                if held == 313 { 2 } else { 0 }
            );
            assert_eq!(budget.alloc_guard.current_bytes(), held);
        }
    }
}

#[test]
fn pdfinfo_summary_budget_is_independent_of_page_text_density() {
    let (shell, _) = crate::Shell::with_memory_fs();
    let fs = shell.fs().as_ref();
    let limits = ShellLimits {
        max_pdf_parser_tokens: 1024,
        max_memory_bytes: 536_870_912,
        ..Default::default()
    };
    for draws in [1, 1200] {
        let content = (0..draws)
            .map(|index| {
                format!(
                    "BT /F1 8 Tf 1 0 0 1 {} {} Tm (x) Tj ET\n",
                    12 + index % 25 * 23,
                    12 + index / 25 * 16
                )
            })
            .collect::<String>();
        let input = super::pdf_copy::write_objects("1.4", &[
            b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
            b"<< /Type /Pages /Kids [4 0 R] /Count 1 /MediaBox [0 0 612 792] /Rotate 90 >>".to_vec(),
            b"<< /Title (Summary) /Author (Test) /CreationDate (D:20261217053800Z) >>".to_vec(),
            b"<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>".to_vec(),
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_vec(),
            format!("<< /Length {} >>\nstream\n{content}endstream", content.len()).into_bytes(),
        ], 65536).unwrap();
        run_fuse_future(write_fuse_file(fs, b"/in.pdf", &input, &Default::default())).unwrap();
        for (command, args, expected) in [
            ("qpdf", vec!["--show-npages", "in.pdf"], "1\n".to_owned()),
            (
                "pdfinfo",
                vec!["in.pdf"],
                format!(
                    "Title:           Summary\nAuthor:          Test\nCreationDate:    Thu Dec 17 05:38:00 2026 UTC\nCustom Metadata: no\nMetadata Stream: no\nTagged:          no\nUserProperties:  no\nSuspects:        no\nForm:            none\nJavaScript:      no\nPages:           1\nEncrypted:       no\nPage size:       612 x 792 pts (letter)\nPage rot:        90\nFile size:       {} bytes\nOptimized:       no\nPDF version:     1.4\n",
                    input.len()
                ),
            ),
        ] {
            let budget = ExecutionBudget::new(limits.clone(), None);
            let parent = budget.alloc_guard.scope();
            parent.reserve(313).unwrap();
            let result = super::super::cmd_media_doc(
                command,
                &args.into_iter().map(String::from).collect::<Vec<_>>(),
                "",
                "/",
                fs,
                &budget,
            );
            assert_eq!(result.exit_code, 0, "{command} draws={draws}: {result:?}");
            assert_eq!(result.stdout, expected, "{command} draws={draws}");
            assert!(result.stderr.is_empty(), "{result:?}");
            assert_eq!(budget.alloc_guard.current_bytes(), 313);
            drop(parent);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
        // Full extraction must still account for every content token.
        let read = super::read(&input, "", None, &limits, None);
        if draws == 1 {
            assert_eq!(read.unwrap().0.pages[0].text.trim(), "x");
        } else {
            assert_eq!(read.err(), Some(super::TOKEN_LIMIT));
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(fs, b"/in.pdf", &Default::default())).unwrap(),
            input
        );
    }
}
