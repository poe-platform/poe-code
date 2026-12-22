use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{MemoryVfs, commands::archive::try_run_archive_command};

#[test]
fn rasterizers_accept_header_prefixes_and_ignore_unindexed_duplicates() {
    // qpdf 12.4.2 accepts both inputs cleanly; PDFium renders solid red.
    // An unindexed stream after EOF paints green and must not replace the page.
    let prefixed = include_bytes!("../fixtures/pdf-header-prefix.pdf");
    let plain = &prefixed[b"leading bytes\n".len()..];
    for command in ["pdftoppm", "pdftocairo"] {
        let fs = MemoryVfs::new();
        let mut expected = None;
        for bytes in [plain, prefixed.as_slice()] {
            for stdin in [false, true] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/input.pdf",
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
                let input = if stdin { "-" } else { "/input.pdf" };
                let args = ["-png", "-r", "72", "-singlefile", input, "/page"].map(str::to_owned);
                let result = try_run_archive_command(
                    command,
                    &args,
                    if stdin {
                        std::str::from_utf8(bytes).unwrap()
                    } else {
                        ""
                    },
                    "/",
                    &Default::default(),
                    &fs.fuse(),
                    &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
                )
                .unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
                assert!(result.stderr.is_empty());
                let png = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/page.png",
                    &Default::default(),
                ))
                .unwrap();
                assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
                if let Some(expected) = &expected {
                    assert_eq!(&png, expected);
                } else {
                    expected = Some(png);
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/input.pdf",
                        &Default::default()
                    ))
                    .unwrap(),
                    bytes
                );
            }
        }
        for bytes in [
            b"leading bytes\n%PDF-1.4\nnot a document\n%%EOF\n".as_slice(),
            b"not a PDF",
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.pdf",
                bytes,
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/page.png",
                b"existing output",
                &Default::default(),
            ))
            .unwrap();
            let args = ["-q", "-png", "-singlefile", "/input.pdf", "/page"].map(str::to_owned);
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
            assert!(result.stderr.is_empty());
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/page.png",
                    &Default::default()
                ))
                .unwrap(),
                b"existing output"
            );
        }
    }
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        prefixed,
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
    let pixels = ppm.strip_prefix(b"P6\n120 80\n255\n").unwrap();
    assert_eq!(pixels.len(), 120 * 80 * 3);
    assert!(
        pixels
            .as_chunks::<3>()
            .0
            .iter()
            .all(|pixel| *pixel == [255, 0, 0])
    );
}

fn pdf(objects: &[&str]) -> String {
    let mut bytes = String::from("%PDF-1.4\n");
    let mut offsets = vec![0];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(bytes.len());
        bytes.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let xref = bytes.len();
    bytes.push_str(&format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()));
    for offset in &offsets[1..] {
        bytes.push_str(&format!("{offset:010} 00000 n \n"));
    }
    bytes.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        offsets.len()
    ));
    bytes
}

#[test]
fn pdf_validation_distinguishes_metadata_from_page_content() {
    let valid = pdf(&[
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 24 32] >>",
        "<< /Type /Page /Parent 2 0 R >>",
    ]);
    let missing_catalog = pdf(&["<< /Type /Pages /Kids [] /Count 0 >>"]);
    let broken_content = pdf(&[
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 24 32] >>",
        "<< /Type /Page /Parent 2 0 R /Contents 999 0 R >>",
    ]);
    for bytes in [
        "%PDF-1.4\nnot a PDF document\n%%EOF\n",
        &valid[..valid.find("3 0 obj").unwrap() + 7],
        &missing_catalog,
        &broken_content,
    ] {
        for (command, args) in [
            ("pdfinfo", vec!["/input.pdf"]),
            (
                "pdftoppm",
                vec![
                    "-png",
                    "-scale-to",
                    "800",
                    "-f",
                    "1",
                    "-l",
                    "1",
                    "/input.pdf",
                    "/page",
                ],
            ),
            (
                "pdftocairo",
                vec![
                    "-png",
                    "-scale-to",
                    "800",
                    "-f",
                    "1",
                    "-l",
                    "1",
                    "/input.pdf",
                    "/page",
                ],
            ),
        ] {
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.pdf",
                bytes.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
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
            if command == "pdfinfo" && bytes == broken_content {
                // Poppler reports page metadata without resolving content streams.
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                assert!(result.stdout.contains("Pages:           1"));
                assert!(result.stdout.contains("24 x 32"));
                assert!(result.stderr.is_empty());
            } else {
                assert_ne!(
                    result.exit_code, 0,
                    "{command} accepted malformed PDF: {bytes}"
                );
                assert!(result.stdout.is_empty());
                assert!(!result.stderr.is_empty());
                assert!(!stat_fuse_path(&fs.fuse(), b"/page-1.png", &Default::default()).is_ok());
                if command != "pdfinfo" {
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        b"/page-1.png",
                        b"existing output",
                        &Default::default(),
                    ))
                    .unwrap();
                    let mut quiet = vec!["-q".to_owned()];
                    quiet.extend(args.clone());
                    let result = try_run_archive_command(
                        command,
                        &quiet,
                        "",
                        "/",
                        &Default::default(),
                        &fs.fuse(),
                        &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
                    )
                    .unwrap();
                    assert_ne!(result.exit_code, 0);
                    assert!(result.stderr.is_empty());
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/page-1.png",
                            &Default::default()
                        ))
                        .unwrap(),
                        b"existing output"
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
                bytes.as_bytes()
            );
        }
    }
}

#[test]
fn valid_blank_and_vector_pages_still_render_after_xref_repair() {
    for content in ["", "1 0 0 rg 0 0 24 32 re f"] {
        let stream = format!(
            "<< /Length {} >>\nstream\n{content}\nendstream",
            content.len()
        );
        let valid = pdf(&[
            "<< /Type /Catalog /Pages 2 0 R >>",
            "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 24 32] >>",
            "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>",
            &stream,
        ]);
        let damaged_xref = format!(
            "{}startxref\n0\n%%EOF\n",
            valid.split("startxref").next().unwrap()
        );
        for bytes in [&valid, &damaged_xref] {
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.pdf",
                bytes.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let info = try_run_archive_command(
                "pdfinfo",
                &["/input.pdf".to_owned()],
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
            )
            .unwrap();
            assert_eq!(info.exit_code, 0, "{}", info.stderr);
            assert!(info.stdout.contains("24 x 32"));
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
            let image = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/page.ppm",
                &Default::default(),
            ))
            .unwrap();
            let header = b"P6\n24 32\n255\n";
            assert!(image.starts_with(header));
            let pixels = &image[header.len()..];
            assert_eq!(pixels.len(), 24 * 32 * 3);
            let expected = if content.is_empty() {
                [255, 255, 255]
            } else {
                [255, 0, 0]
            };
            assert!(
                pixels
                    .as_chunks::<3>()
                    .0
                    .iter()
                    .all(|pixel| *pixel == expected)
            );
        }
    }
}

#[test]
fn legacy_documents_and_password_protected_pdfs_keep_their_supported_behavior() {
    let fs = MemoryVfs::new();
    let legacy = b"%PDF-1.4\n%%SAFE_PDF_V2%%\nSIZE:24:32\nPAGE:0:48656c6c6f:::\n%%EOF\n";
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/legacy.pdf",
        legacy,
        &Default::default(),
    ))
    .unwrap();
    for (command, args) in [
        ("pdfinfo", vec!["/legacy.pdf"]),
        (
            "pdftoppm",
            vec!["-png", "-singlefile", "-r", "72", "/legacy.pdf", "/legacy"],
        ),
    ] {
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
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
    }
    // Existing revision-3 reference credentials for reader/owner; no encrypted
    // streams are needed to verify authentication on a genuinely blank page.
    let encrypted = pdf(&[
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 24 32] >>",
        "<< /Type /Page /Parent 2 0 R >>",
        "<< /Filter /Standard /V 2 /R 3 /Length 128 /P -1052 /U <94A57277391CA32F87E903F479F2A13A28BF4E5E4E758A4164004E56FFFA0108> /O <0CB58749C5346569E765906CAF64E4429A4C20D6E996FDEF963E9B5080F9E083> >>",
    ]).replace("/Root 1 0 R", "/Root 1 0 R /Encrypt 4 0 R /ID [<BC0F227BE410D486C2F262EF0840C151> <BC0F227BE410D486C2F262EF0840C151>]");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/encrypted.pdf",
        encrypted.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    for password in ["wrong", "reader", "owner"] {
        for command in ["pdfinfo", "pdftoppm", "pdftocairo"] {
            let mut args = vec!["-upw", password];
            if command != "pdfinfo" {
                args.extend(["-png", "-singlefile", "-r", "72"]);
            }
            args.push("/encrypted.pdf");
            if command != "pdfinfo" {
                args.push("/encrypted");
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
            if password == "wrong" {
                assert_ne!(result.exit_code, 0);
                assert!(result.stderr.contains("password"));
                assert!(
                    !stat_fuse_path(&fs.fuse(), b"/encrypted.png", &Default::default()).is_ok()
                );
            } else {
                assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
            }
        }
    }
}
