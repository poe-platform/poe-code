use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const CASES: &[(&str, &[u8], &str, &str)] = &[
    (
        "UniKS-UTF16-H",
        include_bytes!("fixtures/pdf-cjk-cmaps/korean-utf16-minimal.pdf"),
        "한국어 테스트 KR-907 25000 KRW",
        "CONTROL-ASCII-901",
    ),
    (
        "UniKS-UCS2-H",
        include_bytes!("fixtures/pdf-cjk-cmaps/korean-ucs2-control.pdf"),
        "한국어 테스트 KR-907 25000 KRW",
        "CONTROL-ASCII-901",
    ),
    (
        "UniCNS-UTF16-H",
        include_bytes!("fixtures/pdf-cjk-cmaps/traditional-chinese-utf16.pdf"),
        "繁體中文 台灣 TW-208 100元",
        "CONTROL-ASCII-902",
    ),
    (
        "UniGB-UTF16-H",
        include_bytes!("fixtures/pdf-cjk-cmaps/traditional-chinese-gb-control.pdf"),
        "繁體中文 台灣 TW-208 100元",
        "CONTROL-ASCII-902",
    ),
];

#[test]
fn predefined_horizontal_cmaps_extract_recorded_text_and_html() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for &(name, pdf, line, control) in CASES {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            pdf,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.txt",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("pdftotext -nopgbrk /input.pdf /out.txt")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{name}: {}", result.stderr);
        assert!(result.stdout.is_empty());
        assert!(result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
        let output =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.txt", &Default::default())).unwrap();
        assert_eq!(
            output,
            format!("{line}\n\n{control}\n\n").as_bytes(),
            "{name}"
        );
        for command in [
            "pdftotext -bbox /input.pdf -",
            "pdftohtml -xml -zoom 1 -stdout /input.pdf",
            "pdftohtml -i -s -noframes -stdout /input.pdf",
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, 0, "{name} {command}: {}", result.stderr);
            for word in line.split_whitespace().chain([control]) {
                assert!(
                    result.stdout.contains(word),
                    "{name} {command}: missing {word}: {}",
                    result.stdout
                );
            }
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/input.pdf",
                &Default::default()
            ))
            .unwrap(),
            pdf
        );
    }
}

#[test]
fn unsupported_cmaps_preserve_input_and_destination() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for &(name, original, _, _) in CASES {
        for suffix in ["V", "X"] {
            let mut pdf = original.to_vec();
            let at = pdf
                .windows(name.len())
                .position(|v| v == name.as_bytes())
                .unwrap();
            pdf[at + name.len() - 1] = suffix.as_bytes()[0];
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.pdf",
                &pdf,
                &Default::default(),
            ))
            .unwrap();
            for command in [
                "pdftotext -nopgbrk /input.pdf /out.txt",
                "pdftotext -bbox /input.pdf /out.txt",
            ] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/out.txt",
                    b"KEEP",
                    &Default::default(),
                ))
                .unwrap();
                let result = shell.exec(command).unwrap();
                assert_ne!(result.exit_code, 0, "{name}/{suffix}: {command}");
                assert!(result.stdout.is_empty());
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.txt", &Default::default()))
                        .unwrap(),
                    b"KEEP"
                );
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/input.pdf",
                        &Default::default()
                    ))
                    .unwrap(),
                    pdf
                );
            }
        }
    }
}

#[test]
fn caller_limits_and_cancellation_preserve_files_and_release_memory() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let fs = MemoryVfs::new();
    let pdf = CASES[0].1;
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        pdf,
        &Default::default(),
    ))
    .unwrap();
    for (input, output, memory, cancelled) in [
        (8, usize::MAX, usize::MAX, false),
        (usize::MAX, 8, usize::MAX, false),
        (usize::MAX, usize::MAX, 8, false),
        (usize::MAX, usize::MAX, usize::MAX, true),
        (usize::MAX, usize::MAX, usize::MAX, false),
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
        let result = try_run_archive_command(
            "pdftotext",
            &["-nopgbrk".into(), "/input.pdf".into(), "/out.txt".into()],
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        let success =
            !cancelled && input == usize::MAX && output == usize::MAX && memory == usize::MAX;
        assert_eq!(
            result.exit_code == 0,
            success,
            "{input}/{output}/{memory}/{cancelled}: {result:?}"
        );
        let actual =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.txt", &Default::default())).unwrap();
        if !success {
            assert_eq!(actual, b"KEEP");
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/input.pdf",
                &Default::default()
            ))
            .unwrap(),
            pdf
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}

fn mapped_pdf(encoding: &str, codes: &str, widths: &str, to_unicode: &str) -> Vec<u8> {
    let content = format!("BT /F1 20 Tf 20 100 Td <{codes}> Tj ET");
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>".into(),
        format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
        format!("<< /Type /Font /Subtype /Type0 /BaseFont /CJK /Encoding /{encoding} /DescendantFonts [6 0 R] {} >>", if to_unicode.is_empty() { "" } else { "/ToUnicode 8 0 R" }),
        format!("<< /Type /Font /Subtype /CIDFontType0 /BaseFont /CJK /CIDSystemInfo << /Registry (Adobe) /Ordering (CNS1) /Supplement 7 >> /FontDescriptor 7 0 R /DW 1000 /W [{widths}] >>"),
        "<< /Type /FontDescriptor /FontName /CJK /Ascent 1000 /Descent -200 >>".into(),
        format!("<< /Length {} >>\nstream\n{to_unicode}\nendstream", to_unicode.len()),
    ];
    let mut pdf = String::from("%PDF-1.7\n");
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let xref = pdf.len();
    pdf.push_str("xref\n0 9\n0000000000 65535 f \n");
    for offset in offsets {
        pdf.push_str(&format!("{offset:010} 00000 n \n"));
    }
    pdf.push_str(&format!(
        "trailer\n<< /Size 9 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    ));
    pdf.into_bytes()
}

#[test]
fn cmap_cids_select_widths_and_utf16_pairs_select_one_glyph() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (encoding, codes, widths, text) in [
        ("UniKS-UTF16-H", "0041AC00", "34 [250] 1086 1086 750", "A가"),
        ("UniKS-UCS2-H", "0041AC00", "34 [250] 1086 1086 750", "A가"),
        ("UniCNS-UTF16-H", "00414E2D", "34 [250] 661 661 750", "A中"),
        ("UniGB-UTF16-H", "00414E2D", "34 [250] 4559 4559 750", "A中"),
        (
            "UniCNS-UTF16-H",
            "0041D840DC21",
            "34 [250] 15861 15861 750",
            "A𠀡",
        ),
    ] {
        let pdf = mapped_pdf(encoding, codes, widths, "");
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            &pdf,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("pdftotext -bbox /input.pdf -").unwrap();
        assert_eq!(result.exit_code, 0, "{encoding}: {}", result.stderr);
        assert!(result.stdout.contains(&format!("xMin=\"20.000000\" yMin=\"80.000000\" xMax=\"40.000000\" yMax=\"104.000000\">{text}</word>")), "{encoding}: {}", result.stdout);
        let result = shell
            .exec("pdftohtml -xml -zoom 1 -stdout /input.pdf")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(
            result
                .stdout
                .contains("top=\"80\" left=\"20\" width=\"20\" height=\"24\""),
            "{}",
            result.stdout
        );
        assert!(result.stdout.contains(text), "{}", result.stdout);
    }
}

#[test]
fn malformed_unicode_and_missing_mappings_preserve_output() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (encoding, codes) in [
        ("UniKS-UTF16-H", "0041D800"),
        ("UniCNS-UTF16-H", "DC00"),
        ("UniCNS-UTF16-H", "D8000041"),
        ("UniCNS-UTF16-H", "004100"),
        ("UniKS-UCS2-H", "D840DC21"),
        ("UniKS-UTF16-H", "FFFF"),
    ] {
        let pdf = mapped_pdf(encoding, codes, "", "");
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            &pdf,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.txt",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("pdftotext /input.pdf /out.txt").unwrap();
        assert_ne!(result.exit_code, 0, "{encoding}: {codes}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.txt", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}

#[test]
fn explicit_tounicode_overrides_predefined_labels_without_changing_cid_widths() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let pdf = mapped_pdf(
        "UniCNS-UTF16-H",
        "00414E2D",
        "34 [250] 661 [750]",
        "begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfchar <0041> <0058> <4E2D> <0059> endbfchar endcmap",
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        &pdf,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("pdftotext -bbox /input.pdf -").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(
        result
            .stdout
            .contains("xMax=\"40.000000\" yMax=\"104.000000\">XY</word>"),
        "{}",
        result.stdout
    );
}
