use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

fn document(content: &str) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 4 0 R >> /XObject << /Im 6 0 R >> >> /Contents 5 0 R >>".to_owned(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_owned(),
        format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
        "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /Length 1 >>\nstream\nx\nendstream".to_owned(),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = Vec::new();
    for (index, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.push_str(&format!("{} 0 obj\n{body}\nendobj\n", index + 1));
    }
    let xref = pdf.len();
    pdf.push_str("xref\n0 7\n0000000000 65535 f \n");
    for offset in offsets {
        pdf.push_str(&format!("{offset:010} 00000 n \n"));
    }
    pdf.push_str(&format!(
        "trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    ));
    pdf.into_bytes()
}

const HEALTHY: &str = "BT /F1 12 Tf 20 70 Td (ALPHA BETA) Tj ET";

#[test]
fn pdftohtml_rejects_parser_and_resource_failures_before_publication() {
    for (input, limits, diagnostic) in [
        (
            document("BT /F1 12 Tf 20 70 Td (PREFIX) Tj (TRUNC"),
            ShellLimits::default(),
            "PDF",
        ),
        (
            b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n".to_vec(),
            ShellLimits::default(),
            "PDF",
        ),
        // The document reader accepts the text tokens, but positioned text
        // extraction rejects the missing font-name operand.
        (
            document("BT 12 Tf 20 70 Td (ALPHA BETA) Tj ET"),
            ShellLimits::default(),
            "PDF text",
        ),
        (
            document(HEALTHY),
            ShellLimits {
                max_memory_bytes: 0,
                ..Default::default()
            },
            "maxMemoryBytes",
        ),
        (
            document(HEALTHY),
            ShellLimits {
                max_pdf_parser_tokens: 0,
                ..Default::default()
            },
            "token limit",
        ),
    ] {
        for flags in [vec!["-xml"], vec!["-s", "-noframes"], vec!["-c"]] {
            let fs = MemoryVfs::new();
            let fuse = fs.fuse();
            run_fuse_future(write_fuse_file(
                &fuse,
                b"/in.pdf",
                &input,
                &Default::default(),
            ))
            .unwrap();
            for path in [
                b"/out.xml".as_slice(),
                b"/out.html",
                b"/out-1.html",
                b"/out_ind.html",
            ] {
                run_fuse_future(write_fuse_file(&fuse, path, b"KEEP", &Default::default()))
                    .unwrap();
            }
            let before = fs.export_entries().unwrap();
            let budget = ExecutionBudget::new(limits.clone(), None);
            let args = flags
                .iter()
                .copied()
                .chain(["-i", "-zoom", "1", "/in.pdf", "/out"])
                .map(str::to_owned)
                .collect::<Vec<_>>();
            let result = try_run_archive_command(
                "pdftohtml",
                &args,
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_eq!(result.exit_code, 1, "{flags:?}: {result:?}");
            assert!(result.stderr.contains(diagnostic), "{flags:?}: {result:?}");
            assert!(result.stdout.is_empty(), "{flags:?}: {result:?}");
            assert_eq!(fs.export_entries().unwrap(), before, "{flags:?}");
            if limits.max_memory_bytes == 0 {
                assert_eq!(
                    budget.check_exceeded().unwrap_err(),
                    ShellLimits::limit_error("maxMemoryBytes", 0)
                );
            }
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}

#[test]
fn pdftohtml_preserves_healthy_geometry_and_legacy_text() {
    for (input, text, geometry) in [
        (
            document(HEALTHY),
            "ALPHA BETA",
            "top=\"21\" left=\"20\" width=\"74\" height=\"11\"",
        ),
        (
            b"%PDF-1.4\n%%PAGE%%\nLEGACY TEXT\n%%EOF\n".to_vec(),
            "LEGACY TEXT",
            "top=\"50\" left=\"50\" width=\"200\" height=\"20\"",
        ),
        (
            b"%PDF-1.4\n%%SAFE_PDF_V2%%\nPAGE:0:4c45474143592054455854:::\n%%EOF\n".to_vec(),
            "LEGACY TEXT",
            "top=\"50\" left=\"50\" width=\"200\" height=\"20\"",
        ),
    ] {
        for (flags, output) in [
            (vec!["-xml"], "/out.xml"),
            (vec!["-s", "-noframes"], "/out.html"),
        ] {
            let fs = MemoryVfs::new();
            let fuse = fs.fuse();
            run_fuse_future(write_fuse_file(
                &fuse,
                b"/in.pdf",
                &input,
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::new(Default::default(), None);
            let args = flags
                .iter()
                .copied()
                .chain(["-i", "-zoom", "1", "/in.pdf", "/out"])
                .map(str::to_owned)
                .collect::<Vec<_>>();
            let result = try_run_archive_command(
                "pdftohtml",
                &args,
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert!(result.stderr.is_empty(), "{result:?}");
            let bytes = run_fuse_future(read_fuse_file(
                &fuse,
                output.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let rendered = String::from_utf8(bytes).unwrap();
            assert!(rendered.contains(text), "{rendered}");
            if flags == ["-xml"] {
                assert!(rendered.contains(geometry), "{rendered}");
            }
            assert!(!rendered.contains("1 0 obj"), "{rendered}");
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}

#[test]
fn pdftohtml_stdout_preserves_image_destinations_when_conversion_fails() {
    for font in ["", "/F1 "] {
        let input = document(&format!(
            "q 10 0 0 10 0 0 cm /Im Do Q BT {font}12 Tf 20 70 Td (ALPHA BETA) Tj ET"
        ));
        let fs = MemoryVfs::new();
        let fuse = fs.fuse();
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), input.as_slice()),
            (b"/out-1_1.png", b"KEEP"),
        ] {
            run_fuse_future(write_fuse_file(&fuse, path, bytes, &Default::default())).unwrap();
        }
        let before = fs.export_entries().unwrap();
        let budget = ExecutionBudget::new(Default::default(), None);
        let args = ["-xml", "-stdout", "/in.pdf", "/out"].map(str::to_owned);
        let result = try_run_archive_command(
            "pdftohtml",
            &args,
            "",
            "/",
            &Default::default(),
            &fuse,
            &budget,
        )
        .unwrap();
        if font.is_empty() {
            assert_eq!(result.exit_code, 1, "{result:?}");
            assert!(result.stderr.contains("PDF"), "{result:?}");
            assert!(result.stdout.is_empty());
            assert_eq!(fs.export_entries().unwrap(), before);
        } else {
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert!(result.stderr.is_empty(), "{result:?}");
            assert!(result.stdout.contains("ALPHA BETA"));
            assert!(result.stdout.contains("out-1_1.png"));
            let bytes =
                run_fuse_future(read_fuse_file(&fuse, b"/out-1_1.png", &Default::default()))
                    .unwrap();
            assert!(bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
        }
    }
}

#[test]
fn pdftohtml_stdout_omits_only_unpublished_images() {
    let input = document(&format!(
        "q 10 0 0 10 0 0 cm /Im Do Q q 20 0 0 20 30 0 cm /Im Do Q {HEALTHY}"
    ));
    for (flags, missing_image, retained_image) in [
        ("-xml", "out-1_1.png", Some("out-1_2.png")),
        ("-s", "out001.png", None),
    ] {
        for missing_directory in [true, false] {
            let (mut shell, fs) = safe_bash_rust::Shell::with_memory_fs();
            let fuse = fs.fuse();
            run_fuse_future(write_fuse_file(
                &fuse,
                b"/in.pdf",
                &input,
                &Default::default(),
            ))
            .unwrap();
            let directory = if missing_directory { "missing/" } else { "" };
            if !missing_directory {
                assert_eq!(
                    shell
                        .exec(&format!("mkdir /{missing_image}"))
                        .unwrap()
                        .exit_code,
                    0
                );
            }
            let result = shell
                .exec(&format!(
                    "pdftohtml {flags} -stdout /in.pdf /{directory}out"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert!(result.stderr.contains(missing_image), "{result:?}");
            assert!(result.stdout.contains("ALPHA BETA"), "{result:?}");
            assert!(
                result.stdout.contains(if flags == "-xml" {
                    "<page number=\"1\""
                } else {
                    "id=\"page1-div\""
                }),
                "{result:?}"
            );
            assert!(!result.stdout.contains(missing_image), "{result:?}");
            if let Some(image) = retained_image {
                assert_eq!(
                    result.stdout.contains(image),
                    !missing_directory,
                    "{result:?}"
                );
                if !missing_directory {
                    let bytes = run_fuse_future(read_fuse_file(
                        &fuse,
                        format!("/{image}").as_bytes(),
                        &Default::default(),
                    ))
                    .unwrap();
                    assert!(bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
                }
            }
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/in.pdf", &Default::default())).unwrap(),
                input
            );
            assert!(shell.exec("test -d /missing").unwrap().exit_code != 0);
        }
    }
}
