use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn document() -> Vec<u8> {
    let content = b"BT /F1 12 Tf 10 50 Td (Protected content) Tj ET";
    let mut stream = format!("<< /Length {} >>\nstream\n", content.len()).into_bytes();
    stream.extend_from_slice(content);
    stream.extend_from_slice(b"\nendstream");
    let objects = [
        b"<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R] >> /Names << /EmbeddedFiles << /Names [(note.txt) 7 0 R] >> >> >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".to_vec(),
        stream,
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_vec(),
        b"<< /FT /Tx /T (name) /V (Ada) >>".to_vec(),
        b"<< /Type /Filespec /F (note.txt) /EF << /F 8 0 R >> >>".to_vec(),
        b"<< /Type /EmbeddedFile /Length 7 >>\nstream\npayload\nendstream".to_vec(),
    ];
    let mut bytes = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(bytes.len());
        bytes.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
        bytes.extend_from_slice(object);
        bytes.extend_from_slice(b"\nendobj\n");
    }
    let xref = bytes.len();
    bytes.extend_from_slice(b"xref\n0 9\n0000000000 65535 f \n");
    for offset in offsets {
        bytes.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    bytes.extend_from_slice(
        format!("trailer << /Size 9 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").as_bytes(),
    );
    bytes
}

#[test]
fn explicit_pdftk_strengths_match_native_revisions_permissions_and_passwords() {
    let fs = Arc::new(MemoryVfs::new());
    let input = document();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        &input,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (flags, revision, bits) in [
        ("encrypt_40bit", 2, 40),
        ("encrypt_128bit", 3, 128),
        // Recorded PDFtk-java 3.3.3 / QPDF 12.4.3: AESv2, revision 4.
        ("encrypt_aes128", 4, 128),
        ("encrypt_40bit encrypt_40bit", 2, 40),
        ("encrypt_128bit encrypt_128bit", 3, 128),
        ("encrypt_40bit encrypt_128bit", 3, 128),
        ("encrypt_128bit encrypt_40bit", 2, 40),
        ("", 6, 256),
    ] {
        let result = shell
            .exec(&format!(
                "pdftk in.pdf output out.pdf user_pw reader owner_pw owner {flags} allow Printing"
            ))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        for password in ["reader", "owner"] {
            let report = shell
                .exec(&format!(
                    "qpdf out.pdf --password={password} --show-encryption"
                ))
                .unwrap();
            assert_eq!(report.exit_code, 0, "{}", report.stderr);
            assert!(
                report.stdout.contains(&format!(
                    "R = {revision}\nP = {}\n",
                    if revision == 2 { -60 } else { -1852 }
                )),
                "{flags}: {}",
                report.stdout
            );
            let json = shell
                .exec(&format!(
                    "qpdf out.pdf --password={password} --json --json-key=encrypt"
                ))
                .unwrap();
            let parsed =
                mcp_protocol_rust::json::parse(json.stdout.as_bytes(), Default::default()).unwrap();
            let params = parsed.get("encrypt").unwrap().get("parameters").unwrap();
            assert_eq!(
                params.get("bits"),
                Some(&mcp_protocol_rust::json::Value::Number(bits as f64))
            );
            if revision == 4 {
                assert_eq!(params.get("V"), Some(&mcp_protocol_rust::json::Value::Number(4.0)));
                for method in ["streammethod", "stringmethod", "filemethod"] {
                    assert_eq!(params.get(method), Some(&mcp_protocol_rust::json::Value::String("AESv2".encode_utf16().collect())));
                }
            }
            let decoded = shell
                .exec(&format!(
                    "pdftk out.pdf input_pw {password} output plain.pdf"
                ))
                .unwrap();
            assert_eq!(decoded.exit_code, 0, "{}", decoded.stderr);
            let content = shell
                .exec("qpdf plain.pdf --show-object=4 --filtered-stream-data")
                .unwrap();
            assert!(content.stdout.contains("(Protected content)"));
            let fields = shell.exec("pdftk plain.pdf dump_data_fields_utf8").unwrap();
            assert!(
                fields.stdout.contains("FieldValue: Ada"),
                "{}",
                fields.stdout
            );
            assert_eq!(
                shell
                    .exec("pdftk plain.pdf unpack_files")
                    .unwrap()
                    .exit_code,
                0
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/note.txt",
                    &Default::default()
                ))
                .unwrap(),
                b"payload"
            );
        }
        assert_ne!(
            shell
                .exec("pdftk out.pdf input_pw wrong output bad.pdf")
                .unwrap()
                .exit_code,
            0
        );
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
        input
    );
}

#[test]
fn explicit_pdftk_strengths_without_passwords_and_permission_grants() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        &document(),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (mode, revision) in [("encrypt_40bit", 2), ("encrypt_128bit", 3), ("encrypt_aes128", 4)] {
        for (grant, r2, r3) in [
            ("", -64, -3904),
            ("DegradedPrinting", -60, -3900),
            ("ModifyContents", -56, -2872),
            ("Assembly", -64, -2880),
            ("ModifyAnnotations", -32, -3616),
            ("FillIn", -64, -3648),
            ("CopyContents", -48, -3376),
            ("ScreenReaders", -64, -3392),
            ("AllFeatures", -4, -4),
        ] {
            let allow = if grant.is_empty() {
                String::new()
            } else {
                format!("allow {grant}")
            };
            let result = shell
                .exec(&format!("pdftk in.pdf output out.pdf {mode} {allow}"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let report = shell.exec("qpdf out.pdf --show-encryption").unwrap();
            assert!(
                report.stdout.contains(&format!(
                    "R = {revision}\nP = {}\n",
                    if revision == 2 { r2 } else { r3 }
                )),
                "{mode} {grant}: {}",
                report.stdout
            );
        }
    }
}

#[test]
fn pdftk_strengths_apply_to_burst_and_preserve_existing_output_on_limit_failure() {
    for (mode, revision) in [("encrypt_40bit", 2), ("encrypt_128bit", 3), ("encrypt_aes128", 4)] {
        let fs = Arc::new(MemoryVfs::new());
        let input = document();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let burst = shell
            .exec(&format!(
                "pdftk in.pdf burst output page_%04d.pdf {mode} user_pw reader"
            ))
            .unwrap();
        assert_eq!(burst.exit_code, 0, "{}", burst.stderr);
        let report = shell
            .exec("qpdf page_0001.pdf --password=reader --show-encryption")
            .unwrap();
        assert!(
            report.stdout.contains(&format!("R = {revision}\n")),
            "{}",
            report.stdout
        );
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.pdf",
            b"existing output",
            &Default::default(),
        ))
        .unwrap();
        shell.set_limits(safe_bash_rust::ShellLimits {
            max_output_bytes: input.len(),
            ..Default::default()
        });
        let result = shell
            .exec(&format!(
                "pdftk in.pdf output out.pdf {mode} user_pw reader"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"existing output"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
    }
}
