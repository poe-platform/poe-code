use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions,
    commands::archive::try_run_archive_command,
};
use std::sync::Arc;

fn setup(streams: &[&str]) -> (Shell, MemoryVfs) {
    let kids = (0..streams.len())
        .map(|i| format!("{} 0 R", 4 + 2 * i))
        .collect::<Vec<_>>()
        .join(" ");
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        format!("<< /Type /Pages /Kids [{kids}] /Count {} >>", streams.len()),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_owned(),
    ];
    for (i, stream) in streams.iter().enumerate() {
        objects.push(format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 3 0 R >> >> /Contents {} 0 R >>", 5 + 2 * i));
        objects.push(format!(
            "<< /Length {} >>\nstream\n{stream}\nendstream",
            stream.len()
        ));
    }
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut xref = format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1);
    for (i, object) in objects.iter().enumerate() {
        xref.push_str(&format!("{:010} 00000 n \n", pdf.len()));
        pdf.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let offset = pdf.len();
    pdf.push_str(&xref);
    pdf.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{offset}\n%%EOF\n",
        objects.len() + 1
    ));
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        pdf.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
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

#[test]
fn raw_pages_keep_boundaries_with_each_eol_and_page_selection() {
    let (mut shell, fs) = setup(&[
        "BT /F1 12 Tf 20 200 Td (ALPHA) Tj ET",
        "BT /F1 12 Tf 20 200 Td (BRAVO) Tj ET",
        "",
    ]);
    for (selection, expected) in [
        ("1,2", "ALPHA\nBRAVO"),
        ("2,1,1", "BRAVO\nALPHA\nALPHA"),
        ("3,1,3,3,2,3", "ALPHA\nBRAVO"),
        ("3,3", ""),
        ("1", "ALPHA"),
        ("2", "BRAVO"),
    ] {
        let result = shell
            .exec(&format!(
                "qpdf /input.pdf --pages . {selection} -- /selected.pdf"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{selection}: {result:?}");
        for (eol, separator) in [("unix", "\n"), ("dos", "\r\n"), ("mac", "\r")] {
            for destination in ["-", "/out.txt"] {
                let result = shell
                    .exec(&format!(
                        "pdftotext -raw -nopgbrk -eol {eol} /selected.pdf {destination}"
                    ))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{selection}/{eol}: {result:?}");
                assert!(result.stderr.is_empty(), "{result:?}");
                assert!(!result.used_typescript_bridge);
                let actual = if destination == "-" {
                    result.stdout.into_bytes()
                } else {
                    assert!(result.stdout.is_empty());
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.txt", &Default::default()))
                        .unwrap()
                };
                assert_eq!(
                    actual,
                    expected.replace('\n', separator).as_bytes(),
                    "{selection}/{eol}/{destination}"
                );
            }
        }
    }
}

#[test]
fn raw_page_boundary_preserves_content_order_and_same_page_grouping() {
    let (mut shell, _) = setup(&[
        "BT /F1 12 Tf 20 100 Td (LOWER) Tj 0 100 Td (UP) Tj (PER) Tj ET",
        "BT /F1 12 Tf 20 200 Td (NEXT) Tj ET",
    ]);
    // Raw retains paint order and joins adjacent same-line runs. Only the page
    // boundary gains a separator; the final raw page still has no newline.
    let result = shell.exec("pdftotext -raw -nopgbrk /input.pdf -").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "LOWER\nUPPER\nNEXT");
}

#[test]
fn raw_pages_reuse_existing_line_boundaries() {
    for (first, second) in [("ALPHA\\n", "BRAVO"), ("ALPHA", "\\nBRAVO")] {
        let streams = [first, second].map(|text| {
            format!("BT /F1 12 Tf 20 200 Td /Span << /ActualText ({text}) >> BDC (X) Tj EMC ET")
        });
        let (mut shell, _) = setup(&[&streams[0], &streams[1]]);
        let result = shell.exec("pdftotext -raw -nopgbrk /input.pdf -").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "ALPHA\nBRAVO");
    }
}

#[test]
fn page_breaks_ordered_modes_and_empty_pages_keep_existing_formatting() {
    let (mut shell, _) = setup(&[
        "BT /F1 12 Tf 20 200 Td (ALPHA) Tj ET",
        "",
        "BT /F1 12 Tf 20 200 Td (BRAVO) Tj ET",
    ]);
    for (flags, expected) in [
        ("-raw", "ALPHA\x0c\x0cBRAVO\x0c"),
        ("", "ALPHA\n\n\x0c\x0cBRAVO\n\n\x0c"),
        ("-layout", "ALPHA\n\x0c\x0cBRAVO\n\x0c"),
        ("-nopgbrk", "ALPHA\n\nBRAVO\n\n"),
        ("-layout -nopgbrk", "ALPHA\nBRAVO\n"),
        ("-raw -nopgbrk -f 1 -l 1", "ALPHA"),
        ("-raw -nopgbrk -f 2 -l 2", ""),
        ("-raw -nopgbrk -f 2 -l 3", "BRAVO"),
        ("-raw -nopgbrk -f 1 -l 2", "ALPHA"),
    ] {
        let result = shell
            .exec(&format!("pdftotext {flags} /input.pdf -"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{flags}: {result:?}");
        assert_eq!(result.stdout, expected, "{flags}");
    }
}

#[test]
fn raw_page_separator_obeys_limits_and_cancellation_before_publication() {
    let (_, fs) = setup(&[
        "BT /F1 12 Tf 20 200 Td (ALPHA) Tj ET",
        "BT /F1 12 Tf 20 200 Td (BRAVO) Tj ET",
    ]);
    for (eol, length) in [("unix", 11), ("dos", 12), ("mac", 11)] {
        for (input, output, memory, cancelled, success) in [
            (0, usize::MAX, usize::MAX, false, false),
            (usize::MAX, usize::MAX, 0, false, false),
            (usize::MAX, length - 1, usize::MAX, false, false),
            (usize::MAX, usize::MAX, usize::MAX, true, false),
            (usize::MAX, length, usize::MAX, false, true),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out.txt",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_input_bytes: input,
                    max_output_bytes: output,
                    max_memory_bytes: memory,
                    ..Default::default()
                },
                None,
            );
            if cancelled {
                budget.cancel_token.cancel();
            }
            let args =
                ["-raw", "-nopgbrk", "-eol", eol, "/input.pdf", "/out.txt"].map(str::to_owned);
            let result = try_run_archive_command(
                "pdftotext",
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_eq!(
                result.exit_code == 0,
                success,
                "{eol}/{input}/{output}/{memory}/{cancelled}: {result:?}"
            );
            assert!(result.stdout.is_empty());
            let actual =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.txt", &Default::default()))
                    .unwrap();
            if success {
                assert_eq!(actual.len(), length);
            } else {
                assert_eq!(actual, b"KEEP");
            }
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}

#[test]
fn raw_backward_draw_boundaries_preserve_source_order() {
    // Recorded raw text excludes Poppler's separately handled final newline.
    for (name, content, expected) in [
        (
            "backward Tm",
            "200 60 Tm (ALPHA) Tj 1 0 0 1 20 60 Tm (BRAVO) Tj",
            "ALPHA\nBRAVO",
        ),
        (
            "backward BT",
            "200 60 Tm (ALPHA) Tj ET BT /F1 10 Tf 1 0 0 1 20 60 Tm (BRAVO) Tj",
            "ALPHA\nBRAVO",
        ),
        (
            "forward gap",
            "20 60 Tm (ALPHA) Tj 1 0 0 1 200 60 Tm (BRAVO) Tj",
            "ALPHA BRAVO",
        ),
        (
            "adjacent Tj",
            "20 60 Tm (ALPHA) Tj (BRAVO) Tj",
            "ALPHABRAVO",
        ),
        (
            "contiguous Tm",
            "20 60 Tm (ALPHA) Tj 1 0 0 1 52.79 60 Tm (BRAVO) Tj",
            "ALPHABRAVO",
        ),
        (
            "negative kerning",
            "20 60 Tm [(ALPHA) 50 (BRAVO)] TJ",
            "ALPHABRAVO",
        ),
        (
            "next baseline",
            "20 60 Tm (ALPHA) Tj 1 0 0 1 20 40 Tm (BRAVO) Tj",
            "ALPHA\nBRAVO",
        ),
    ] {
        let (mut shell, fs) = setup(&[&format!("BT /F1 10 Tf 1 0 0 1 {content} ET")]);
        let input = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            &Default::default(),
        ))
        .unwrap();
        for (eol, separator) in [("unix", "\n"), ("dos", "\r\n"), ("mac", "\r")] {
            let result = shell
                .exec(&format!("pdftotext -raw -eol {eol} /input.pdf -"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{name}/{eol}: {result:?}");
            assert!(result.stderr.is_empty(), "{result:?}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                result.stdout,
                format!("{}\x0c", expected.replace('\n', separator)),
                "{name}/{eol}"
            );
        }
        if name.starts_with("backward") {
            let result = shell.exec("pdftotext -layout /input.pdf -").unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "BRAVO   ALPHA\n\x0c", "{name}");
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
    }
}
