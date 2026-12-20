use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn invoice(flags: &str) -> Vec<u8> {
    let page = "BT /F1 10 Tf 134 145 Td (Total 125.00) Tj ET\n";
    let stamp = "BT /F1 18 Tf 12 22 Td (VOID) Tj ET\n";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 180] /Resources << /Font << /F1 7 0 R >> >> /Annots [4 0 R] /Contents 6 0 R >>".to_owned(),
        format!("<< /Type /Annot /Subtype /Stamp /Rect [28 35 128 105] /AP << /N 5 0 R >> {flags} >>"),
        format!("<< /Type /XObject /Subtype /Form /BBox [0 0 100 70] /Resources << /Font << /F1 7 0 R >> >> /Length {} >>\nstream\n{stamp}endstream", stamp.len()),
        format!("<< /Length {} >>\nstream\n{page}endstream", page.len()),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_owned(),
        "4".to_owned(),
    ];
    let mut pdf = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 9\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer << /Size 9 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn flattening_respects_annotation_flags_including_the_default_zero() {
    for (flags, visible) in [
        ("", [false, true, true]),
        ("/F 0", [false, true, true]),
        ("/F 1", [false, false, false]),
        ("/F 2", [false, false, false]),
        ("/F 3", [false, false, false]),
        ("/F 4", [true, true, true]),
        ("/F 8 0 R", [true, true, true]),
        ("/F 32", [false, false, true]),
        ("/F 36", [true, false, true]),
        ("/F 5", [false, false, false]),
        ("/F 6", [false, false, false]),
    ] {
        for (mode, visible) in ["print", "screen", "all"].into_iter().zip(visible) {
            let input = invoice(flags);
            let fs = Arc::new(MemoryVfs::new());
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/invoice.pdf",
                &input,
                &Default::default(),
            ))
            .unwrap();
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let command = format!("qpdf invoice.pdf --flatten-annotations={mode} out.pdf");
            let result = shell.exec(&command).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", ""),
                "{command} {flags}"
            );
            let text = shell.exec("pdftotext -layout -nopgbrk out.pdf -").unwrap();
            assert_eq!((text.exit_code, text.stderr.as_str()), (0, ""));
            let words = text.stdout.split_whitespace().collect::<Vec<_>>();
            assert_eq!(
                words,
                if visible {
                    vec!["Total", "125.00", "VOID"]
                } else {
                    vec!["Total", "125.00"]
                },
                "{mode} {flags}"
            );
            let report = shell.exec("qpdf out.pdf --json --json-key=qpdf").unwrap();
            assert_eq!((report.exit_code, report.stderr.as_str()), (0, ""));
            assert!(!report.stdout.contains("/Annots"), "{mode} {flags}");
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/invoice.pdf",
                    &Default::default()
                ))
                .unwrap(),
                input
            );
        }
    }
}

#[test]
fn invalid_flattening_modes_preserve_input_and_destination() {
    for mode in ["prnit", ""] {
        let input = invoice("/F 4");
        let fs = Arc::new(MemoryVfs::new());
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), input.as_slice()),
            (b"/out.pdf".as_slice(), b"KEEP".as_slice()),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("qpdf in.pdf --flatten-annotations={mode} out.pdf"))
            .unwrap();
        assert_eq!(result.exit_code, 2, "mode={mode}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            "qpdf: --flatten-annotations must be given as --flatten-annotations={all,print,screen}\n"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}
