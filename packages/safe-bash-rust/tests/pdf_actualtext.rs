use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{MemoryVfs, commands::archive::try_run_archive_command};

fn pdf(stream: &str) -> Vec<u8> {
    document(stream, "", &[])
}

fn document(stream: &str, resources: &str, extra: &[String]) -> Vec<u8> {
    let contents = format!(
        "<< /Length {} >>\nstream\n{stream}\nendstream",
        stream.len()
    );
    let page = format!(
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 150] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> {resources} >> >>"
    );
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
        &page,
        &contents,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ];
    objects.extend(extra.iter().map(String::as_str));
    let mut out = String::from("%PDF-1.4\n");
    let mut offsets = vec![0];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let xref = out.len();
    out.push_str(&format!(
        "xref\n0 {}\n0000000000 65535 f \n",
        objects.len() + 1
    ));
    for offset in &offsets[1..] {
        out.push_str(&format!("{offset:010} 00000 n \n"));
    }
    out.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    ));
    out.into_bytes()
}

fn extract(bytes: &[u8], mode: &str) -> String {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    let args: Vec<_> = mode
        .split_whitespace()
        .chain(["/input.pdf", "-"])
        .map(str::to_owned)
        .collect();
    let result = try_run_archive_command(
        "pdftotext",
        &args,
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
    )
    .unwrap();
    assert_eq!(result.exit_code, 0, "{mode}: {}", result.stderr);
    result.stdout
}

#[test]
// Repeated ONE spans independently confirmed by Poppler and PDFium.
fn actualtext_replaces_each_span_once_in_all_modes() {
    let bytes = pdf(
        "BT /F1 12 Tf 10 100 Td (Before) Tj 0 -20 Td /Span << /ActualText (ONE) >> BDC (AA) Tj (BB) Tj EMC 0 -20 Td /Span << /ActualText (ONE) >> BDC (CC) Tj EMC 0 -20 Td (After) Tj ET",
    );
    for mode in ["", "-raw", "-layout", "-bbox", "-bbox-layout", "-tsv"] {
        let output = extract(&bytes, mode);
        assert_eq!(output.matches("ONE").count(), 2, "{mode}: {output}");
        if matches!(mode, "" | "-raw" | "-layout") {
            assert_eq!(
                output
                    .chars()
                    .filter(|c| !c.is_whitespace())
                    .collect::<String>(),
                "BeforeONEONEAfter",
                "{mode}"
            );
        }
        assert!(
            output.contains("Before") && output.contains("After"),
            "{mode}: {output}"
        );
        assert!(
            !output.contains("AA") && !output.contains("BB") && !output.contains("CC"),
            "{mode}: {output}"
        );
    }
}

#[test]
// Empty ActualText follows Poppler suppression; PDFium differs on this control.
fn actualtext_named_utf16_and_nested_spans() {
    let bytes = document(
        "BT /F1 12 Tf 10 100 Td /Span /Replacement BDC (A) Tj /Span BMC (B) Tj EMC /Span << /ActualText (ignored) >> BDC (C) Tj EMC EMC 0 -20 Td /Span << /ActualText () >> BDC (hidden) Tj EMC (After) Tj ET",
        "/Properties << /Replacement 6 0 R >>",
        &["<< /ActualText <FEFF03A94E2D> >>".into()],
    );
    for mode in ["", "-raw", "-layout", "-bbox", "-bbox-layout", "-tsv"] {
        let output = extract(&bytes, mode);
        assert_eq!(output.matches("Ω中").count(), 1, "{mode}: {output}");
        assert!(output.contains("After"), "{mode}: {output}");
        assert!(
            !output.contains("hidden") && !output.contains("ignored"),
            "{mode}: {output}"
        );
    }
}

#[test]
fn actualtext_form_properties_are_scoped_per_invocation() {
    let form = "BT /F1 12 Tf 0 0 Td /Span /Replacement BDC (AB) Tj EMC ET";
    let bytes = document(
        "BT /F1 12 Tf 10 120 Td /Span /Replacement BDC (A) Tj EMC ET q 1 0 0 1 10 90 cm /Fm Do Q q 1 0 0 1 10 60 cm /Fm Do Q BT /F1 12 Tf 10 30 Td /Span /Replacement BDC (B) Tj EMC ET",
        "/Properties << /Replacement << /ActualText (PAGETEXT) >> >> /XObject << /Fm 6 0 R >>",
        &[format!(
            "<< /Type /XObject /Subtype /Form /BBox [0 0 180 30] /Resources << /Font << /F1 5 0 R >> /Properties << /Replacement << /ActualText (FORM) >> >> >> /Length {} >>\nstream\n{form}\nendstream",
            form.len()
        )],
    );
    for mode in ["", "-raw", "-layout", "-bbox", "-bbox-layout", "-tsv"] {
        let output = extract(&bytes, mode);
        assert_eq!(output.matches("PAGETEXT").count(), 2, "{mode}: {output}");
        assert_eq!(output.matches("FORM").count(), 2, "{mode}: {output}");
        assert!(!output.contains("AB"), "{mode}: {output}");
    }
}

#[test]
fn actualtext_keeps_the_combined_painted_bounds() {
    let plain = pdf("BT /F1 12 Tf 10 100 Td (ABCD) Tj ET");
    let marked =
        pdf("BT /F1 12 Tf 10 100 Td /Span << /ActualText (ONE) >> BDC (AB) Tj (CD) Tj EMC ET");
    for mode in ["-bbox", "-bbox-layout", "-tsv"] {
        assert_eq!(
            extract(&marked, mode),
            extract(&plain, mode).replace("ABCD", "ONE"),
            "{mode}"
        );
    }
}

#[test]
fn actualtext_limits_and_cancellation_preserve_existing_output() {
    let bytes = pdf(
        "BT /F1 12 Tf 10 100 Td /Span << /ActualText (Replacement longer than the output budget) >> BDC (A) Tj EMC ET",
    );
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        &bytes,
        &Default::default(),
    ))
    .unwrap();
    for (input, output, memory, cancelled) in [
        (usize::MAX, 8, usize::MAX, false),
        (8, usize::MAX, usize::MAX, false),
        (usize::MAX, usize::MAX, 8, false),
        (usize::MAX, usize::MAX, usize::MAX, true),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.txt",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let budget = safe_bash_rust::ExecutionBudget::new(
            safe_bash_rust::ShellLimits {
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
        let result = try_run_archive_command(
            "pdftotext",
            &["/input.pdf".into(), "/out.txt".into()],
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0, "{input}/{output}/{memory}/{cancelled}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.txt", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}

#[test]
fn actualtext_spans_can_wrap_forms_without_leaking_to_following_text() {
    // A Form cannot close its caller's marked-content sequence, even if malformed.
    let form = "EMC BT /F1 12 Tf 0 0 Td /Span << /ActualText (INNER) >> BDC (AB) Tj EMC ET";
    let bytes = document(
        "/Span << /ActualText (OUTER) >> BDC q 1 0 0 1 10 100 cm /Fm Do Q EMC BT /F1 12 Tf 10 60 Td (After) Tj ET",
        "/XObject << /Fm 6 0 R >>",
        &[format!(
            "<< /Type /XObject /Subtype /Form /BBox [0 0 180 30] /Resources << /Font << /F1 5 0 R >> >> /Length {} >>\nstream\n{form}\nendstream",
            form.len()
        )],
    );
    for mode in ["", "-raw", "-layout", "-bbox", "-bbox-layout", "-tsv"] {
        let output = extract(&bytes, mode);
        assert_eq!(output.matches("OUTER").count(), 1, "{mode}: {output}");
        assert!(
            output.contains("After") && !output.contains("INNER") && !output.contains("AB"),
            "{mode}: {output}"
        );
    }
}
