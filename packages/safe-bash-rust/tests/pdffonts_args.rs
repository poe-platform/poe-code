use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{cell::Cell, fmt::Write, rc::Rc, sync::Arc};

#[test]
fn invalid_arguments_fail_before_reading_input() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let mut cases = vec![
        String::new(),
        "''".into(),
        "-not-an-option missing.pdf".into(),
        "missing.pdf -not-an-option".into(),
        "missing.pdf missing.pdf".into(),
        "- missing.pdf".into(),
        "- -".into(),
        "- -not-an-option".into(),
    ];
    for flag in ["-f", "-l", "-upw", "-opw"] {
        cases.push(format!("missing.pdf {flag}"));
        cases.push(format!("- {flag}"));
    }
    for flag in ["-f", "-l"] {
        for value in [
            "1.5", "x", "1x", "", "+", "-", " 1", "1 ", "0x1", "1e2", "+-1", "١",
        ] {
            for file in ["missing.pdf", "-"] {
                cases.push(format!("{flag} '{value}' {file}"));
            }
        }
    }
    for args in cases {
        let command = format!("pdffonts {args}");
        let result = shell.exec(&command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (99, "", "Usage: pdffonts [options] <PDF-file>\n"),
            "{command}"
        );
        let reads = Rc::new(Cell::new(0));
        let observed = reads.clone();
        let result = shell
            .exec_with_stream(
                &command,
                std::iter::from_fn(move || {
                    observed.set(observed.get() + 1);
                    Some(Err("unexpected stdin read".into()))
                }),
            )
            .unwrap();
        assert_eq!(reads.get(), 0, "{command}");
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (99, "", "Usage: pdffonts [options] <PDF-file>\n"),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn help_and_version_leave_stdin_unread() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for flag in ["-h", "-help", "--help", "-?", "-v", "--version"] {
        let result = shell
            .exec_with_stream(
                &format!("pdffonts {flag}"),
                std::iter::from_fn(|| {
                    panic!("help/version must not consume stdin");
                }),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(result.stderr.is_empty());
        assert!(
            result
                .stdout
                .starts_with(if matches!(flag, "-v" | "--version") {
                    "pdffonts version "
                } else {
                    "Usage: pdffonts "
                })
        );
    }
}

#[test]
fn valid_ranges_and_substitutions_work_with_file_and_explicit_stdin() {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 40 80] >>",
        "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F2 6 0 R >> >> >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
    ];
    let mut pdf = "%PDF-1.4\n".to_string();
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 7\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    let fs = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/in.pdf",
        pdf.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (flags, helvetica, courier) in [
        ("", true, true),
        ("-f 2 -l 2", false, true),
        ("-f +01 -l 1", true, false),
        ("-f -1 -l -1", true, true),
        ("-f 0 -l 0", true, true),
        ("-subst -f 2", false, true),
        ("-loc -l 1", true, false),
        ("-locPS -l 1", true, false),
        ("-upw '' -opw password", true, true),
    ] {
        let result = shell
            .exec_with_stream(
                &format!("pdffonts in.pdf {flags}"),
                std::iter::from_fn(|| {
                    panic!("a named PDF must not consume stdin");
                }),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{flags}: {}", result.stderr);
        assert!(result.stderr.is_empty());
        assert_eq!(result.stdout.contains("Helvetica"), helvetica, "{flags}");
        assert_eq!(result.stdout.contains("Courier"), courier, "{flags}");
        assert_eq!(
            result.stdout.contains("substitute font"),
            flags.contains("-subst")
        );
        let streamed = shell
            .exec_with_stream(
                &format!("pdffonts {flags} -"),
                pdf.as_bytes()
                    .chunks(17)
                    .map(|chunk| Ok(chunk.to_vec()))
                    .collect::<Vec<_>>()
                    .into_iter(),
            )
            .unwrap();
        assert_eq!(
            (streamed.exit_code, streamed.stdout, streamed.stderr),
            (result.exit_code, result.stdout, result.stderr),
            "{flags}"
        );
    }
}
