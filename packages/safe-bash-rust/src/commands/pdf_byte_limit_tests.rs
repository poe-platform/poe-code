use super::{Objects, Value};
use crate::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::borrow::Cow;

#[test]
fn reader_uses_effective_caller_limits_before_indexing() {
    let bytes = super::empty_pdf(4096).unwrap();
    for (input, memory, expected) in [
        (100 * 1024 * 1024, 512 * 1024 * 1024, 512 * 1024 * 1024),
        (8192, 2048, 2048),
        (8192, 0, 0),
    ] {
        let limits = crate::ShellLimits {
            max_input_bytes: input,
            max_memory_bytes: memory,
            ..Default::default()
        };
        assert_eq!(Objects::new(&bytes, &limits).remaining_bytes, expected);
        if memory == 0 {
            assert!(super::index(&bytes, "", true, &limits).is_err());
            assert!(super::pdf_repair::recover(&bytes, Some(""), true, &limits).is_err());
            continue;
        }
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
    let payload = [b"0 0 1 rg 0 0 10 10 re f\n%".as_slice(), &vec![b'x'; 4096], b"\n"].concat();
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
    let mut malformed = input.clone();
    let checksum = malformed.windows(b"\nendstream".len()).position(|w| w == b"\nendstream").unwrap() - 1;
    malformed[checksum] ^= 1;
    for (input, input_limit, memory_limit, expected_error) in [
        (&input, 2048, 65536, ""),
        (&input, 8192, 65536, ""),
        (&input, 8192, 2048, "qpdf: PDF decoded byte limit exceeded\n"),
        (&input, 8192, 0, "qpdf: PDF decoded byte limit exceeded\n"),
        (&malformed, 8192, 65536, "qpdf: invalid PDF object graph\n"),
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
            (result.exit_code, result.stderr.as_str()),
            (if expected_error.is_empty() { 0 } else { 2 }, expected_error),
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
        if expected_error.is_empty() {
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

#[test]
fn filter_byte_limits_are_distinct_from_malformed_data_at_the_boundary() {
    let lzw = |codes: &[u64]| {
        let mut bits = terminal_png_rust::lzw::MsbBitWriter::new();
        for &code in codes { bits.write_bits(code, 9); }
        bits.finish()
    };
    let flate = crate::commands::codecs::zlib_compress(b"AAA");
    let mut bad_checksum = flate.clone();
    *bad_checksum.last_mut().unwrap() ^= 1;
    for (filter, bytes, limit, succeeds, exceeded) in [
        ("", b"AAA".to_vec(), 2, false, true),
        ("", b"AAA".to_vec(), 3, true, false),
        ("/FlateDecode", flate.clone(), 2, false, true),
        ("/FlateDecode", flate.clone(), 3, true, false),
        ("/FlateDecode", bad_checksum, 3, false, false),
        ("/FlateDecode", vec![0x78, 0x9c, 0x07], 0, false, false),
        ("/FlateDecode", flate[2..flate.len() - 4].to_vec(), 2, false, true),
        ("/FlateDecode", crate::commands::codecs::gzip_compress(b"AAA"), 2, false, true),
        ("/LZWDecode", lzw(&[256, 65, 258, 257]), 2, false, true),
        ("/LZWDecode", lzw(&[256, 65, 258, 257]), 3, true, false),
        ("/LZWDecode", lzw(&[65, 256, 258]), 1, false, false),
        ("/ASCIIHexDecode", b"414141>".to_vec(), 2, false, true),
        ("/ASCIIHexDecode", b"414141>".to_vec(), 3, true, false),
        ("/ASCIIHexDecode", b"41z".to_vec(), 1, false, false),
        ("/ASCII85Decode", b"z~>".to_vec(), 3, false, true),
        ("/ASCII85Decode", b"z~>".to_vec(), 4, true, false),
        ("/ASCII85Decode", b"!~>".to_vec(), 0, false, false),
        ("/RunLengthDecode", vec![254, b'A', 128], 2, false, true),
        ("/RunLengthDecode", vec![254, b'A', 128], 3, true, false),
        ("[/ASCIIHexDecode /ASCIIHexDecode]", b"34313e>".to_vec(), 3, false, true),
        ("[/ASCIIHexDecode /ASCIIHexDecode]", b"34313e>".to_vec(), 4, true, false),
    ] {
        let dict = if filter.is_empty() { "<< >>".into() } else { format!("<< /Filter {filter} >>") };
        let dict = super::Cursor(dict.as_bytes()).value(0, &mut super::Tokens::new(100), false).unwrap();
        let mut objects = Objects::new(&bytes, &Default::default());
        objects.remaining_bytes = limit;
        assert_eq!(objects.decode(&dict, Cow::Borrowed(&bytes)).is_some(), succeeds, "{filter}: {limit}");
        assert_eq!(objects.decoded_byte_limit_exceeded, exceeded, "{filter}: {limit}");
    }
}

#[test]
fn predictor_byte_limit_survives_a_later_decode() {
    let bytes = crate::commands::codecs::zlib_compress(b"AAA");
    for (columns, limit) in [(4, 3), (2, 3)] {
        let dict = format!("<< /Filter /FlateDecode /DecodeParms << /Predictor 2 /Columns {columns} >> >>");
        let dict = super::Cursor(dict.as_bytes()).value(0, &mut super::Tokens::new(100), false).unwrap();
        let mut objects = Objects::new(&bytes, &Default::default());
        objects.qpdf = true;
        objects.remaining_bytes = limit;
        assert!(objects.decode(&dict, Cow::Borrowed(&bytes)).is_none());
        assert!(objects.decoded_byte_limit_exceeded);
        assert!(objects.decode(&Value::Dict(Vec::new()), Cow::Borrowed(b"")).is_some());
        assert!(objects.decoded_byte_limit_exceeded);
    }
}

#[test]
fn compressed_indexes_and_recovered_object_streams_keep_the_byte_limit_cause() {
    use super::pdf_rewrite::{PageEdits, rewrite};
    let input = super::pdf_copy::write_objects(&[
        format!("<< /Type /Catalog /Pages 2 0 R /Padding ({}) >>", "A".repeat(4096)).into_bytes(),
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>".to_vec(),
    ], 16384).unwrap();
    let packed = rewrite(&input, &PageEdits { qpdf: true, generate_object_streams: true, ..Default::default() },
        &[], &[], &[], |_| None, 16384, &Default::default()).unwrap();
    let mut recovered = packed.clone();
    recovered.extend_from_slice(b"\nstartxref\n0\n%%EOF\n");
    for bytes in [&packed, &recovered] {
        for memory in [16, 2048, 65536] {
            if memory == 16 && bytes == &recovered { continue; }
            let limits = crate::ShellLimits { max_input_bytes: 65536, max_memory_bytes: memory, ..Default::default() };
            let result = rewrite(bytes, &PageEdits { qpdf: true, ..Default::default() },
                &[], &[], &[], |_| None, 16384, &limits);
            if memory == 65536 {
                assert!(result.is_ok(), "{result:?}");
            } else {
                assert_eq!(result.unwrap_err(), "PDF decoded byte limit exceeded", "memory={memory}, recovered={}", bytes == &recovered);
            }
        }
    }
}
