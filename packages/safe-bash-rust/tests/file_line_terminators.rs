use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, Shell, ShellLimits, ShellOptions};

fn shell(bytes: &[u8]) -> Shell {
    let (base, _) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        base.fs().as_ref(),
        b"/a",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        base.fs().clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn text_terminators_match_recorded_file_545_results() {
    // Recorded file/libmagic 5.45 results, LC_ALL=C, TZ=UTC. No host tool in CI.
    for (text, suffix) in [
        (
            "Hello world.\r\nSecond line.\r\n",
            ", with CRLF line terminators",
        ),
        (
            "hello\rworld\nlast\r\n",
            ", with CRLF, CR, LF line terminators",
        ),
        ("hello", ", with no line terminators"),
        ("hello\n", ""),
        ("a\rb\r", ", with CR line terminators"),
        ("a\r\nb\rc", ", with CRLF, CR line terminators"),
        ("a\r\nb\n", ", with CRLF, LF line terminators"),
        ("a\rb\n", ", with CR, LF line terminators"),
        // A final CR without a following byte is not counted by libmagic.
        ("hello\r", ", with no line terminators"),
        ("hello\nworld\r", ""),
    ] {
        for operand in ["a", "- <a", "-"] {
            let mut shell = shell(text.as_bytes());
            for (args, expected) in [
                ("-b", format!("ASCII text{suffix}\n")),
                ("-bi", "text/plain; charset=us-ascii\n".to_owned()),
                ("-b --mime-type", "text/plain\n".to_owned()),
                ("-b --mime-encoding", "us-ascii\n".to_owned()),
            ] {
                let command = format!("file {args} {operand}");
                // One-byte chunks put CR and LF in separate stream chunks.
                let result = shell
                    .exec_with_stream(&command, text.bytes().map(|byte| Ok(vec![byte])))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {result:?}");
                assert_eq!(result.stdout, expected, "{text:?}: {command}");
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
            }
            assert_eq!(shell.exec("cat a").unwrap().stdout, text);
        }
    }
}

#[test]
fn terminators_are_detected_after_text_decoding() {
    for (bytes, description, encoding) in [
        ("café\r\n".as_bytes(), "Unicode text, UTF-8", "utf-8"),
        (b"caf\xe9\r\n", "ISO-8859 text", "iso-8859-1"),
        (
            b"\xff\xfeh\0i\0\r\0\n\0",
            "Unicode text, UTF-16, little-endian",
            "utf-16le",
        ),
        (
            b"\xfe\xff\0h\0i\0\r\0\n",
            "Unicode text, UTF-16, big-endian",
            "utf-16be",
        ),
    ] {
        let result = shell(bytes).exec("file -b a; file -bi a").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(
            result.stdout,
            format!("{description}, with CRLF line terminators\ntext/plain; charset={encoding}\n")
        );
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn terminators_use_only_the_bounded_sample() {
    for (size, suffix) in [(6, "no"), (7, "CRLF")] {
        let bytes = &b"hello\r\nrest\n"[..size];
        let input = bytes
            .iter()
            .map(|&byte| Ok(vec![byte]))
            .chain(std::iter::from_fn(|| panic!("read past sample")));
        let mut shell = shell(bytes);
        shell.set_limits(ShellLimits {
            max_input_bytes: size,
            ..Default::default()
        });
        let result = shell
            .exec_with_stream(&format!("file -b -Pbytes={size} -"), input)
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(
            result.stdout,
            format!("ASCII text, with {suffix} line terminators\n")
        );
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
