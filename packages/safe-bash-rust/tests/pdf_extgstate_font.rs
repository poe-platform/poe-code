use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, commands::archive::try_run_archive_command};

fn bbox(input: &[u8]) -> String {
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/input.pdf",
        input,
        &Default::default(),
    ))
    .unwrap();
    let budget = ExecutionBudget::default();
    let result = try_run_archive_command(
        "pdftotext",
        &["-bbox", "/input.pdf", "-"].map(str::to_owned),
        "",
        "/",
        &Default::default(),
        &fuse,
        &budget,
    )
    .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(result.stderr.is_empty(), "{}", result.stderr);
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fuse, b"/input.pdf", &Default::default())).unwrap(),
        input
    );
    result.stdout
}

#[test]
fn extgstate_fonts_match_recorded_poppler_geometry_and_tf() {
    // Recorded Poppler 24.02 geometry: Helvetica 18, then Courier 10.
    let expected = [
        "<word xMin=\"20.000000\" yMin=\"32.076000\" xMax=\"118.010000\" yMax=\"48.726000\">FONT_ONE</word>",
        "<word xMin=\"20.000000\" yMin=\"78.710000\" xMax=\"68.000000\" yMax=\"86.570000\">FONT_TWO</word>",
    ];
    let direct = bbox(include_bytes!("fixtures/extgstate-font-tf.pdf"));
    let graphics = bbox(include_bytes!("fixtures/extgstate-font-gs.pdf"));
    for output in [&direct, &graphics] {
        let words: Vec<_> = output
            .lines()
            .map(str::trim)
            .filter(|line| line.starts_with("<word "))
            .collect();
        assert_eq!(words, expected);
    }
    assert_eq!(graphics, direct);
}

fn scoped_pdf(content: &str, form: &str) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 140] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> /ExtGState << /GS1 << /Font [5 0 R 18] >> /GS2 << /Font 8 0 R >> /Empty << /LW 2 >> >> /XObject << /Fm 7 0 R >> >> >>".to_owned(),
        format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".to_owned(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>".to_owned(),
        format!("<< /Type /XObject /Subtype /Form /BBox [0 0 200 140] /Resources << /ExtGState << /GS1 << /Font [6 0 R 10] >> >> >> /Length {} >>\nstream\n{form}\nendstream", form.len()),
        "[6 0 R 9 0 R]".to_owned(),
        "10".to_owned(),
    ];
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n{object}\nendobj\n", i + 1).as_bytes());
    }
    let xref = pdf.len();
    pdf.extend_from_slice(
        format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes(),
    );
    for offset in offsets {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            objects.len() + 1
        )
        .as_bytes(),
    );
    pdf
}

#[test]
fn extgstate_fonts_preserve_save_restore_missing_entries_and_form_scope() {
    for (direct, graphics, form) in [
        (
            "BT 20 95 Td (FONT_ONE) Tj ET",
            "/Empty gs BT 20 95 Td (FONT_ONE) Tj ET",
            "",
        ),
        (
            "/F1 18 Tf BT 20 95 Td (FONT_ONE) Tj ET",
            "/GS1 gs /Fm Do",
            "BT 20 95 Td (FONT_ONE) Tj ET",
        ),
        (
            "/F1 18 Tf BT 20 95 Td (FONT_ONE) Tj ET /F2 10 Tf BT 20 55 Td (FONT_TWO) Tj ET",
            "/GS1 gs /Empty gs BT 20 95 Td (FONT_ONE) Tj ET /GS2 gs /Empty gs BT 20 55 Td (FONT_TWO) Tj ET",
            "",
        ),
        (
            "/F1 18 Tf q /F2 10 Tf BT 20 55 Td (FONT_TWO) Tj ET Q BT 20 95 Td (FONT_ONE) Tj ET",
            "/GS1 gs q /GS2 gs BT 20 55 Td (FONT_TWO) Tj ET Q BT 20 95 Td (FONT_ONE) Tj ET",
            "",
        ),
        (
            "/F1 18 Tf q /F2 10 Tf BT 20 55 Td (FONT_TWO) Tj ET Q BT 20 95 Td (FONT_ONE) Tj ET",
            "/GS1 gs /Fm Do BT 20 95 Td (FONT_ONE) Tj ET",
            "/GS1 gs BT 20 55 Td (FONT_TWO) Tj ET",
        ),
        (
            "/F1 18 Tf BT 20 95 Td (FONT_ONE) Tj ET /F2 10 Tf BT 20 55 Td (FONT_TWO) Tj ET",
            "/GS2 gs /F1 18 Tf /Empty gs BT 20 95 Td (FONT_ONE) Tj ET /GS1 gs /F2 10 Tf /Empty gs BT 20 55 Td (FONT_TWO) Tj ET",
            "",
        ),
    ] {
        assert_eq!(
            bbox(&scoped_pdf(graphics, form)),
            bbox(&scoped_pdf(direct, "")),
            "{graphics}"
        );
    }
}

#[test]
fn extgstate_font_limits_and_cancellation_preserve_files_and_release_memory() {
    let input = include_bytes!("fixtures/extgstate-font-gs.pdf");
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/input.pdf",
        input,
        &Default::default(),
    ))
    .unwrap();
    for (input_limit, output_limit, memory_limit, cancelled) in [
        (8, usize::MAX, usize::MAX, false),
        (usize::MAX, 8, usize::MAX, false),
        (usize::MAX, usize::MAX, 8, false),
        (usize::MAX, usize::MAX, usize::MAX, true),
        (usize::MAX, usize::MAX, usize::MAX, false),
    ] {
        run_fuse_future(write_fuse_file(
            &fuse,
            b"/out.txt",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::new(
            safe_bash_rust::ShellLimits {
                max_input_bytes: input_limit,
                max_output_bytes: output_limit,
                max_memory_bytes: memory_limit,
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = try_run_archive_command(
            "pdftotext",
            &["-bbox", "/input.pdf", "/out.txt"].map(str::to_owned),
            "",
            "/",
            &Default::default(),
            &fuse,
            &budget,
        )
        .unwrap();
        let success = !cancelled
            && input_limit == usize::MAX
            && output_limit == usize::MAX
            && memory_limit == usize::MAX;
        assert_eq!(result.exit_code == 0, success, "{result:?}");
        let output =
            run_fuse_future(read_fuse_file(&fuse, b"/out.txt", &Default::default())).unwrap();
        if success {
            assert!(String::from_utf8(output).unwrap().contains("FONT_ONE"));
        } else {
            assert_eq!(output, b"KEEP");
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fuse, b"/input.pdf", &Default::default())).unwrap(),
            input
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
