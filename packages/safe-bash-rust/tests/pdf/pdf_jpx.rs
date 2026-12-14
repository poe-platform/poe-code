use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{MemoryVfs, commands::archive::try_run_archive_command};

#[test]
fn unsupported_jpx_fails_without_publishing_any_output() {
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
            include_bytes!("../../../pdf-ast/src/fixtures/pdfjs-jp2-resetprob.pdf").as_slice(),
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
