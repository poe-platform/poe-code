use safe_bash_byte_codec_engine::deflate::deflate;
use safe_bash_checksum_engine::adler32;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, Shell, ShellLimits, commands::archive::try_run_archive_command,
};
use std::io::Write;

const WARNING: &str =
    "Syntax Warning: Recovered complete Flate stream with missing zlib checksum\n";

fn metadata_pdf(data: &[u8], compressed: bool) -> Vec<u8> {
    let mut stream = format!(
        "<< /Type /Metadata /Subtype /XML /Length {} {} >>\nstream\n",
        data.len(),
        if compressed {
            "/Filter /FlateDecode"
        } else {
            ""
        }
    )
    .into_bytes();
    stream.extend_from_slice(data);
    stream.extend_from_slice(b"\nendstream");
    let objects = [
        b"<< /Type /Catalog /Pages 2 0 R /Metadata 4 0 R >>".as_slice(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 80] >>",
        &stream,
    ];
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj", i + 1).unwrap();
        pdf.extend_from_slice(object);
        pdf.extend_from_slice(b"\nendobj\n");
    }
    let xref = pdf.len();
    pdf.extend_from_slice(b"xref\n0 5\n0000000000 65535 f \n");
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf
}

fn compressed_metadata(text: &str) -> Vec<u8> {
    let mut data = deflate(text.as_bytes(), 6, vec![0x78, 0x9c], |_| {});
    data.extend_from_slice(&adler32(text.as_bytes(), 1).to_be_bytes());
    data
}

#[test]
fn public_metadata_reads_recover_exact_text_with_one_warning() {
    let text = format!(
        "<metadata><title>Café 文 metadata</title>{}</metadata>",
        "0123456789abcdef".repeat(32768)
    );
    let compressed = compressed_metadata(&text);
    for (data, is_compressed, warning) in [
        (text.as_bytes(), false, ""),
        (compressed.as_slice(), true, ""),
        (&compressed[..compressed.len() - 4], true, WARNING),
    ] {
        let input = metadata_pdf(data, is_compressed);
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let before = shell.exec("find / -type f").unwrap().stdout;
        let result = shell.exec("pdfinfo -meta /in.pdf").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, format!("{text}\n"));
        assert_eq!(result.stderr, warning);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
        assert_eq!(shell.exec("find / -type f").unwrap().stdout, before);
    }
}

#[test]
fn corrupt_metadata_and_strict_rewrites_still_fail() {
    let compressed = compressed_metadata("<metadata>ALPHA REPORT</metadata>");
    let mut wrong_checksum = compressed.clone();
    *wrong_checksum.last_mut().unwrap() ^= 1;
    let mut malformed = compressed.clone();
    malformed[2] = 7;
    for (data, command) in [
        (wrong_checksum.as_slice(), "pdfinfo -meta /in.pdf"),
        (malformed.as_slice(), "pdfinfo -meta /in.pdf"),
        (&compressed[..compressed.len() / 2], "pdfinfo -meta /in.pdf"),
        (&compressed[..compressed.len() - 1], "pdfinfo -meta /in.pdf"),
        (
            &compressed[..compressed.len() - 4],
            "qpdf /in.pdf --stream-data=uncompress /saved",
        ),
    ] {
        let input = metadata_pdf(data, true);
        let (mut shell, fs) = Shell::with_memory_fs();
        for (path, data) in [
            (b"/in.pdf".as_slice(), input.as_slice()),
            (b"/saved", b"KEEP"),
        ] {
            run_fuse_future(write_fuse_file(&fs.fuse(), path, data, &Default::default())).unwrap();
        }
        let before = shell.exec("find / -type f").unwrap().stdout;
        let result = shell.exec(command).unwrap();
        assert_ne!(result.exit_code, 0, "{command}");
        assert!(result.stdout.is_empty());
        assert!(!result.stderr.is_empty());
        assert!(!result.stderr.contains(WARNING));
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/saved", &Default::default())).unwrap(),
            b"KEEP"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
        assert_eq!(shell.exec("find / -type f").unwrap().stdout, before);
    }
}

#[test]
fn metadata_obeys_shared_memory_output_and_cancellation_limits() {
    let text = format!("<metadata>{}</metadata>", "x".repeat(128 * 1024));
    let compressed = compressed_metadata(&text);
    for (data, is_compressed, warning) in [
        (text.as_bytes(), false, ""),
        (compressed.as_slice(), true, ""),
        (&compressed[..compressed.len() - 4], true, WARNING),
    ] {
        let input = metadata_pdf(data, is_compressed);
        for (memory, output, held, cancelled, succeeds) in [
            (
                4 * 1024 * 1024,
                text.len() + 1 + warning.len(),
                0,
                false,
                true,
            ),
            (4 * 1024 * 1024, text.len() + warning.len(), 0, false, false),
            (65536, usize::MAX, 0, false, false),
            (4 * 1024 * 1024, usize::MAX, 4 * 1024 * 1024, false, false),
            (4 * 1024 * 1024, usize::MAX, 0, true, false),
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
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_memory_bytes: memory,
                    max_output_bytes: output,
                    ..Default::default()
                },
                None,
            );
            budget.alloc_guard.try_reserve(held).unwrap();
            if cancelled {
                budget.cancel_token.cancel();
            }
            let result = try_run_archive_command(
                "pdfinfo",
                &["-meta", "/in.pdf"].map(String::from),
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_eq!(
                result.exit_code == 0,
                succeeds,
                "compressed={is_compressed}, warning={warning:?}, memory={memory}, output={output}, held={held}, cancelled={cancelled}: {}",
                result.stderr
            );
            if succeeds {
                assert_eq!(result.stdout, format!("{text}\n"));
                assert_eq!(result.stderr, warning);
            } else {
                assert!(result.stdout.is_empty());
                assert!(!result.stderr.is_empty());
            }
            assert_eq!(budget.alloc_guard.current_bytes(), held);
            budget.alloc_guard.release(held);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/in.pdf", &Default::default())).unwrap(),
                input
            );
        }
    }
}

#[test]
fn large_metadata_recovers_the_complete_independent_fixture() {
    // Independently generated with Python zlib; both PDFs have the same 8 MiB XML.
    let expected = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"><rdf:Description rdf:about=\"\" xmlns:a=\"urn:pdf-audit:\"><a:title>Café 文 metadata</a:title><a:payload>{}</a:payload></rdf:Description></rdf:RDF></x:xmpmeta>\n",
        "0123456789abcdef".repeat(8 * 1024 * 1024 / 16)
    );
    for (input, warning) in [
        (
            include_bytes!("fixtures/flate-recovery/metadata-good.pdf").as_slice(),
            "",
        ),
        (
            include_bytes!("fixtures/flate-recovery/metadata-no-checksum.pdf").as_slice(),
            WARNING,
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            input,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("pdfinfo -meta /in.pdf").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout.len(), expected.len());
        assert!(result.stdout == expected);
        assert_eq!(result.stderr, warning);
    }
}
