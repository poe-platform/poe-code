use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, commands::archive::try_run_archive_command};

fn extract(bytes: &[u8], mode: &str) -> String {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    let args = mode
        .split_whitespace()
        .chain(["-nopgbrk", "/input.pdf", "-"])
        .map(str::to_owned)
        .collect::<Vec<_>>();
    let result = try_run_archive_command(
        "pdftotext",
        &args,
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &ExecutionBudget::new(Default::default(), None),
    )
    .unwrap();
    assert_eq!(result.exit_code, 0, "{mode}: {}", result.stderr);
    result.stdout
}

#[test]
fn visible_appearances_and_generated_freetext_preserve_text_without_metadata_duplicates() {
    // Recorded Poppler/TypeScript agreement: only painted text is extracted.
    let cases: &[(&str, &[u8], &[&str])] = &[
        (
            "widget",
            include_bytes!("fixtures/pdf-annotation-text/widget.pdf"),
            &["AP_TEXT"],
        ),
        (
            "freetext",
            include_bytes!("fixtures/pdf-annotation-text/freetext.pdf"),
            &["AP_TEXT"],
        ),
        (
            "hidden",
            include_bytes!("fixtures/pdf-annotation-text/widget-hidden.pdf"),
            &[],
        ),
        (
            "noview",
            include_bytes!("fixtures/pdf-annotation-text/widget-noview.pdf"),
            &[],
        ),
        (
            "empty-widget",
            include_bytes!("fixtures/pdf-annotation-text/widget-empty.pdf"),
            &[],
        ),
        (
            "off-state",
            include_bytes!("fixtures/pdf-annotation-text/widget-off-state.pdf"),
            &["AP_TEXT"],
        ),
        (
            "page-plus-widget",
            include_bytes!("fixtures/pdf-annotation-text/page-plus-widget.pdf"),
            &["PAGE_TEXT", "AP_TEXT"],
        ),
        (
            "page-only",
            include_bytes!("fixtures/pdf-annotation-text/page-only-control.pdf"),
            &["PAGE_TEXT"],
        ),
        (
            "empty-freetext",
            include_bytes!("fixtures/pdf-annotation-text/freetext-empty.pdf"),
            &[],
        ),
        (
            "generated-freetext",
            include_bytes!("fixtures/pdf-annotation-text/freetext-contents.pdf"),
            &["COMMENT_ONLY"],
        ),
    ];
    for (name, pdf, expected) in cases {
        for mode in ["", "-raw", "-bbox"] {
            let output = extract(pdf, mode);
            for token in ["AP_TEXT", "PAGE_TEXT", "COMMENT_ONLY", "VALUE_ONLY"] {
                assert_eq!(
                    output.matches(token).count(),
                    usize::from(expected.contains(&token)),
                    "{name}/{mode}: {output}"
                );
            }
            if mode != "-bbox" {
                assert_eq!(
                    output.split_whitespace().collect::<Vec<_>>(),
                    *expected,
                    "{name}/{mode}"
                );
            } else if expected.contains(&"AP_TEXT") {
                assert!(output.contains("<word xMin=\"25.000000\" yMin=\"99.384000\" xMax=\"78.352000\" yMax=\"110.484000\">AP_TEXT</word>"), "{name}: {output}");
            }
        }
    }
}

#[test]
fn verapdf_standard_widgets_preserve_embedded_font_text_and_page_selection() {
    // veraPDF PDF/UA-1 7.18.1-t03-pass-f, SHA-256
    // 5ec9198b506a20205f44728f1adba95fb41b48d0aebd3beb5c43584894c9b719.
    let pdf = include_bytes!("fixtures/pdf-annotation-text/widgets-verapdf.pdf");
    for mode in ["", "-raw", "-bbox"] {
        for range in ["", "-f 1 -l 1", "-f 2 -l 2"] {
            let output = extract(pdf, &format!("{mode} {range}"));
            for text in ["text1", "text2"] {
                assert_eq!(
                    output.matches(text).count(),
                    usize::from(range != "-f 2 -l 2"),
                    "{mode}/{range}: {output}"
                );
            }
        }
    }
}

fn document(page: &str, content: &str, annotation: &str, appearance: &str, form: &str) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        format!(
            "<< /Type /Page /Parent 2 0 R {page} /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R /Annots [5 0 R] >>"
        ),
        format!(
            "<< /Length {} >>\nstream\n{content}\nendstream",
            content.len()
        ),
        format!("<< /Type /Annot /Subtype /Widget /Rect [20 20 180 60] {annotation} >>"),
        format!(
            "<< /Type /XObject /Subtype /Form /BBox [0 0 160 40] /Resources << /Font << /F1 7 0 R >> /XObject << /Self 6 0 R >> >> {form} /Length {} >>\nstream\n{appearance}\nendstream",
            appearance.len()
        ),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
            .to_owned(),
    ];
    let mut pdf = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let xref = pdf.len();
    pdf.push_str("xref\n0 8\n0000000000 65535 f \n");
    for offset in offsets {
        pdf.push_str(&format!("{offset:010} 00000 n \n"));
    }
    pdf.push_str(&format!(
        "trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    ));
    pdf.into_bytes()
}

#[test]
fn appearance_matrix_page_rotation_and_crops_match_equivalent_page_text() {
    for rotation in [0, 90, 180, 270] {
        let page = format!("/MediaBox [-10 -20 190 120] /CropBox [0 0 190 120] /Rotate {rotation}");
        let appearance = "BT /F1 12 Tf 5 12 Td (AP_TEXT) Tj ET";
        let annotated = document(
            &page,
            "",
            "/AP << /N 6 0 R >>",
            appearance,
            "/Matrix [0 1 -1 0 40 0]",
        );
        // The rotated appearance's 40x160 bounds fit the annotation's 160x40
        // rectangle with scale (4, .25) and translation (20, 20).
        let painted = document(
            &page,
            &format!("q 0 .25 -4 0 180 20 cm {appearance} Q"),
            "/F 2",
            "",
            "",
        );
        for mode in [
            "",
            "-raw",
            "-bbox",
            "-bbox -cropbox",
            "-bbox -r 144",
            "-raw -x 0 -y 0 -W 80 -H 80",
            "-bbox -x 0 -y 0 -W 80 -H 80",
        ] {
            assert_eq!(
                extract(&annotated, mode),
                extract(&painted, mode),
                "rotation={rotation} {mode}"
            );
        }
    }
    let pdf = include_bytes!("fixtures/pdf-annotation-text/widget.pdf");
    for mode in ["", "-raw", "-bbox"] {
        assert!(extract(pdf, &format!("{mode} -x 20 -y 90 -W 70 -H 30")).contains("AP_TEXT"));
        assert!(!extract(pdf, &format!("{mode} -x 0 -y 0 -W 10 -H 10")).contains("AP_TEXT"));
    }
}

#[test]
fn unsupported_appearances_and_budgets_fail_without_replacing_output() {
    use safe_bash_rust::ShellLimits;
    let unsupported = document(
        "/MediaBox [0 0 200 140]",
        "",
        "/AP << /N 6 0 R >>",
        "/Self Do",
        "",
    );
    let invalid_matrix = document(
        "/MediaBox [0 0 200 140]",
        "",
        "/AP << /N 6 0 R >>",
        "",
        "/Matrix [1 0 0]",
    );
    let valid = include_bytes!("fixtures/pdf-annotation-text/widget.pdf");
    for mode in ["", "-raw", "-bbox"] {
        for (pdf, limits) in [
            (unsupported.as_slice(), ShellLimits::default()),
            (invalid_matrix.as_slice(), ShellLimits::default()),
            (
                valid.as_slice(),
                ShellLimits {
                    max_output_bytes: 4,
                    ..Default::default()
                },
            ),
            (
                valid.as_slice(),
                ShellLimits {
                    max_memory_bytes: 8,
                    ..Default::default()
                },
            ),
        ] {
            let fs = MemoryVfs::new();
            for (path, bytes) in [(b"/input.pdf".as_slice(), pdf), (b"/out.txt", b"KEEP")] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            let args = mode
                .split_whitespace()
                .chain(["/input.pdf", "/out.txt"])
                .map(str::to_owned)
                .collect::<Vec<_>>();
            let result = try_run_archive_command(
                "pdftotext",
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &ExecutionBudget::new(limits, None),
            )
            .unwrap();
            assert_ne!(
                result.exit_code, 0,
                "{mode}: unsupported or over-budget appearance succeeded"
            );
            assert!(
                !result.stderr.is_empty(),
                "{mode}: missing failure diagnostic"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.txt", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
        }
    }
}

#[test]
fn html_text_extraction_includes_visible_appearances() {
    let (mut shell, fs) = safe_bash_rust::Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        include_bytes!("fixtures/pdf-annotation-text/page-plus-widget.pdf"),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("pdftohtml -xml -stdout /input.pdf").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    for token in ["PAGE_TEXT", "AP_TEXT"] {
        assert_eq!(result.stdout.matches(token).count(), 1, "{}", result.stdout);
    }
    assert!(!result.stdout.contains("VALUE_ONLY") && !result.stdout.contains("COMMENT_ONLY"));
}

#[test]
fn generated_fields_and_captions_use_painted_text_geometry_and_color() {
    for annotation in [
        "/FT /Tx /V (AP_TEXT) /DA (/Helv 12 Tf 1 0 0 rg)",
        "/FT /Btn /Ff 65536 /MK << /CA (AP_TEXT) >> /DA (/Helv 12 Tf 1 0 0 rg)",
    ] {
        let pdf = document("/MediaBox [0 0 200 140]", "", annotation, "", "");
        for mode in ["", "-raw", "-bbox"] {
            assert_eq!(
                extract(&pdf, mode).matches("AP_TEXT").count(),
                1,
                "{annotation}/{mode}"
            );
        }
        let (mut shell, fs) = safe_bash_rust::Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            &pdf,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("pdftohtml -xml -stdout /input.pdf").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(
            result.stdout.contains("color=\"#ff0000\""),
            "{}",
            result.stdout
        );
        assert_eq!(result.stdout.matches("AP_TEXT").count(), 1);
    }
    for (rotation, matrix, baseline) in [
        (0, "1 0 0 1 20 20", 16.4),
        (90, "0 1 -1 0 180 20", 76.4),
        (180, "-1 0 0 -1 180 60", 16.4),
        (270, "0 -1 1 0 20 60", 76.4),
    ] {
        let page = "/MediaBox [0 0 200 140] /Rotate 90";
        let field = document(
            page,
            "",
            &format!("/FT /Tx /V (AP_TEXT) /DA (/Helv 12 Tf 0 g) /MK << /R {rotation} >>"),
            "",
            "",
        );
        let painted = document(
            page,
            &format!("q {matrix} cm BT /F1 12 Tf 1 {baseline} Td (AP_TEXT) Tj ET Q"),
            "/F 2",
            "",
            "",
        );
        assert_eq!(
            extract(&field, "-bbox"),
            extract(&painted, "-bbox"),
            "widget rotation={rotation}"
        );
    }
}
