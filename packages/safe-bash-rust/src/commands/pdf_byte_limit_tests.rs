use super::{Objects, Value};
use crate::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::borrow::Cow;

#[test]
fn input_cap_failure_releases_pdf_collection_reservations() {
    let (shell, _) = crate::Shell::with_memory_fs();
    let fs = shell.fs().as_ref();
    run_fuse_future(write_fuse_file(fs, b"/in", b"operand", &Default::default())).unwrap();
    for limit in [0, 1, 6, 7, 8] {
        let budget = crate::ExecutionBudget::new(crate::ShellLimits {
            max_input_bytes: limit, ..Default::default()
        }, None);
        let held = budget.alloc_guard.scope();
        held.reserve(32).unwrap();
        {
            let memory = budget.alloc_guard.scope();
            let result = super::collect_operand(fs, &budget, &memory, "/in");
            if limit < 7 {
                let error = crate::ShellLimits::limit_error("maxInputBytes", limit);
                assert_eq!(result.unwrap_err(), error);
                assert_eq!(budget.check_exceeded().unwrap_err(), error);
            } else {
                assert_eq!(result.unwrap(), b"operand");
                assert!(budget.check_exceeded().is_ok());
            }
        }
        assert_eq!(budget.alloc_guard.current_bytes(), 32);
    }
}

#[test]
fn operand_collection_retires_chunks_and_replaced_capacity() {
    let (shell, _) = crate::Shell::with_memory_fs();
    let fs = shell.fs().as_ref();
    for size in [0, 1, 4096, 4097, 8192, 8193, 12288, 16385] {
        let input = vec![b'x'; size];
        run_fuse_future(write_fuse_file(fs, b"/in", &input, &Default::default())).unwrap();
        let budget = crate::ExecutionBudget::new(crate::ShellLimits {
            max_memory_bytes: 65536,
            ..Default::default()
        }, None);
        let held = budget.alloc_guard.scope();
        held.reserve(32).unwrap();
        let memory = budget.alloc_guard.scope();
        let output = super::collect_operand(fs, &budget, &memory, "/in").unwrap();
        assert_eq!(output, input);
        assert_eq!(budget.alloc_guard.current_bytes(), 32 + output.capacity(), "size={size}");
        drop(output);
        drop(memory);
        assert_eq!(budget.alloc_guard.current_bytes(), 32);
    }
}

#[test]
fn operand_collection_admits_old_new_and_chunk_overlap() {
    let (shell, _) = crate::Shell::with_memory_fs();
    let fs = shell.fs().as_ref();
    for (size, peak, capacity) in [(12288, 28672, 16384), (69632, 200704, 131072)] {
        let input = vec![b'x'; size];
        run_fuse_future(write_fuse_file(fs, b"/in", &input, &Default::default())).unwrap();
        // Retain the old allocation, its replacement, and a 4 KiB read.
        for limit in [peak - 1, peak] {
            let budget = crate::ExecutionBudget::new(crate::ShellLimits {
                max_memory_bytes: limit + 32,
                ..Default::default()
            }, None);
            let held = budget.alloc_guard.scope();
            held.reserve(32).unwrap();
            let memory = budget.alloc_guard.scope();
            let result = super::collect_operand(fs, &budget, &memory, "/in");
            if limit == peak {
                assert_eq!(result.unwrap(), input);
                assert_eq!(budget.alloc_guard.current_bytes(), 32 + capacity);
            } else {
                assert!(result.is_err());
                assert!(memory.failed());
                assert_eq!(budget.alloc_guard.current_bytes(), 32);
            }
            drop(memory);
            assert_eq!(budget.alloc_guard.current_bytes(), 32);
        }
    }
}

#[test]
fn operand_collection_preserves_small_and_growth_boundary_allowances() {
    let (shell, _) = crate::Shell::with_memory_fs();
    let fs = shell.fs().as_ref();
    // Peak allowances of the original 4 KiB collector, including reallocation.
    for (size, limit) in [
        (0, 0), (1, 2), (4096, 8192), (4097, 12289), (8192, 16384),
        (12288, 28672), (65536, 102400), (65537, 196609), (131072, 200704),
    ] {
        let input = vec![b'x'; size];
        run_fuse_future(write_fuse_file(fs, b"/in", &input, &Default::default())).unwrap();
        let budget = crate::ExecutionBudget::new(crate::ShellLimits {
            max_memory_bytes: limit + 32, ..Default::default()
        }, None);
        let held = budget.alloc_guard.scope();
        held.reserve(32).unwrap();
        let memory = budget.alloc_guard.scope();
        let output = super::collect_operand(fs, &budget, &memory, "/in").unwrap();
        assert_eq!(output, input, "size={size}, limit={limit}");
        assert_eq!(budget.alloc_guard.current_bytes(), 32 + output.capacity());
        drop(output);
        drop(memory);
        assert_eq!(budget.alloc_guard.current_bytes(), 32);
    }
}

#[test]
fn operand_collection_short_reads_keep_the_low_memory_growth_sequence() {
    use crate::vfs::fuse::*;
    struct ShortReads<'a> {
        inner: &'a dyn FuseFileSystem,
        guard: crate::budget::AllocationGuard,
    }
    macro_rules! delegate {
        ($($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty;)*) => {$(
            fn $name(&self, $($arg: $ty),*) -> $ret { self.inner.$name($($arg),*) }
        )*};
    }
    impl FuseFileSystem for ShortReads<'_> {
        delegate! {
            root() -> FuseInode;
            destroy() -> FuseFuture<'_, ()>;
            lookup(parent: FuseInode, name: &[u8], options: &FuseOptions<'_>) -> Result<FuseEntry, String>;
            forget(ino: FuseInode, count: u64) -> Result<(), String>;
            access(ino: FuseInode, mask: u32, options: &FuseAccessOptions<'_>) -> Result<(), String>;
            getattr(ino: FuseInode, fh: Option<FuseFileHandle>, options: &FuseGetattrOptions<'_>) -> Result<FuseStat, String>;
            file_info(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseFileInfo, String>;
            seek_end(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<u64, String>;
            probe_read(ino: FuseInode, fh: FuseFileHandle, options: &FuseOptions<'_>) -> Result<FuseReadiness, String>;
            write(ino: FuseInode, fh: FuseFileHandle, offset: u64, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<usize, String>;
            append(ino: FuseInode, fh: FuseFileHandle, bytes: &[u8], options: &FuseMutationOptions<'_>) -> Result<FuseAppendResult, String>;
            release(ino: FuseInode, fh: FuseFileHandle, options: &FuseReleaseOptions) -> Result<(), String>;
            readlink(ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String>;
            opendir(ino: FuseInode, options: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String>;
            readdir(ino: FuseInode, dh: FuseDirectoryHandle, offset: u64, max_entries: usize, options: &FuseOptions<'_>) -> Result<FuseDirectoryPage, String>;
            releasedir(ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String>;
        }
        fn open<'a>(&'a self, ino: FuseInode, open: &'a FuseOpenOptions, options: &'a FuseMutationOptions<'a>) -> FuseFuture<'a, FuseFileHandle> {
            self.inner.open(ino, open, options)
        }
        fn read(&self, ino: FuseInode, fh: FuseFileHandle, offset: u64, size: usize, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
            assert!(self.guard.current_bytes() >= 32 + size, "reserve before reading");
            self.inner.read(ino, fh, offset, size.min(17003), options)
        }
    }
    let (shell, _) = crate::Shell::with_memory_fs();
    let input = vec![b'x'; 65536];
    run_fuse_future(write_fuse_file(shell.fs().as_ref(), b"/in", &input, &Default::default())).unwrap();
    let budget = crate::ExecutionBudget::new(crate::ShellLimits {
        max_memory_bytes: 102400 + 32, ..Default::default()
    }, None);
    let held = budget.alloc_guard.scope();
    held.reserve(32).unwrap();
    let memory = budget.alloc_guard.scope();
    let fs = ShortReads { inner: shell.fs().as_ref(), guard: budget.alloc_guard.clone() };
    let output = super::collect_operand(&fs, &budget, &memory, "/in").unwrap();
    assert_eq!(output, input);
    assert_eq!(budget.alloc_guard.current_bytes(), 32 + output.capacity());
    drop(output);
    drop(memory);
    assert_eq!(budget.alloc_guard.current_bytes(), 32);
}

#[test]
fn operand_collection_commands_inspect_multichunk_inputs_with_bounded_memory() {
    for size in [12288, 32768, 65537] {
        let input = super::pdf_copy::write_objects("1.7", &[
            b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
            b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_vec(),
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] /Contents 4 0 R >>".to_vec(),
            [format!("<< /Length {size} >>\nstream\n").into_bytes(), vec![b' '; size], b"\nendstream".to_vec()].concat(),
        ], size + 4096).unwrap();
        let (shell, _) = crate::Shell::with_memory_fs();
        let fs = shell.fs().as_ref();
        run_fuse_future(write_fuse_file(fs, b"/in.pdf", &input, &Default::default())).unwrap();
        for (command, option, expected) in [
            ("qpdf", "--show-npages", "1\n"),
            ("pdftk", "dump_data", "NumberOfPages: 1\n"),
        ] {
            for memory_limit in [16384, size * 8 + 65536] {
                let budget = crate::ExecutionBudget::new(crate::ShellLimits {
                    max_input_bytes: input.len(),
                    max_memory_bytes: memory_limit,
                    ..Default::default()
                }, None);
                let result = super::super::cmd_media_doc(command, &["in.pdf".into(), option.into()], "", "/", fs, &budget);
                if memory_limit == 16384 {
                    assert_ne!(result.exit_code, 0);
                    assert!(result.stderr.contains("working-memory"), "{}", result.stderr);
                    assert!(result.stdout.is_empty());
                } else {
                    assert_eq!(result.exit_code, 0, "{command}/{size}: {}", result.stderr);
                    assert!(result.stderr.is_empty(), "{}", result.stderr);
                    if command == "qpdf" { assert_eq!(result.stdout, expected); }
                    else { assert!(result.stdout.contains(expected), "{}", result.stdout); }
                }
                assert_eq!(budget.alloc_guard.current_bytes(), 0);
                assert_eq!(run_fuse_future(read_fuse_file(fs, b"/in.pdf", &Default::default())).unwrap(), input);
            }
        }
    }
}

#[test]
fn parser_owners_share_host_memory_and_release_on_failure() {
    let bytes = super::empty_pdf(4096).unwrap();
    let guard = crate::budget::AllocationGuard::new(65536);
    let held = guard.scope();
    held.reserve(65000).unwrap();
    {
        let memory = guard.scope();
        assert!(super::index(&bytes, "", true, &Default::default(), Some(memory)).is_err());
    }
    assert_eq!(guard.current_bytes(), 65000);
    drop(held);
    {
        let memory = guard.scope();
        let (objects, _) = super::index(&bytes, "", true, &Default::default(), Some(memory)).unwrap();
        assert!(guard.current_bytes() > bytes.len());
        drop(objects);
    }
    assert_eq!(guard.current_bytes(), 0);
}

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
            assert!(super::index(&bytes, "", true, &limits, None).is_err());
            assert!(super::pdf_repair::recover(&bytes, Some(""), true, &limits, super::Tokens::new(limits.max_pdf_parser_tokens)).is_err());
            continue;
        }
        let (objects, _) = super::index(&bytes, "", true, &limits, None).unwrap();
        assert_eq!(objects.remaining_bytes, expected);
        let (objects, _) = super::pdf_repair::recover(&bytes, Some(""), true, &limits, super::Tokens::new(limits.max_pdf_parser_tokens)).unwrap();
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
        (&input, 2048, 1048576, ""),
        (&input, 8192, 1048576, ""),
        (&input, 8192, 2048, "qpdf: PDF working-memory byte limit exceeded\n"),
        (&input, 8192, 0, "qpdf: PDF working-memory byte limit exceeded\n"),
        (&malformed, 8192, 1048576, "qpdf: invalid PDF object graph\n"),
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
    let input = super::pdf_copy::write_objects("1.7", &[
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

#[test]
fn editing_commands_share_memory_and_retire_success_failure_and_cancel() {
    let mut input = super::pdf_copy::write_objects("1.7", &[
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /Resources << >> /MediaBox [0 0 10 10] >>".to_vec(),
    ], 4096).unwrap();
    // Native PDFtk can preserve identity only when the input already has one.
    let root = input.windows(b"/Root".len()).rposition(|bytes| bytes == b"/Root").unwrap();
    input.splice(root..root, b"/ID [<00112233445566778899aabbccddeeff> <00112233445566778899aabbccddeeff>] ".iter().copied());
    for (command, args) in [
        ("qpdf", vec!["in.pdf", "--rotate=90", "out.pdf"]),
        // Retain identity so repeated output compares memory retirement, not random IDs.
        ("pdftk", vec!["in.pdf", "cat", "1east", "output", "out.pdf", "keep_first_id"]),
    ] {
        let (shell, _) = crate::Shell::with_memory_fs();
        let fs = shell.fs().as_ref();
        let args: Vec<String> = args.into_iter().map(String::from).collect();
        run_fuse_future(write_fuse_file(fs, b"/in.pdf", &input, &Default::default())).unwrap();
        run_fuse_future(write_fuse_file(fs, b"/out.pdf", b"KEEP", &Default::default())).unwrap();
        let budget = crate::ExecutionBudget::new(crate::ShellLimits {
            max_memory_bytes: 8 * 1024 * 1024,
            ..Default::default()
        }, None);
        let held = budget.alloc_guard.scope();
        held.reserve(8 * 1024 * 1024 - 1024).unwrap();
        let failed = super::super::cmd_media_doc(command, &args, "", "/", fs, &budget);
        assert_ne!(failed.exit_code, 0);
        assert!(failed.stderr.contains("working-memory"), "{}", failed.stderr);
        assert_eq!(run_fuse_future(read_fuse_file(fs, b"/out.pdf", &Default::default())).unwrap(), b"KEEP");
        assert_eq!(budget.alloc_guard.current_bytes(), 8 * 1024 * 1024 - 1024);
        drop(held);
        let success = super::super::cmd_media_doc(command, &args, "", "/", fs, &budget);
        assert_eq!(success.exit_code, 0, "{}", success.stderr);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        let output = run_fuse_future(read_fuse_file(fs, b"/out.pdf", &Default::default())).unwrap();
        assert!(output.windows(10).any(|s| s == b"/Rotate 90"));
        let repeated = super::super::cmd_media_doc(command, &args, "", "/", fs, &budget);
        assert_eq!(repeated.exit_code, 0, "{}", repeated.stderr);
        // A successful rewrite may generate fresh document IDs. Cancellation
        // must preserve the most recently published bytes, including those IDs.
        let output = run_fuse_future(read_fuse_file(fs, b"/out.pdf", &Default::default())).unwrap();
        assert!(output.windows(10).any(|s| s == b"/Rotate 90"));
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        budget.cancel_token.cancel();
        assert_ne!(super::super::cmd_media_doc(command, &args, "", "/", fs, &budget).exit_code, 0);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(run_fuse_future(read_fuse_file(fs, b"/out.pdf", &Default::default())).unwrap(), output);
    }
}

#[test]
fn split_and_burst_preserve_all_destinations_when_later_admission_fails() {
    let input = super::pdf_copy::write_objects("1.7", &[
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /Resources << >> /MediaBox [0 0 10 10] >>".to_vec(),
        format!("<< /Type /Page /Parent 2 0 R /Resources << >> /MediaBox [0 0 20 20] /Padding ({}) >>", "X".repeat(2048)).into_bytes(),
    ], 16384).unwrap();
    for (command, args) in [
        ("qpdf", vec!["in.pdf", "--split-pages", "out.pdf"]),
        ("pdftk", vec!["in.pdf", "burst", "output", "out-%d.pdf"]),
    ] {
        let args: Vec<String> = args.into_iter().map(String::from).collect();
        let mut failures = 0;
        let mut successes = 0;
        // Keep the failure sweep and an independently generous success control.
        for maximum in (16384..=262144).step_by(8192).chain([8 * 1024 * 1024]) {
            let (shell, _) = crate::Shell::with_memory_fs();
            let fs = shell.fs().as_ref();
            run_fuse_future(write_fuse_file(fs, b"/in.pdf", &input, &Default::default())).unwrap();
            for path in [b"/out-1.pdf".as_slice(), b"/out-2.pdf", b"/doc_data.txt"] {
                run_fuse_future(write_fuse_file(fs, path, b"KEEP", &Default::default())).unwrap();
            }
            let budget = crate::ExecutionBudget::new(crate::ShellLimits {
                max_memory_bytes: maximum,
                ..Default::default()
            }, None);
            let result = super::super::cmd_media_doc(command, &args, "", "/", fs, &budget);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            if result.exit_code == 0 { successes += 1; continue; }
            failures += 1;
            assert!(result.stderr.contains("working-memory"), "{command}/{maximum}: {}", result.stderr);
            for path in [b"/out-1.pdf".as_slice(), b"/out-2.pdf", b"/doc_data.txt"] {
                assert_eq!(run_fuse_future(read_fuse_file(fs, path, &Default::default())).unwrap(), b"KEEP", "{command}/{maximum}");
            }
        }
        assert!(failures > 0 && successes > 0, "{command}: {failures} failures/{successes} successes");
    }
}

#[test]
fn sequential_stream_compression_reuses_scratch_without_retiring_output() {
    let guard = crate::budget::AllocationGuard::new(16 * 1024 * 1024);
    let held = guard.scope();
    held.reserve(4096).unwrap();
    let memory = Some(guard.scope());
    let mut output = Vec::new();
    for _ in 0..8 {
        super::pdf_rewrite::write_stream(
            &mut output, Value::Dict(Vec::new()), b"q Q", Some(true), 16384, &memory,
        ).unwrap();
        assert!(guard.current_bytes() >= 4096 + output.len());
        assert!(guard.current_bytes() < 65536, "retired compressor remains charged: {}", guard.current_bytes());
    }
    let retained = guard.current_bytes();
    let error = super::pdf_rewrite::write_stream(
        &mut output, Value::Dict(Vec::new()), b"q Q", Some(true), 0, &memory,
    ).unwrap_err();
    assert_eq!(error, "PDF output byte limit exceeded");
    assert!(guard.current_bytes() >= retained);
    assert!(guard.current_bytes() < 65536);
    drop(memory);
    assert_eq!(guard.current_bytes(), 4096);
    drop(held);
    assert_eq!(guard.current_bytes(), 0);
}

#[test]
fn qpdf_and_pdftk_compress_sequential_streams_with_bounded_live_memory() {
    let mut bodies = vec![
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Count 8 /Kids [3 0 R 5 0 R 7 0 R 9 0 R 11 0 R 13 0 R 15 0 R 17 0 R] >>".to_vec(),
    ];
    for page in 0..8 {
        bodies.push(format!("<< /Type /Page /Parent 2 0 R /Resources << >> /MediaBox [0 0 10 10] /Contents {} 0 R >>", 4 + page * 2).into_bytes());
        bodies.push(b"<< /Length 24 >>\nstream\n0 0 1 rg 0 0 10 10 re f\n\nendstream".to_vec());
    }
    let input = super::pdf_copy::write_objects("1.7", &bodies, 16384).unwrap();
    for (command, args) in [
        ("qpdf", vec!["in.pdf", "out.pdf"]),
        ("pdftk", vec!["in.pdf", "output", "out.pdf", "compress"]),
    ] {
        let args: Vec<String> = args.into_iter().map(String::from).collect();
        let (shell, _) = crate::Shell::with_memory_fs();
        let fs = shell.fs().as_ref();
        run_fuse_future(write_fuse_file(fs, b"/in.pdf", &input, &Default::default())).unwrap();
        for (maximum, held_bytes, cancelled, output_limit, succeeds) in [
            (16 * 1024 * 1024, 0, false, 16384, true),
            (16 * 1024 * 1024, 15 * 1024 * 1024, false, 16384, false),
            (1024 * 1024, 0, false, 16384, false),
            (16 * 1024 * 1024, 4096, false, 128, false),
            (16 * 1024 * 1024, 4096, true, 16384, false),
        ] {
            let budget = crate::ExecutionBudget::new(crate::ShellLimits {
                max_memory_bytes: maximum,
                max_output_bytes: output_limit,
                ..Default::default()
            }, None);
            let held = budget.alloc_guard.scope();
            held.reserve(held_bytes).unwrap();
            if cancelled { budget.cancel_token.cancel(); }
            for _ in 0..2 {
                run_fuse_future(write_fuse_file(fs, b"/out.pdf", b"KEEP", &Default::default())).unwrap();
                let result = super::super::cmd_media_doc(command, &args, "", "/", fs, &budget);
                assert_eq!(result.exit_code == 0, succeeds, "{command}/{maximum}/{held_bytes}: {}", result.stderr);
                assert_eq!(budget.alloc_guard.current_bytes(), held_bytes);
                let output = run_fuse_future(read_fuse_file(fs, b"/out.pdf", &Default::default())).unwrap();
                if succeeds {
                    assert_eq!(output.windows(12).filter(|w| *w == b"/FlateDecode").count(), 8);
                    let (mut objects, _) = super::index(&output, "", true, &Default::default(), None).unwrap();
                    for page in 0..8 {
                        let id = (4 + page * 2, 0);
                        let (mut dict, cursor) = objects.object(id).unwrap();
                        let raw = objects.raw_stream(id, &mut dict, cursor).unwrap();
                        assert_eq!(objects.decode(&dict, raw).unwrap().as_ref(), b"0 0 1 rg 0 0 10 10 re f\n");
                    }
                } else {
                    assert_eq!(output, b"KEEP");
                    if !cancelled && output_limit == 16384 {
                        assert!(result.stderr.contains("Memory budget exceeded") || result.stderr.contains("working-memory"), "{}", result.stderr);
                    }
                }
                assert_eq!(run_fuse_future(read_fuse_file(fs, b"/in.pdf", &Default::default())).unwrap(), input);
            }
            drop(held);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}
