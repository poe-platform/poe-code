use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{MemoryVfs, commands::archive::try_run_archive_command};

#[test]
fn ordinary_jpx_renders_through_both_public_commands() {
    let pdf = include_bytes!("../../../pdf-ast/src/fixtures/pdfjs-jp2-resetprob.pdf");
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    run_fuse_future(write_fuse_file(&fuse, b"/in.pdf", pdf, &Default::default())).unwrap();
    for (flags, reference) in [
        (
            ["-r", "72"],
            include_bytes!("../fixtures/jpx/pdfium.png").as_slice(),
        ),
        (
            ["-scale-to", "400"],
            include_bytes!("../fixtures/jpx/poppler.png").as_slice(),
        ),
    ] {
        let expected = terminal_png_rust::png::decode(reference, 1024 * 1024).unwrap();
        for command in ["pdftoppm", "pdftocairo"] {
            run_fuse_future(write_fuse_file(
                &fuse,
                b"/out.png",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let budget = safe_bash_rust::ExecutionBudget::default();
            let result = try_run_archive_command(
                command,
                &["-png", flags[0], flags[1], "-singlefile", "/in.pdf", "/out"].map(str::to_owned),
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
            let png =
                run_fuse_future(read_fuse_file(&fuse, b"/out.png", &Default::default())).unwrap();
            let actual = terminal_png_rust::png::decode(&png, 1024 * 1024).unwrap();
            assert_eq!(
                (actual.width, actual.height),
                (expected.width, expected.height)
            );
            // The renderers use different resampling kernels. Compare the entire
            // RGB image, allowing interpolation differences at the sunset edges.
            let error: usize = actual
                .pixels
                .iter()
                .zip(&expected.pixels)
                .map(|(a, b)| {
                    (0..3)
                        .map(|i| usize::from(a[i].abs_diff(b[i])))
                        .sum::<usize>()
                })
                .sum();
            let mean = error as f64 / (actual.pixels.len() * 3) as f64;
            if flags[0] == "-scale-to" {
                assert_eq!(actual.pixels, expected.pixels, "{command}: Poppler pixels");
            } else {
                // PDFium stretches to 21 rows; Cairo retains the fractional
                // page edge at 20.25 points, including its antialiased last row.
                assert!(mean < 14., "{command} {flags:?}: mean RGB error {mean}");
            }
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/in.pdf", &Default::default())).unwrap(),
                pdf
            );
        }
    }
}

#[test]
fn jpx_limits_and_cancellation_preserve_input_and_destination() {
    use safe_bash_rust::{ExecutionBudget, ShellLimits};
    let pdf = include_bytes!("../../../pdf-ast/src/fixtures/pdfjs-jp2-resetprob.pdf");
    for command in ["pdftoppm", "pdftocairo"] {
        for (limits, cancelled, timeout) in [
            (
                ShellLimits {
                    max_input_bytes: pdf.len() - 1,
                    ..Default::default()
                },
                false,
                None,
            ),
            (
                ShellLimits {
                    max_input_bytes: 4096,
                    ..Default::default()
                },
                false,
                None,
            ),
            (
                ShellLimits {
                    max_memory_bytes: 128 * 1024,
                    ..Default::default()
                },
                false,
                None,
            ),
            (
                ShellLimits {
                    max_output_bytes: 4,
                    ..Default::default()
                },
                false,
                None,
            ),
            (ShellLimits::default(), true, None),
            (ShellLimits::default(), false, Some(0)),
        ] {
            let fs = MemoryVfs::new();
            let fuse = fs.fuse();
            run_fuse_future(write_fuse_file(&fuse, b"/in.pdf", pdf, &Default::default())).unwrap();
            run_fuse_future(write_fuse_file(
                &fuse,
                b"/out.png",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let before: Vec<_> = read_fuse_directory(&fuse, b"/", &Default::default())
                .unwrap()
                .into_iter()
                .map(|entry| entry.name)
                .collect();
            let budget = ExecutionBudget::new(limits, timeout);
            if cancelled {
                budget.cancel_token.cancel();
            }
            let result = try_run_archive_command(
                command,
                &["-png", "-r", "72", "-singlefile", "/in.pdf", "/out"].map(str::to_owned),
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_ne!(result.exit_code, 0, "{command}: {:?}", budget.limits);
            assert!(!result.stderr.is_empty());
            assert!(result.stdout.is_empty());
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/out.png", &Default::default())).unwrap(),
                b"KEEP"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/in.pdf", &Default::default())).unwrap(),
                pdf
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            let after: Vec<_> = read_fuse_directory(&fuse, b"/", &Default::default())
                .unwrap()
                .into_iter()
                .map(|entry| entry.name)
                .collect();
            assert_eq!(before, after, "no decoder scratch files survive");
        }
    }
}

#[test]
fn jpx_malformed_and_unqualified_variants_preserve_output() {
    let original = include_bytes!("../../../pdf-ast/src/fixtures/pdfjs-jp2-resetprob.pdf");
    let locate = |bytes: &[u8]| {
        original
            .windows(bytes.len())
            .position(|w| w == bytes)
            .unwrap()
    };
    let size = locate(b"\xff\x51");
    let end = locate(b"\xff\xd9");
    let coding = locate(b"\xff\x52");
    // Same-length edits preserve the PDF offsets and stream length, so these
    // exercise JPEG 2000 admission rather than PDF cross-reference recovery.
    for (original, name, offset, replacement) in [
        (
            "oversized geometry",
            size + 6,
            u32::MAX.to_be_bytes().to_vec(),
        ),
        ("dimension mismatch", size + 6, 41u32.to_be_bytes().to_vec()),
        (
            "header and codestream signedness mismatch",
            size + 40,
            vec![0x87],
        ),
        ("missing end marker", end, vec![0, 0]),
        (
            "excessive layers",
            coding + 6,
            u16::MAX.to_be_bytes().to_vec(),
        ),
    ]
    .into_iter()
    .map(|(name, offset, replacement)| (original.as_slice(), name, offset, replacement))
    .chain(
        [
            (
                include_bytes!("../fixtures/jpx/palette-small.pdf").as_slice(),
                "invalid palette component",
                b"cmap".as_slice(),
                4,
                vec![255, 255],
            ),
            (
                include_bytes!("../fixtures/jpx/channels-small.pdf").as_slice(),
                "invalid channel definition",
                b"cdef".as_slice(),
                6,
                vec![255, 255],
            ),
            (
                include_bytes!("../fixtures/jpx/icc-small.pdf").as_slice(),
                "invalid embedded ICC",
                b"acsp".as_slice(),
                0,
                vec![0, 0, 0, 0],
            ),
        ]
        .into_iter()
        .map(|(pdf, name, marker, offset, replacement)| {
            let at = pdf.windows(marker.len()).position(|w| w == marker).unwrap();
            (pdf, name, at + offset, replacement)
        }),
    ) {
        let mut pdf = original.to_vec();
        pdf[offset..offset + replacement.len()].copy_from_slice(&replacement);
        let fs = MemoryVfs::new();
        let fuse = fs.fuse();
        run_fuse_future(write_fuse_file(
            &fuse,
            b"/in.pdf",
            &pdf,
            &Default::default(),
        ))
        .unwrap();
        for command in ["pdftoppm", "pdftocairo"] {
            run_fuse_future(write_fuse_file(
                &fuse,
                b"/out.png",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let budget = safe_bash_rust::ExecutionBudget::default();
            let result = try_run_archive_command(
                command,
                &["-png", "-r", "72", "-singlefile", "/in.pdf", "/out"].map(str::to_owned),
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_ne!(result.exit_code, 0, "{command}: {name}");
            assert!(
                result.stderr.contains("unsupported"),
                "{name}: {}",
                result.stderr
            );
            assert!(result.stdout.is_empty());
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/out.png", &Default::default())).unwrap(),
                b"KEEP"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/in.pdf", &Default::default())).unwrap(),
                pdf
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}

#[test]
fn unsupported_jpx_alpha_fails_without_publishing_any_output() {
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    let run = |command: &str, args: &[&str]| {
        try_run_archive_command(
            command,
            &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
            "",
            "/",
            &Default::default(),
            &fuse,
            &Default::default(),
        )
        .unwrap()
    };
    for (path, data) in [
        (
            "/jpx.pdf",
            include_bytes!("../../../pdf-ast/src/fixtures/jpx-alpha/jpx-alpha.pdf").as_slice(),
        ),
        (
            "/rgb.pdf",
            include_bytes!("../fixtures/indexed/rgb-control.pdf").as_slice(),
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fuse,
            path.as_bytes(),
            data,
            &Default::default(),
        ))
        .unwrap();
    }
    let merged = run(
        "qpdf",
        &[
            "--empty",
            "--pages",
            "/rgb.pdf",
            "1",
            "/jpx.pdf",
            "1",
            "--",
            "/later.pdf",
        ],
    );
    assert_eq!(merged.exit_code, 0, "{}", merged.stderr);
    for input in ["/jpx.pdf", "/later.pdf"] {
        for (command, flags) in [
            ("pdftoppm", vec!["-png", "-scale-to", "400"]),
            ("pdftocairo", vec!["-png", "-scale-to", "400"]),
            ("pdftoppm", vec!["-png", "-scale-to", "400", "-singlefile"]),
            (
                "pdftocairo",
                vec!["-png", "-scale-to", "400", "-singlefile"],
            ),
            ("pdfimages", vec!["-list"]),
            ("pdfimages", vec!["-png", "-print-filenames"]),
            ("pdfimages", vec!["-all", "-print-filenames"]),
        ] {
            if input == "/later.pdf" && flags.contains(&"-singlefile") {
                continue;
            }
            let paths = [
                "/out.png",
                "/out-1.png",
                "/out-2.png",
                "/out-000.png",
                "/out-001.png",
            ];
            for path in paths {
                run_fuse_future(write_fuse_file(
                    &fuse,
                    path.as_bytes(),
                    b"existing",
                    &Default::default(),
                ))
                .unwrap();
            }
            let mut args = flags;
            args.push(input);
            if !args.contains(&"-list") {
                args.push("/out");
            }
            let result = run(command, &args);
            assert_ne!(
                result.exit_code, 0,
                "{command} {input} unexpectedly succeeded"
            );
            assert!(result.stderr.contains("unsupported"), "{}", result.stderr);
            assert!(result.stdout.is_empty(), "{}", result.stdout);
            for path in paths {
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fuse, path.as_bytes(), &Default::default()))
                        .unwrap(),
                    b"existing",
                    "{command} {input}: {path}"
                );
            }
        }
    }
    // Selecting only the supported first page must still succeed.
    for command in ["pdftoppm", "pdftocairo", "pdfimages"] {
        let result = run(
            command,
            &["-png", "-f", "1", "-l", "1", "/later.pdf", "/good"],
        );
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
    }
}

#[test]
fn supported_jpeg_and_jbig2_still_render_list_and_extract() {
    for pdf in [
        include_bytes!("../../../pdf-ast/src/fixtures/pdfjs-cmykjpeg.pdf").as_slice(),
        include_bytes!("../../../pdf-ast/src/fixtures/pdfjs-jbig2-symbol-offset.pdf").as_slice(),
    ] {
        let fs = MemoryVfs::new();
        let fuse = fs.fuse();
        run_fuse_future(write_fuse_file(&fuse, b"/in.pdf", pdf, &Default::default())).unwrap();
        for (command, args, output) in [
            (
                "pdftoppm",
                vec![
                    "-png",
                    "-scale-to",
                    "400",
                    "-singlefile",
                    "/in.pdf",
                    "/page",
                ],
                "/page.png",
            ),
            (
                "pdftocairo",
                vec![
                    "-png",
                    "-scale-to",
                    "400",
                    "-singlefile",
                    "/in.pdf",
                    "/page",
                ],
                "/page.png",
            ),
            ("pdfimages", vec!["-list", "/in.pdf"], ""),
            (
                "pdfimages",
                vec!["-png", "/in.pdf", "/image"],
                "/image-000.png",
            ),
        ] {
            let result = try_run_archive_command(
                command,
                &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
                "",
                "/",
                &Default::default(),
                &fuse,
                &Default::default(),
            )
            .unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
            if output.is_empty() {
                assert!(result.stdout.lines().count() > 2, "{}", result.stdout);
            } else {
                let bytes = run_fuse_future(read_fuse_file(
                    &fuse,
                    output.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                assert!(bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
            }
        }
    }
}

#[test]
fn jpx_palette_channels_profiles_and_precision_render_pixels() {
    let red = [255, 0, 0, 255];
    let blue = [0, 0, 255, 255];
    for (name, pdf, expected) in [
        (
            "rgb",
            include_bytes!("../fixtures/jpx/rgb-small.pdf").as_slice(),
            [red; 2],
        ),
        (
            "palette",
            include_bytes!("../fixtures/jpx/palette-small.pdf").as_slice(),
            [red; 2],
        ),
        (
            "channels",
            include_bytes!("../fixtures/jpx/channels-small.pdf").as_slice(),
            [blue; 2],
        ),
        (
            "embedded ICC",
            include_bytes!("../fixtures/jpx/icc-small.pdf").as_slice(),
            [[188, 0, 0, 255]; 2],
        ),
        (
            "PDF color overrides ICC",
            include_bytes!("../fixtures/jpx/icc-pdf-color-small.pdf").as_slice(),
            [[128, 0, 0, 255]; 2],
        ),
        (
            "gray16",
            include_bytes!("../fixtures/jpx/gray16-small.pdf").as_slice(),
            [[128, 128, 128, 255]; 2],
        ),
    ] {
        let fs = MemoryVfs::new();
        let fuse = fs.fuse();
        run_fuse_future(write_fuse_file(&fuse, b"/in.pdf", pdf, &Default::default())).unwrap();
        for command in ["pdftoppm", "pdftocairo"] {
            run_fuse_future(write_fuse_file(
                &fuse,
                b"/out.png",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let budget = safe_bash_rust::ExecutionBudget::default();
            let result = try_run_archive_command(
                command,
                &["-png", "-r", "72", "-singlefile", "/in.pdf", "/out"].map(str::to_owned),
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_eq!(result.exit_code, 0, "{name} {command}: {}", result.stderr);
            assert!(result.stdout.is_empty());
            assert!(result.stderr.is_empty(), "{name}: {}", result.stderr);
            let png =
                run_fuse_future(read_fuse_file(&fuse, b"/out.png", &Default::default())).unwrap();
            let actual = terminal_png_rust::png::decode(&png, 1024).unwrap();
            assert_eq!((actual.width, actual.height), (2, 1));
            assert_eq!(actual.pixels, expected, "{name} {command}");
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/in.pdf", &Default::default())).unwrap(),
                pdf
            );
        }
    }
}
