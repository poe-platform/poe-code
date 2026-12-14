use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};

fn document(separator: &str, payload: &[u8], compressed: bool) -> Vec<u8> {
    let mut stream = format!(
        "<< /Length {}{} >>\nstream{separator}",
        payload.len(),
        if compressed {
            " /Filter /FlateDecode"
        } else {
            ""
        }
    )
    .into_bytes();
    stream.extend_from_slice(payload);
    stream.extend_from_slice(b"\nendstream");
    let objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>".to_vec(),
        stream,
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_vec(),
    ];
    let mut bytes = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (index, body) in objects.iter().enumerate() {
        offsets.push(bytes.len());
        bytes.extend_from_slice(format!("{} 0 obj\n", index + 1).as_bytes());
        bytes.extend_from_slice(body);
        bytes.extend_from_slice(b"\nendobj\n");
    }
    let xref = bytes.len();
    bytes.extend_from_slice(b"xref\n0 6\n0000000000 65535 f \n");
    for offset in offsets {
        bytes.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    bytes.extend_from_slice(
        format!("trailer << /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").as_bytes(),
    );
    bytes
}

#[test]
fn pdftk_stream_separator_preserves_exact_encoded_payload() {
    // Encoded independently with zlib, not the PDF implementation under test.
    let compressed: &[u8] = &[
        120, 156, 115, 10, 81, 208, 119, 51, 84, 48, 180, 80, 8, 73, 83, 48, 50, 80, 48, 53, 80, 8,
        73, 81, 208, 8, 243, 12, 246, 116, 242, 113, 85, 112, 246, 247, 11, 113, 245, 11, 209, 84,
        8, 201, 82, 112, 13, 1, 0, 237, 248, 10, 240,
    ];
    for payload in [compressed, b" \t\0\r\nPAYLOAD".as_slice()] {
        let is_compressed = payload == compressed;
        for padding in ["", " ", "\t"] {
            for eol in ["\r", "\n", "\r\n"] {
                let input = document(&format!("{padding}{eol}"), payload, is_compressed);
                let (mut shell, fs) = Shell::with_memory_fs();
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/in.pdf",
                    &input,
                    &Default::default(),
                ))
                .unwrap();
                let result = shell.exec("pdftk /in.pdf output /out.pdf").unwrap();
                assert_eq!(result.exit_code, 0, "{padding:?}{eol:?}: {result:?}");
                let output =
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                        .unwrap();
                let start = output
                    .windows(7)
                    .position(|bytes| bytes == b"stream\n")
                    .unwrap()
                    + 7;
                assert_eq!(
                    &output[start..start + payload.len()],
                    payload,
                    "{padding:?}{eol:?}"
                );
                assert!(output[start + payload.len()..].starts_with(b"\nendstream"));
                if is_compressed {
                    let text = shell.exec("pdftotext /out.pdf -").unwrap();
                    assert_eq!(text.exit_code, 0, "{text:?}");
                    assert!(text.stdout.contains("VISIBLE CONTENT"), "{text:?}");
                }
            }
        }
    }
}
