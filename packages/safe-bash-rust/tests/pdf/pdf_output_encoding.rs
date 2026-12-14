use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn setup(text: &str) -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    let content = format!("BT /F1 12 Tf 10 50 Td <{text}> Tj ET");
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>".to_string(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".to_string(),
        format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
    ];
    let mut pdf = "%PDF-1.4\n".to_string();
    let mut xref = "xref\n0 6\n0000000000 65535 f \n".to_string();
    for (i, object) in objects.iter().enumerate() {
        xref.push_str(&format!("{:010} 00000 n \n", pdf.len()));
        pdf.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let offset = pdf.len();
    pdf.push_str(&xref);
    pdf.push_str(&format!(
        "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{offset}\n%%EOF"
    ));
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        pdf.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

#[test]
fn legacy_output_encodings_match_recorded_poppler_bytes() {
    let (mut shell, fs) = setup("43616665e920a920c620df2099");
    let utf8 = "Cafeé © Æ ß ™\n\n";
    for (encoding, expected) in [
        ("Latin1", b"Cafe\xe9 \xa9 \xc6 \xdf TM\n\n".to_vec()),
        ("ASCII7", b"Cafee (c) AE  TM\n\n".to_vec()),
        ("UTF-8", utf8.as_bytes().to_vec()),
        (
            "UTF-16",
            utf8.encode_utf16().flat_map(u16::to_be_bytes).collect(),
        ),
        // These names retain the existing TypeScript command's UTF-8 behavior.
        ("Symbol", utf8.as_bytes().to_vec()),
        ("ZapfDingbats", utf8.as_bytes().to_vec()),
    ] {
        for destination in ["-", "/output"] {
            let result = shell
                .exec(&format!(
                    "pdftotext -enc {encoding} -nopgbrk /input.pdf {destination}"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{encoding}: {}", result.stderr);
            let bytes = if destination == "-" {
                safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout)
            } else {
                assert!(result.stdout.is_empty());
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default()))
                    .unwrap()
            };
            assert_eq!(bytes, expected, "{encoding} {destination}");
        }
    }
}

#[test]
fn unsupported_encoding_preserves_destination() {
    let (mut shell, fs) = setup("43616665e920a920c620df2099");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/output",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("pdftotext -enc DefinitelyUnsupported /input.pdf /output")
        .unwrap();
    assert_eq!(result.exit_code, 99);
    assert!(result.stdout.is_empty());
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default())).unwrap(),
        b"KEEP"
    );
    assert_eq!(shell.exec("pdftotext /input.pdf -").unwrap().exit_code, 0);
}

#[test]
fn encoded_output_limit_preserves_destination_and_allows_recovery() {
    let (mut shell, fs) = setup(&"a9".repeat(25));
    // Copyright symbols expand from 50 UTF-8 bytes to 75 ASCII7 bytes.
    shell.set_limits(safe_bash_rust::budget::ShellLimits {
        max_output_bytes: 64,
        ..Default::default()
    });
    for destination in ["-", "/output"] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/output",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!(
                "pdftotext -enc ASCII7 -nopgbrk /input.pdf {destination}"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0);
        assert!(result.stdout.is_empty());
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
    shell.set_limits(safe_bash_rust::budget::ShellLimits {
        max_output_bytes: 77,
        ..Default::default()
    });
    let result = shell
        .exec("pdftotext -enc ASCII7 -nopgbrk /input.pdf -")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, format!("{}\n\n", "(c)".repeat(25)));
}

#[test]
fn compatibility_mappings_precede_ascii_decomposition() {
    let (mut shell, fs) = setup("bcbdbeae95b7c6e691789292789394969785a0e9df80");
    for (encoding, expected) in [
        (
            "ASCII7",
            b"1/41/23/4(R)**AEae`x''x\"\"---... e\n\n".as_slice(),
        ),
        (
            "Latin1",
            b"\xbc\xbd\xbe\xae\xb7\xb7\xc6\xe6`x''x\"\"---... \xe9\xdf\n\n".as_slice(),
        ),
    ] {
        let result = shell
            .exec(&format!(
                "pdftotext -enc {encoding} -nopgbrk /input.pdf /output"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default())).unwrap(),
            expected,
            "{encoding}"
        );
    }
}
