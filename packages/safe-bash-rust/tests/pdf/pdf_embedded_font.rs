use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{MemoryVfs, commands::archive::try_run_archive_command};

const PDF: &[u8] = include_bytes!("../fixtures/embedded-font.pdf");

#[test]
fn embedded_simple_truetype_text_is_visible() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        PDF,
        &Default::default(),
    ))
    .unwrap();
    let args = ["-r", "72", "-singlefile", "/input.pdf", "/page"].map(str::to_owned);
    let result = try_run_archive_command(
        "pdftoppm",
        &args,
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
    )
    .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let ppm = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/page.ppm",
        &Default::default(),
    ))
    .unwrap();
    let pixels = &ppm[ppm.len() - 320 * 160 * 3..];
    let dark = (20..115)
        .flat_map(|y| (15..305).map(move |x| (y * 320 + x) * 3))
        .filter(|&i| pixels[i..i + 3].iter().all(|&c| c < 60))
        .count();
    assert!(dark > 1000, "only {dark} dark text pixels");
}

fn replace(bytes: &[u8], from: &[u8], to: &[u8]) -> Vec<u8> {
    assert_eq!(from.len(), to.len());
    let mut bytes = bytes.to_vec();
    let at = bytes.windows(from.len()).position(|w| w == from).unwrap();
    bytes[at..at + from.len()].copy_from_slice(to);
    bytes
}

#[test]
fn empty_embedded_glyphs_stay_blank_and_standard_fonts_still_render() {
    let blank = replace(
        &replace(PDF, b"Invoice 0123", b"            "),
        b"Text must survive",
        b"                 ",
    );
    let standard = replace(
        &replace(
            &replace(PDF, b"/FontDescriptor", b"/UnusedFontDesc"),
            b"/DejaVuSans",
            b"/Helvetica ",
        ),
        b"/TrueType",
        b"/Type1   ",
    );
    for (bytes, visible) in [(blank, false), (standard, true)] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        let args = ["-r", "72", "-singlefile", "/input.pdf", "/page"].map(str::to_owned);
        let result = try_run_archive_command(
            "pdftoppm",
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
        )
        .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let ppm = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/page.ppm",
            &Default::default(),
        ))
        .unwrap();
        let pixels = &ppm[ppm.len() - 320 * 160 * 3..];
        let dark = (20..115)
            .flat_map(|y| (15..305).map(move |x| (y * 320 + x) * 3))
            .filter(|&i| pixels[i..i + 3].iter().all(|&c| c < 60))
            .count();
        if visible {
            assert!(dark > 1000);
        } else {
            assert_eq!(dark, 0);
        }
    }
}

#[test]
fn invalid_or_unsupported_embedded_fonts_preserve_output() {
    for bytes in [
        replace(PDF, b"/FontFile2 6", b"/FontFile2 5"),
        replace(PDF, b"/WinAnsiEncoding", b"/MacRomanEncodin"),
        replace(PDF, b"/FontFile2", b"/FontFile3"),
        replace(PDF, b"/TrueType", b"/Type0   "),
        replace(PDF, b"/FontFile2 6 0 R", b"/FontFile2 9 0 R"),
    ] {
        for command in ["pdftoppm", "pdftocairo"] {
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.pdf",
                &bytes,
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/page.png",
                b"existing",
                &Default::default(),
            ))
            .unwrap();
            let args =
                ["-png", "-r", "72", "-singlefile", "/input.pdf", "/page"].map(str::to_owned);
            let result = try_run_archive_command(
                command,
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
            )
            .unwrap();
            assert_ne!(result.exit_code, 0, "{command} accepted invalid font");
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/page.png",
                    &Default::default()
                ))
                .unwrap(),
                b"existing"
            );
        }
    }
}

fn font_resources(count: usize, distinct: bool) -> Vec<u8> {
    let mut bytes = PDF.to_vec();
    let offset = bytes.len();
    let fonts = (0..count)
        .map(|i| format!("/F{i} {} 0 R ", if distinct { i + 8 } else { 4 }))
        .collect::<String>();
    bytes.extend_from_slice(format!("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 160] /Resources << /Font << {fonts} >> >> /Contents 5 0 R >>\nendobj\n").as_bytes());
    let mut offsets = vec![(3, offset)];
    if distinct {
        let start = PDF.windows(7).position(|w| w == b"4 0 obj").unwrap() + 7;
        let end = start
            + PDF[start..]
                .windows(6)
                .position(|w| w == b"endobj")
                .unwrap();
        for id in 8..8 + count {
            offsets.push((id, bytes.len()));
            bytes.extend_from_slice(format!("{id} 0 obj").as_bytes());
            bytes.extend_from_slice(&PDF[start..end]);
            bytes.extend_from_slice(b"endobj\n");
        }
    }
    let xref = bytes.len();
    bytes.extend_from_slice(b"xref\n");
    for (id, offset) in offsets {
        bytes.extend_from_slice(format!("{id} 1\n{offset:010} 00000 n \n").as_bytes());
    }
    let size = if distinct { 8 + count } else { 8 };
    bytes.extend_from_slice(
        format!("trailer\n<< /Size {size} /Root 1 0 R /Prev 380391 >>\nstartxref\n{xref}\n%%EOF\n")
            .as_bytes(),
    );
    bytes
}

#[test]
fn shared_font_aliases_reuse_bytes_but_distinct_fonts_obey_aggregate_budget() {
    for command in ["pdftoppm", "pdftocairo"] {
        let fs = MemoryVfs::new();
        let args = ["-png", "-r", "72", "-singlefile", "/input.pdf", "/page"].map(str::to_owned);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            PDF,
            &Default::default(),
        ))
        .unwrap();
        let result = try_run_archive_command(
            command,
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
        )
        .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        let expected = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/page.png",
            &Default::default(),
        ))
        .unwrap();

        // Thirty-two aliases share one retained font program, so neither the
        // image nor aggregate font bytes should change.
        // Two distinct objects also fit, proving their incremental resource
        // dictionaries are valid before testing aggregate exhaustion.
        for bytes in [font_resources(32, false), font_resources(2, true)] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.pdf",
                &bytes,
                &Default::default(),
            ))
            .unwrap();
            let result = try_run_archive_command(
                command,
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
            )
            .unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/page.png",
                    &Default::default()
                ))
                .unwrap(),
                expected
            );
        }

        // Separate font dictionaries retain separate decoded programs even
        // when they reference the same compressed stream.
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            &font_resources(32, true),
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/page.png",
            b"existing",
            &Default::default(),
        ))
        .unwrap();
        let result = try_run_archive_command(
            command,
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
        )
        .unwrap();
        assert_ne!(result.exit_code, 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/page.png",
                &Default::default()
            ))
            .unwrap(),
            b"existing"
        );
    }
}

#[test]
fn symbolic_macintosh_truetype_subsets_render_their_actual_glyphs() {
    // W3C accessibility fixture, unchanged:
    // https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf
    // SHA256 3df79d34abbca99308e79cb94461c1893582604d68329a41fd4bec1885e6adb4
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        include_bytes!("../fixtures/w3c-dummy.pdf"),
        &Default::default(),
    ))
    .unwrap();
    for command in ["pdftoppm", "pdftocairo"] {
        let mut args = vec!["-r", "72", "-singlefile", "/input.pdf", "/page"];
        if command == "pdftocairo" {
            args.insert(0, "-png");
        }
        let args = args.into_iter().map(str::to_owned).collect::<Vec<_>>();
        let result = try_run_archive_command(
            command,
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
        )
        .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        if command == "pdftocairo" {
            let png = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/page.png",
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
            assert!(png.len() > 1000);
            continue;
        }
        let ppm = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/page.ppm",
            &Default::default(),
        ))
        .unwrap();
        let pixels = &ppm[ppm.len() - 595 * 842 * 3..];
        // The words occupy the top-left of the page; missing glyphs must not
        // quietly turn the successful render into a blank page.
        let dark = (65..90)
            .flat_map(|y| (50..185).map(move |x| (y * 595 + x) * 3))
            .filter(|&i| pixels[i..i + 3].iter().all(|&c| c < 80))
            .count();
        assert!(dark > 300, "{command}: only {dark} dark text pixels");
    }
}

#[test]
fn named_macroman_truetype_renders_embedded_ligature_outlines() {
    let input = include_bytes!("../../../pdf-ast/src/fixtures/pdfjs-openoffice.pdf");
    for (command, limits, success) in [
        ("pdftoppm", safe_bash_rust::ShellLimits::default(), true),
        ("pdftocairo", safe_bash_rust::ShellLimits::default(), true),
        (
            "pdftoppm",
            safe_bash_rust::ShellLimits {
                max_memory_bytes: 1024,
                ..Default::default()
            },
            false,
        ),
        (
            "pdftoppm",
            safe_bash_rust::ShellLimits {
                max_pdf_parser_tokens: 1,
                ..Default::default()
            },
            false,
        ),
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            input,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/page.png",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let args = [
            "-f",
            "1",
            "-l",
            "1",
            "-singlefile",
            "-cropbox",
            "-scale-to",
            "512",
            "-png",
            "/input.pdf",
            "/page",
        ]
        .map(str::to_owned);
        let budget = safe_bash_rust::ExecutionBudget::new(limits, None);
        let result = try_run_archive_command(
            command,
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
            "{command}: {}",
            result.stderr
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/input.pdf",
                &Default::default()
            ))
            .unwrap(),
            input
        );
        let png = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/page.png",
            &Default::default(),
        ))
        .unwrap();
        if !success {
            assert_eq!(png, b"KEEP");
            continue;
        }
        let image = terminal_png_rust::png::decode(&png, 1024 * 1024).unwrap();
        assert_eq!((image.width, image.height), (512, 128));
        // Poppler 24.02.0 / PDFium: A Company Profile, at the original positions.
        // Check the fi region independently so dropping or WinAnsi-decoding 0xde
        // cannot hide behind the rest of the phrase. Allow raster hinting differences.
        for (left, right, expected) in [
            (26, 62, 588),
            (76, 307, 3487),
            (325, 406, 1279),
            (407, 436, 539),
            (441, 481, 665),
        ] {
            let dark = (38..89)
                .flat_map(|y| (left..right).map(move |x| y * 512 + x))
                .filter(|&at| image.pixels[at][..3].iter().all(|&c| c < 80))
                .count();
            assert!(
                dark.abs_diff(expected) < expected / 4,
                "{command}: x={left}..{right}: {dark} dark pixels, expected about {expected}"
            );
        }
        for (at, pixel) in image.pixels.iter().enumerate() {
            if !(26..481).contains(&(at % 512)) || !(38..89).contains(&(at / 512)) {
                assert!(
                    pixel[..3].iter().all(|&c| c >= 80),
                    "{command}: text outside original bounds"
                );
            }
        }
    }
}
