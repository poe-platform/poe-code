use super::{Objects, Value};
use crate::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::borrow::Cow;

#[test]
fn reader_uses_effective_caller_limits_before_indexing() {
    let bytes = super::empty_pdf(4096).unwrap();
    for (input, memory, expected) in [
        (100 * 1024 * 1024, 512 * 1024 * 1024, 100 * 1024 * 1024),
        (8192, 2048, 2048),
        (8192, 0, 8192),
    ] {
        let limits = crate::ShellLimits {
            max_input_bytes: input,
            max_memory_bytes: memory,
            ..Default::default()
        };
        assert_eq!(Objects::new(&bytes, &limits).remaining_bytes, expected);
        let (objects, _) = super::index(&bytes, "", true, &limits).unwrap();
        assert_eq!(objects.remaining_bytes, expected);
        let (objects, _) = super::pdf_repair::recover(&bytes, Some(""), true, &limits).unwrap();
        assert!(objects.remaining_bytes <= expected);
        assert!(objects.remaining_bytes > expected - 1024);
    }
}

#[test]
fn borrowed_unfiltered_streams_charge_the_remaining_byte_budget() {
    let bytes = b"raw image bytes";
    let dict = Value::Dict(Vec::new());
    let mut objects = Objects::new(bytes, &Default::default());
    objects.remaining_bytes = bytes.len() - 1;
    assert!(objects.decode(&dict, Cow::Borrowed(bytes)).is_none());
    objects.remaining_bytes = bytes.len();
    assert!(
        matches!(objects.decode(&dict, Cow::Borrowed(bytes)), Some(Cow::Borrowed(data)) if data == bytes)
    );
    assert_eq!(objects.remaining_bytes, 0);
    assert!(objects.decode(&dict, Cow::Borrowed(b"x")).is_none());
}

#[test]
fn qpdf_rewrite_honors_caller_decode_budget_without_publishing_partial_output() {
    let payload = vec![b'x'; 4096];
    let encoded = crate::commands::codecs::zlib_compress(&payload);
    let mut input = b"%PDF-1.4\n".to_vec();
    let mut rows = vec![(0, 0, 65535)];
    for body in [
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] /Contents 4 0 R >>".to_vec(),
        [
            format!(
                "<< /Length {} /Filter /FlateDecode >>\nstream\n",
                encoded.len()
            )
            .into_bytes(),
            encoded,
            b"\nendstream".to_vec(),
        ]
        .concat(),
    ] {
        rows.push((1, input.len(), 0));
        input.extend_from_slice(format!("{} 0 obj\n", rows.len() - 1).as_bytes());
        input.extend_from_slice(&body);
        input.extend_from_slice(b"\nendobj\n");
    }
    let xref = input.len();
    input.extend_from_slice(b"xref\n0 5\n0000000000 65535 f \n");
    for (_, offset, _) in rows.into_iter().skip(1) {
        input.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    input.extend_from_slice(
        format!("trailer << /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").as_bytes(),
    );
    assert!(input.len() < 2048);
    for (input_limit, memory_limit, succeeds) in [
        (2048, 65536, false),
        (8192, 65536, true),
        (8192, 2048, false),
    ] {
        let (mut shell, _) = crate::Shell::with_memory_fs();
        shell.exec("cd /").unwrap();
        shell.set_limits(crate::ShellLimits {
            max_input_bytes: input_limit,
            max_output_bytes: 16384,
            max_memory_bytes: memory_limit,
            ..Default::default()
        });
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), input.as_slice()),
            (b"/out.pdf", b"KEEP"),
        ] {
            run_fuse_future(write_fuse_file(
                shell.fs().as_ref(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let result = shell
            .exec("qpdf in.pdf --stream-data=uncompress out.pdf")
            .unwrap();
        assert_eq!(
            result.exit_code == 0,
            succeeds,
            "{input_limit}/{memory_limit}: {}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
        let output = run_fuse_future(read_fuse_file(
            shell.fs().as_ref(),
            b"/out.pdf",
            &Default::default(),
        ))
        .unwrap();
        if succeeds {
            assert!(
                output
                    .windows(payload.len())
                    .any(|window| window == payload)
            );
        } else {
            assert_eq!(output, b"KEEP");
            assert!(result.stdout.is_empty());
        }
    }
}
