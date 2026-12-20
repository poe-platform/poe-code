use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use std::fmt::Write;

fn form(stale: bool) -> Vec<u8> {
    let objects = [
        format!("<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /NeedAppearances {stale} /DA (/F1 12 Tf 0 g) /DR << /Font << /F1 6 0 R >> >> >> >>"),
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources <<>> /Annots [4 0 R 7 0 R] >>".into(),
        "<< /Type /Annot /Subtype /Widget /FT /Tx /T (text) /V (abc) /F 4 /Rect [10 10 100 35] /AP << /N 5 0 R >> >>".into(),
        "<< /Type /XObject /Subtype /Form /BBox [0 0 90 25] /Resources <<>> /Length 0 >>\nstream\nendstream".into(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
        "<< /Type /Annot /Subtype /Stamp /F 4 /Rect [110 10 190 35] /AP << /N 8 0 R >> >>".into(),
        { let paint = "BT /F1 12 Tf 0 10 Td (STAMP) Tj ET\n"; format!("<< /Type /XObject /Subtype /Form /BBox [0 0 80 25] /Resources << /Font << /F1 6 0 R >> >> /Length {} >>\nstream\n{paint}endstream", paint.len()) },
    ];
    let mut pdf = String::from("%PDF-1.4\n");
    let mut offsets = vec![];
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
fn stale_widgets_are_retained_and_generated_before_flattening() {
    for mode in ["all", "print", "screen"] {
        for (stale, generate) in [(true, false), (true, true), (false, false), (false, true)] {
            let (mut shell, fs) = Shell::with_memory_fs();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.pdf",
                &form(stale),
                &Default::default(),
            ))
            .unwrap();
            let generation = if generate {
                "--generate-appearances"
            } else {
                ""
            };
            let result = shell
                .exec(&format!(
                    "qpdf /in.pdf {generation} --flatten-annotations={mode} /out.pdf"
                ))
                .unwrap();
            let retained = stale && !generate;
            assert_eq!(
                result.exit_code,
                if retained { 3 } else { 0 },
                "{mode}/{stale}/{generate}: {}",
                result.stderr
            );
            assert_eq!(
                result.stderr.contains("form fields will not be flattened"),
                retained,
                "{}",
                result.stderr
            );
            let report = shell.exec("qpdf /out.pdf --json --json-key=qpdf").unwrap();
            assert_eq!(report.exit_code, 0, "{}", report.stderr);
            assert_eq!(
                report.stdout.contains("/Annots"),
                retained,
                "{}",
                report.stdout
            );
            let text = shell.exec("pdftotext /out.pdf -").unwrap();
            assert_eq!(text.exit_code, 0, "{}", text.stderr);
            assert!(text.stdout.contains("STAMP"), "{}", text.stdout);
            assert_eq!(
                text.stdout.contains("abc"),
                stale && generate,
                "{}",
                text.stdout
            );
        }
    }
}

#[test]
fn stale_warning_options_and_failed_output_are_preserved() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = form(true);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        &input,
        &Default::default(),
    ))
    .unwrap();
    for (options, code, warning) in [
        ("--warning-exit-0", 0, true),
        ("--no-warn", 3, false),
        ("--no-warn --warning-exit-0", 0, false),
    ] {
        let result = shell
            .exec(&format!(
                "qpdf /in.pdf --flatten-annotations=all {options} /out.pdf"
            ))
            .unwrap();
        assert_eq!(result.exit_code, code, "{}", result.stderr);
        assert_eq!(!result.stderr.is_empty(), warning);
    }
    for generation in [false, true] {
        for memory in [0, 16 * 1024 * 1024] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out.pdf",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_memory_bytes: memory,
                    ..Default::default()
                },
                None,
            );
            let mut args = vec![
                "/in.pdf".to_owned(),
                "--flatten-annotations=all".to_owned(),
                "/out.pdf".to_owned(),
            ];
            if generation {
                args.push("--generate-appearances".to_owned());
                args.push("--remove-acroform".to_owned());
            }
            let result = try_run_archive_command(
                "qpdf",
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_eq!(
                result.exit_code,
                if memory == 0 {
                    2
                } else if generation {
                    0
                } else {
                    3
                },
                "{}",
                result.stderr
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            if memory == 0 {
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                        .unwrap(),
                    b"KEEP"
                );
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
        }
    }
}

#[test]
fn appearance_generation_precedes_catalog_form_removal() {
    // QPDF 12.4.3 keeps widgets and values; only the catalog entry is removed.
    for options in [
        "--generate-appearances",
        "--remove-acroform",
        "--generate-appearances --remove-acroform",
        "--remove-acroform --generate-appearances",
        "--generate-appearances --remove-acroform --flatten-annotations=all",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let input = form(true);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!(
                "qpdf /in.pdf {options} --stream-data=uncompress /out.pdf"
            ))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{options}"
        );
        let output =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap();
        let text = String::from_utf8_lossy(&output);
        let flatten = options.contains("--flatten-annotations");
        assert_eq!(
            text.contains("/AcroForm"),
            !options.contains("--remove-acroform"),
            "{options}: {text}"
        );
        assert_eq!(text.contains("/Widget"), !flatten, "{options}: {text}");
        if !flatten {
            assert!(text.contains("(abc)"), "{text}");
            assert!(
                text.split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .contains("[ 10 10 100 35 ]"),
                "{text}"
            );
        }
        assert_eq!(
            text.contains("(abc) Tj"),
            options.contains("--generate-appearances"),
            "{options}: {text}"
        );
        assert!(text.contains("(STAMP) Tj"), "{text}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
    }
}
