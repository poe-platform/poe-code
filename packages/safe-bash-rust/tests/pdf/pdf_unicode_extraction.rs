use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    let sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (sh, fs)
}

#[test]
fn portable_search_document_preserves_symbols_and_emoticons() {
    let (mut sh, fs) = shell();
    let source = include_bytes!("../../../safe-bash/docs/PORTABLE_SEARCH.md");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/source.md",
        source,
        &Default::default(),
    ))
    .unwrap();
    let generated = sh
        .exec("pandoc -f gfm -t pdf /source.md -o /source.pdf")
        .unwrap();
    assert_eq!(generated.exit_code, 0, "{}", generated.stderr);
    let bytes = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/source.pdf",
        &Default::default(),
    ))
    .unwrap();
    let objects = String::from_utf8_lossy(&bytes);
    assert!(objects.contains("<26BD>"), "soccer ToUnicode mapping");
    assert!(
        objects.contains("<D83DDE00>"),
        "supplementary UTF-16 mapping"
    );
    for mode in ["", "-raw", "-layout", "-bbox", "-bbox-layout", "-tsv"] {
        let result = sh.exec(&format!("pdftotext {mode} /source.pdf -")).unwrap();
        assert_eq!(result.exit_code, 0, "{mode}: {}", result.stderr);
        assert!(result.stdout.contains('⚽'), "{mode}: missing soccer ball");
        assert!(
            result.stdout.contains("é😀"),
            "{mode}: missing source emoticon"
        );
        assert!(!result.stdout.contains('\0'), "{mode}: raw CID bytes");
        assert!(
            !result.stdout.contains('\u{fffd}'),
            "{mode}: replacement glyph"
        );
    }
}

#[test]
fn native_generated_pdf_roundtrips_unicode_through_all_pdftotext_modes() {
    let (mut sh, fs) = shell();
    // Expected text/order independently checked against PDFium on this writer.
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/source.md",
        "# Café Łódź\n\nZażółć gęślą jaźń.\n\n**Ωμέγα** and _Жук_.\n".as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let generated = sh
        .exec("pandoc -f markdown -t pdf /source.md -o /source.pdf")
        .unwrap();
    assert_eq!(generated.exit_code, 0, "{}", generated.stderr);
    for mode in ["", "-raw", "-layout", "-bbox", "-bbox-layout", "-tsv"] {
        let result = sh.exec(&format!("pdftotext {mode} /source.pdf -")).unwrap();
        assert_eq!(result.exit_code, 0, "{mode}: {}", result.stderr);
        assert!(
            !result.stdout.contains('\0'),
            "{mode}: raw CID bytes escaped"
        );
        let mut cursor = 0;
        for word in [
            "Café",
            "Łódź",
            "Zażółć",
            "gęślą",
            "jaźń.",
            "Ωμέγα",
            "and",
            "Жук",
        ] {
            let at = result.stdout[cursor..].find(word).unwrap_or_else(|| {
                panic!("{mode}: missing/out-of-order {word}: {:?}", result.stdout)
            });
            cursor += at + word.len();
        }
    }
}

#[test]
fn malformed_or_unsupported_composite_maps_fail_without_publishing_raw_codes() {
    let (mut sh, fs) = shell();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/source.md",
        b"A B\n",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        sh.exec("pandoc -t pdf /source.md -o /source.pdf")
            .unwrap()
            .exit_code,
        0
    );
    let original = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/source.pdf",
        &Default::default(),
    ))
    .unwrap();
    for (from, to) in [
        (b"<0041>".as_slice(), b"<D800>".as_slice()),
        (b"<0041>".as_slice(), b"<DC00>".as_slice()),
        (b"/Identity-H".as_slice(), b"/Identity-V".as_slice()),
        (b"/ToUnicode".as_slice(), b"/NoUnicode".as_slice()),
        (b"endbfchar".as_slice(), b"badbfchar".as_slice()),
    ] {
        let mut bytes = original.clone();
        let at = bytes.windows(from.len()).position(|s| s == from).unwrap();
        bytes[at..at + from.len()].copy_from_slice(to);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/bad.pdf",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        for mode in ["", "-raw", "-layout", "-bbox", "-tsv"] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out.txt",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let result = sh
                .exec(&format!("pdftotext {mode} /bad.pdf /out.txt"))
                .unwrap();
            assert_ne!(
                result.exit_code,
                0,
                "{mode} accepted {:?}",
                String::from_utf8_lossy(to)
            );
            assert!(result.stdout.is_empty());
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.txt", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
        }
    }
}

fn stream(bytes: &[u8]) -> Vec<u8> {
    [
        format!("<< /Length {} >>\nstream\n", bytes.len()).as_bytes(),
        bytes,
        b"\nendstream",
    ]
    .concat()
}
fn composite_pdf(mapping: &str) -> Vec<u8> {
    let cmap = format!(
        "begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange {mapping} endcmap"
    );
    let objects=vec![
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] /MediaBox [0 0 200 200] >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>".to_vec(),
        stream(b"BT /F1 12 Tf 1 0 0 1 20 150 Tm <00010100FFFF> Tj ET"),
        b"<< /Type /Font /Subtype /Type0 /BaseFont /LiberationSans /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 8 0 R >>".to_vec(),
        b"<< /Type /Font /Subtype /CIDFontType2 /BaseFont /LiberationSans /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 7 0 R /DW 600 /CIDToGIDMap /Identity >>".to_vec(),
        b"<< /Type /FontDescriptor /FontName /LiberationSans /Flags 32 /FontBBox [-100 -200 1000 1000] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 9 0 R >>".to_vec(),
        stream(cmap.as_bytes()),
        stream(include_bytes!("../../../pdf-ast-rust/src/fonts/LiberationSans-Regular.ttf")),
    ];
    classic_pdf(&objects)
}

fn classic_pdf(objects: &[Vec<u8>]) -> Vec<u8> {
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offsets = Vec::new();
    for (i, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend(format!("{} 0 obj\n", i + 1).bytes());
        pdf.extend(body);
        pdf.extend(b"\nendobj\n");
    }
    let xref = pdf.len();
    pdf.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).bytes());
    for offset in offsets {
        pdf.extend(format!("{offset:010} 00000 n \n").bytes());
    }
    pdf.extend(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            objects.len() + 1
        )
        .bytes(),
    );
    pdf
}

#[test]
fn bfchar_sequences_and_surrogates_reach_plain_and_spatial_output() {
    let (mut sh, fs) = shell();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        &composite_pdf("3 beginbfchar <0001> <00660069> <0100> <D83DDE00> <FFFF> <03A9> endbfchar"),
        &Default::default(),
    ))
    .unwrap();
    for mode in ["", "-raw", "-layout", "-bbox", "-tsv"] {
        let result = sh.exec(&format!("pdftotext {mode} /input.pdf -")).unwrap();
        assert_eq!(result.exit_code, 0, "{mode}: {}", result.stderr);
        assert!(
            result.stdout.contains("fi😀Ω"),
            "{mode}: {:?}",
            result.stdout
        );
    }
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        &composite_pdf("2 beginbfchar <0001> <0041> <0100> <0042> endbfchar"),
        &Default::default(),
    ))
    .unwrap();
    for mode in ["", "-raw", "-layout", "-bbox", "-tsv"] {
        let result = sh.exec(&format!("pdftotext {mode} /input.pdf -")).unwrap();
        assert_ne!(result.exit_code, 0, "{mode}: missing CID was guessed");
        assert!(result.stdout.is_empty());
    }
}

#[test]
fn unicode_mapping_changes_extraction_without_changing_raster_glyph_ids() {
    let (mut sh, fs) = shell();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/source.md",
        b"A\n",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(
        sh.exec("pandoc -t pdf /source.md -o /one.pdf")
            .unwrap()
            .exit_code,
        0
    );
    let mut bytes =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/one.pdf", &Default::default())).unwrap();
    let at = bytes.windows(6).position(|v| v == b"<0041>").unwrap();
    bytes[at..at + 6].copy_from_slice(b"<0042>");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/two.pdf",
        &bytes,
        &Default::default(),
    ))
    .unwrap();
    for name in ["one", "two"] {
        let result = sh
            .exec(&format!("pdftoppm -scale-to 80 -png /{name}.pdf /{name}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/one-1.png",
            &Default::default()
        ))
        .unwrap(),
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/two-1.png",
            &Default::default()
        ))
        .unwrap()
    );
    assert_eq!(sh.exec("pdftotext /one.pdf -").unwrap().stdout.trim(), "A");
    assert_eq!(sh.exec("pdftotext /two.pdf -").unwrap().stdout.trim(), "B");
}

#[test]
fn supported_simple_fonts_keep_unicode_and_layout_line_breaks() {
    let (mut sh, fs) = shell();
    let bytes=classic_pdf(&[
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] /MediaBox [0 0 200 200] >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>".to_vec(),
        stream(b"BT /F1 12 Tf 1 0 0 1 20 150 Tm (legacy-) Tj 0 -12 Td (word) Tj 0 -12 Td (Caf\\351) Tj ET"),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".to_vec(),
    ]);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/simple.pdf",
        &bytes,
        &Default::default(),
    ))
    .unwrap();
    for mode in ["", "-raw", "-layout", "-bbox", "-tsv"] {
        let result = sh.exec(&format!("pdftotext {mode} /simple.pdf -")).unwrap();
        assert_eq!(result.exit_code, 0, "{mode}: {}", result.stderr);
        assert!(
            result.stdout.contains("Café"),
            "{mode}: {:?}",
            result.stdout
        );
        if matches!(mode, "-raw" | "-layout") {
            assert!(
                result.stdout.contains("legacy-\nword"),
                "{mode}: {:?}",
                result.stdout
            );
        }
    }
}

#[test]
fn expanded_unicode_obeys_output_limits_before_publication() {
    let (mut sh, fs) = shell();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        &composite_pdf("3 beginbfchar <0001> <00660069> <0100> <D83DDE00> <FFFF> <03A9> endbfchar"),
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
    sh.set_limits(safe_bash_rust::ShellLimits {
        max_output_bytes: 8,
        ..Default::default()
    });
    let result = sh.exec("pdftotext /input.pdf /out.txt");
    assert!(result.is_err() || result.unwrap().exit_code != 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.txt", &Default::default())).unwrap(),
        b"KEEP"
    );
}

#[test]
fn shared_fonts_are_admitted_once_across_a_long_generated_pdf() {
    let (mut sh, fs) = shell();
    // This 420-paragraph fixture retains text geometry across the PDF operation.
    // Keep it within a finite budget now that extraction uses the caller's scope.
    sh.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 128 * 1024 * 1024,
        ..Default::default()
    });
    let source = (0..420)
        .map(|i| {
            format!(
                "Paragraph {i}. **Bold** and *italic* and ***both*** and `code`. Plain text.\n\n"
            )
        })
        .collect::<String>();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/source.md",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = sh
        .exec("pandoc -f markdown -t pdf /source.md -o /long.pdf")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let pdf = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/long.pdf",
        &Default::default(),
    ))
    .unwrap();
    assert!(pdf.windows(12).filter(|s| *s == b"/Type /Page ").count() >= 12);
    for mode in ["", "-raw", "-layout", "-bbox", "-tsv"] {
        let result = sh.exec(&format!("pdftotext {mode} /long.pdf -")).unwrap();
        assert_eq!(result.exit_code, 0, "{mode}: {}", result.stderr);
        assert_eq!(result.stdout.matches("Paragraph").count(), 420, "{mode}");
        assert!(result.stdout.contains("419."), "{mode}: lost the last page");
    }
    for (flags, prefix) in [("-f 1 -l 12", "all"), ("-f 12 -l 12", "last")] {
        let result = sh
            .exec(&format!(
                "pdftoppm {flags} -scale-to 40 -png /long.pdf /{prefix}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/all-12.png",
            &Default::default()
        ))
        .unwrap(),
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/last-12.png",
            &Default::default()
        ))
        .unwrap(),
        "font reuse changed rendering after previous pages"
    );
}

#[test]
fn default_four_column_reading_order_matches_the_public_javascript_reader() {
    let (mut sh, fs) = shell();
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/source.md", b"| Case | Family | Light | Dark |\n| --- | --- | --- | --- |\n| diagram-003-flowchart | flowchart | Approved | Approved |\n| diagram-004-flowchart | flowchart | Approved | Approved |\n", &Default::default())).unwrap();
    assert_eq!(
        sh.exec("pandoc -f gfm -t pdf /source.md -o /table.pdf")
            .unwrap()
            .exit_code,
        0
    );
    let expected = "Case\n\nFamily\n\nLight\n\nDark\n\ndiagram-003-flowchart\n\nflowchart\n\nApproved\n\nApproved\n\ndiagram-004-flowchart\n\nflowchart\n\nApproved\n\nApproved\n\n\x0c";
    assert_eq!(sh.exec("pdftotext /table.pdf -").unwrap().stdout, expected);
}

#[test]
fn layout_preserves_table_columns_like_the_public_javascript_reader() {
    let (mut sh, fs) = shell();
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/source.md", b"| Name | Trigger | Description |\n| --- | --- | --- |\n| `github-pull-request-synchronized` | PR updated | Re-reviews the PR after new commits are pushed |\n", &Default::default())).unwrap();
    assert_eq!(
        sh.exec("pandoc -f gfm -t pdf /source.md -o /table.pdf")
            .unwrap()
            .exit_code,
        0
    );
    // Exact public extractPdfToTextBytes(bytes, ['-layout']) reference.
    let expected = "Name                            Trigger      Description\n\ngithub-pull-request-synchroni   PR updated   Re-reviews the PR after new\nzed                                          commits are pushed\n\x0c";
    let result = sh.exec("pdftotext -layout /table.pdf -").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, expected);
    let normal = sh.exec("pdftotext /table.pdf -").unwrap();
    assert_eq!(
        normal.stdout,
        "Name\ngithub-pull-request-synchroni\nzed\n\nTrigger\nPR updated\n\nDescription\nRe-reviews the PR after new\ncommits are pushed\n\n\x0c"
    );
    assert_eq!(
        sh.exec("pdftotext -raw /table.pdf -").unwrap().stdout,
        "Name Trigger Description\ngithub-pull-request-synchroni\nzed\nPR updated Re-reviews the PR after new\ncommits are pushed\x0c"
    );
}

#[test]
fn macroman_simple_fonts_decode_ascii_accents_and_punctuation() {
    for embedded in [false, true] {
        for (encoding, content, expected) in [
            ("MacRomanEncoding", "test", "test\n"),
            ("MacRomanEncoding", r"Caf\216", "Café\n"),
            ("MacRomanEncoding", r"Caf\216 \322Quote\323", "Café “Quote”\n"),
            ("WinAnsiEncoding", r"Caf\351 \223Quote\224", "Café “Quote”\n"),
        ] {
            let (mut sh, fs) = shell();
            let font = if embedded {
                format!("<< /Type /Font /Subtype /TrueType /BaseFont /LiberationSans /Encoding /{encoding} /FontDescriptor 6 0 R >>")
            } else {
                format!("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /{encoding} >>")
            };
            let mut objects = vec![
                b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
                b"<< /Type /Pages /Count 1 /Kids [3 0 R] /MediaBox [0 0 200 200] >>".to_vec(),
                b"<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>".to_vec(),
                stream(format!("BT /F1 12 Tf 1 0 0 1 20 150 Tm ({content}) Tj ET").as_bytes()),
                font.into_bytes(),
            ];
            if embedded {
                objects.push(b"<< /Type /FontDescriptor /FontName /LiberationSans /Flags 32 /FontBBox [-100 -200 1000 1000] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 7 0 R >>".to_vec());
                objects.push(stream(include_bytes!("../../../pdf-ast-rust/src/fonts/LiberationSans-Regular.ttf")));
            }
            run_fuse_future(write_fuse_file(&fs.fuse(), b"/input.pdf", &classic_pdf(&objects), &Default::default())).unwrap();
            for mode in ["", "-raw", "-layout"] {
                let result = sh.exec(&format!("pdftotext {mode} -nopgbrk /input.pdf /out.txt")).unwrap();
                assert_eq!(result.exit_code, 0, "{encoding}, embedded={embedded}, {mode}: {}", result.stderr);
                let output = run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.txt", &Default::default())).unwrap();
                let expected = match mode {
                    "" => format!("{expected}\n"),
                    "-raw" => expected.strip_suffix('\n').unwrap().to_string(),
                    _ => expected.to_string(),
                };
                assert_eq!(output, expected.as_bytes(), "{encoding}, embedded={embedded}, {mode}");
            }
        }
    }
}

fn type3_notdef_pdf(mapped: bool, code: u8, width: u16) -> Vec<u8> {
    let mapping = if mapped {
        format!("3 beginbfchar <01> <0041> <03> <0042> <{code:02X}> <005A> endbfchar")
    } else {
        "2 beginbfchar <01> <0041> <03> <0042> endbfchar".into()
    };
    let widths = (0..=65)
        .map(|n| match n {
            1 | 3 => "600".into(),
            n if n == code => width.to_string(),
            _ => "0".into(),
        })
        .collect::<Vec<_>>()
        .join(" ");
    classic_pdf(&[
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] /MediaBox [0 0 200 100] >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>".to_vec(),
        stream(format!("BT /F1 20 Tf 20 40 Td <01{code:02X}03> Tj ET").as_bytes()),
        format!("<< /Type /Font /Subtype /Type3 /FontBBox [0 0 600 700] /FontMatrix [.001 0 0 .001 0 0] /CharProcs << /a 7 0 R /b 7 0 R /.notdef 8 0 R >> /Encoding << /Differences [0 /.notdef /a /.notdef /b 65 /.notdef] >> /FirstChar 0 /LastChar 65 /Widths [{widths}] /ToUnicode 6 0 R >>").into_bytes(),
        stream(format!("begincmap 1 begincodespacerange <00> <FF> endcodespacerange {mapping} endcmap").as_bytes()),
        stream(b"600 0 0 0 600 700 d1 40 40 500 600 re f"),
        stream(format!("{width} 0 d0").as_bytes()),
    ])
}

#[test]
fn type3_notdef_is_omitted_but_explicit_unicode_wins() {
    for (mapped, code, expected) in [
        (false, 0, "AB"),
        (false, 65, "AB"),
        (true, 0, "AZB"),
        (true, 2, "AZB"),
    ] {
        let (mut sh, fs) = shell();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            &type3_notdef_pdf(mapped, code, 0),
            &Default::default(),
        ))
        .unwrap();
        for mode in ["", "-layout", "-raw", "-bbox", "-bbox-layout"] {
            let result = sh.exec(&format!("pdftotext {mode} /input.pdf -")).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert!(!result.stdout.contains('\0'), "{mode}: {:?}", result.stdout);
            if mode.starts_with("-bbox") {
                office_package_rust::xml::parse(
                    result.stdout.split_once('>').unwrap().1,
                    None,
                    None,
                )
                .unwrap();
                assert!(
                    result.stdout.contains(&format!(">{expected}</word>")),
                    "{mode}: {}",
                    result.stdout
                );
            } else {
                assert_eq!(result.stdout.trim(), expected, "{mode}");
            }
        }
    }
}

#[test]
fn type3_notdef_keeps_advance_and_real_fixture_has_no_nul() {
    let (mut sh, fs) = shell();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        &type3_notdef_pdf(false, 0, 600),
        &Default::default(),
    ))
    .unwrap();
    let result = sh.exec("pdftotext -bbox /input.pdf -").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(
        result.stdout.contains("xMax=\"56.000000\""),
        "{}",
        result.stdout
    );
    assert!(!result.stdout.contains('\0'));
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        include_bytes!("../../../pdf-ast/src/fixtures/pdfjs-issue14953.pdf"),
        &Default::default(),
    ))
    .unwrap();
    for mode in ["", "-layout", "-raw", "-bbox", "-bbox-layout"] {
        let result = sh.exec(&format!("pdftotext {mode} /input.pdf -")).unwrap();
        assert_eq!(result.exit_code, 0, "{mode}: {}", result.stderr);
        assert!(!result.stdout.contains('\0'), "{mode}: {:?}", result.stdout);
        assert!(!result.stdout.trim().is_empty());
        if mode.starts_with("-bbox") {
            office_package_rust::xml::parse(result.stdout.split_once('>').unwrap().1, None, None)
                .unwrap();
        }
    }
}

#[test]
fn type3_notdef_budget_errors_preserve_output_and_allow_retry() {
    let (mut sh, fs) = shell();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        &type3_notdef_pdf(false, 0, 0),
        &Default::default(),
    ))
    .unwrap();
    for limits in [
        safe_bash_rust::ShellLimits {
            max_memory_bytes: 0,
            ..Default::default()
        },
        safe_bash_rust::ShellLimits {
            max_output_bytes: 1,
            ..Default::default()
        },
    ] {
        for mode in ["", "-layout", "-raw", "-bbox"] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out.txt",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            sh.set_limits(limits.clone());
            let result = sh.exec(&format!("pdftotext {mode} /input.pdf /out.txt"));
            assert!(
                !matches!(&result, Ok(r) if r.exit_code == 0),
                "{mode}, {limits:?}: {result:?}"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.txt", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
            sh.set_limits(Default::default());
            let result = sh.exec("pdftotext /input.pdf -").unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(result.stdout.trim(), "AB");
        }
    }
}

#[test]
fn partial_simple_font_unicode_maps_preserve_base_encoding_and_explicit_labels() {
    for encoding in ["", "/Encoding /StandardEncoding", "/Encoding /WinAnsiEncoding"] {
        let bytes = classic_pdf(&[
            b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
            b"<< /Type /Pages /Count 1 /Kids [3 0 R] /MediaBox [0 0 200 200] >>".to_vec(),
            b"<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>".to_vec(),
            stream(b"BT /F1 12 Tf 20 80 Td (hyphen-) Tj 0 -15 Td (ation) Tj ET"),
            format!("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica {encoding} /ToUnicode 6 0 R >>").into_bytes(),
            stream(b"begincmap 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <2D> <00AD> endbfchar endcmap"),
        ]);
        let (mut sh, fs) = shell();
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.pdf", &bytes, &Default::default())).unwrap();
        // The published Poppler reference preserves the explicit soft-hyphen
        // label while falling back to the simple font encoding for other bytes.
        for (mode, expected) in [("none", "hyphen\u{ad}\nation\n\n\x0c"),
            ("soft", "hyphenation\n\n\x0c"), ("all", "hyphenation\n\n\x0c")] {
            let result = sh.exec(&format!("pdftotext -remove-hyphens {mode} /in.pdf -")).unwrap();
            assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (0, expected, ""), "{encoding}: {mode}");
        }
    }
}
