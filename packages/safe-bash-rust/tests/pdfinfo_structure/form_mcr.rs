use super::report;

const NESTED: &[u8] = include_bytes!("../fixtures/pdfinfo-nested-form-mcid.pdf");

#[test]
fn explicit_form_stream_matches_recorded_poppler_report() {
    let input = include_bytes!("../fixtures/pdfinfo-form-mcid.pdf");
    // Recorded from Poppler 26.12; the Form owns MCID 0 and its Courier font.
    let expected = "Document\n  P (block)\n    \"Form text\"\n";
    assert_eq!(
        report(input, &["-struct-text"], expected.len()),
        (0, expected.into(), String::new())
    );
    let inherited = std::str::from_utf8(input)
        .unwrap()
        .replace("/Pg 3 0 R /Stm", "          /Stm");
    assert_eq!(
        report(inherited.as_bytes(), &["-struct-text"], expected.len()),
        (0, expected.into(), String::new())
    );
    let limited = report(input, &["-struct-text"], expected.len() - 1);
    assert_ne!(limited.0, 0);
    assert!(limited.1.is_empty());
    assert!(!limited.2.is_empty());
}

#[test]
fn missing_stream_generation_does_not_fall_back_to_page_text() {
    let input = std::str::from_utf8(NESTED)
        .unwrap()
        .replace("/Stm 7 0 R", "/Stm 7 1 R");
    let result = report(input.as_bytes(), &["-struct-text"], 4096);
    assert_ne!(result.0, 0);
    assert!(result.1.is_empty());
    assert!(!result.2.is_empty());
}

#[test]
fn page_and_nested_forms_keep_their_mcids_and_font_resources() {
    // All three streams own MCID 0 and name their font /F. Their encodings map
    // the same byte A to P, O, and I respectively. Nested content can inherit
    // an enclosing tag, but its own MCID must not replace that tag.
    let expected = concat!(
        "Document\n  P (block)\n    \"P\"\n",
        "  P (block)\n    \"O\"\n",
        "  P (block)\n    \"I\"\n",
        "  P (block)\n    \"O I O\"\n",
    );
    assert_eq!(
        report(NESTED, &["-struct-text"], expected.len()),
        (0, expected.into(), String::new())
    );
    assert_eq!(
        report(NESTED, &["-struct"], 4096),
        (
            0,
            "Document\n  P (block)\n  P (block)\n  P (block)\n  P (block)\n".into(),
            String::new()
        )
    );
}

#[test]
fn cyclic_forms_fail_without_partial_structure_output() {
    // Equal-length edit preserves the fixture's xref offsets.
    let input = std::str::from_utf8(NESTED)
        .unwrap()
        .replace("/Inner 8 0 R", "/Inner 7 0 R");
    let result = report(input.as_bytes(), &["-struct-text"], 4096);
    assert_ne!(result.0, 0);
    assert!(result.1.is_empty());
    assert!(!result.2.is_empty());
}

#[test]
fn form_structure_releases_memory_on_success_failure_and_cancellation() {
    use super::*;
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/in.pdf",
        NESTED,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/sentinel",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    for (memory, output, cancelled, succeeds) in [
        (1024, 4096, false, false),
        (8 << 20, 16, false, false),
        (8 << 20, 4096, true, false),
        (8 << 20, 4096, false, true),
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
            let result = try_run_archive_command(
                "pdfinfo",
                &["-struct-text".into(), "/in.pdf".into()],
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_eq!(result.exit_code == 0, succeeds, "{}", result.stderr);
            assert_eq!(budget.alloc_guard.current_bytes(), 512);
            if !succeeds {
                assert!(result.stdout.is_empty());
                assert!(!result.stderr.is_empty());
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/in.pdf", &Default::default())).unwrap(),
                NESTED
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/sentinel", &Default::default())).unwrap(),
                b"KEEP"
            );
        }
        drop(held);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
