use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn turkish_converts_recorded_bytes_natively() {
    // Recorded Debian glibc 2.42 iconv pair: UTF-8 c4 9e <-> ISO-8859-9 d0.
    for (from, to, input, expected) in [
        (
            "UTF-8",
            "ISO-8859-9",
            b"\xc4\x9e".as_slice(),
            b"\xd0".as_slice(),
        ),
        ("ISO-8859-9", "UTF-8", b"\xd0", b"\xc4\x9e"),
        ("ASCII", "ISO-8859-9", b"A\0\n", b"A\0\n"),
        ("ISO-8859-9", "ASCII", b"A\0\n", b"A\0\n"),
        ("ISO-8859-9", "UTF-16LE", b"\xd0", b"\x1e\x01"),
        ("UTF-16BE", "ISO-8859-9", b"\x01\x1e", b"\xd0"),
        ("ISO-8859-1", "UTF-8", b"\xd0\xe9", b"\xc3\x90\xc3\xa9"),
        ("UTF-8", "ISO-8859-1", b"\xc3\x90\xc3\xa9", b"\xd0\xe9"),
        ("UTF-8", "UTF-8", b"\xc4\x9e", b"\xc4\x9e"),
        ("UTF-8", "ISO-8859-9", b"", b""),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input",
            input,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C.UTF-8".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        for output in ["", "-o converted"] {
            let result = shell
                .exec(&format!("iconv -f {from} -t {to} {output} input"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{from} -> {to}: {result:?}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            let stdout = if output.is_empty() {
                result.stdout
            } else {
                assert_eq!(result.stdout, "");
                shell.exec("cat converted").unwrap().stdout
            };
            assert_eq!(stream_string_to_bytes(&stdout), expected, "{from} -> {to}");
        }
    }
}

#[test]
fn turkish_maps_every_byte_and_lists_aliases() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let bytes: Vec<u8> = (0..=255).collect();
    // ISO-8859-9 keeps the C1 controls; Windows-1254 would decode 80 as the euro sign.
    let unicode = (0..=0x9f).map(char::from).collect::<String>()
        + "\u{a0}¡¢£¤¥¦§¨©ª«¬\u{ad}®¯°±²³´µ¶·¸¹º»¼½¾¿ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏĞÑÒÓÔÕÖ×ØÙÚÛÜİŞßàáâãäåæçèéêëìíîïğñòóôõö÷øùúûüışÿ";
    for (path, data) in [
        (b"/input".as_slice(), bytes.as_slice()),
        (b"/unicode", unicode.as_bytes()),
    ] {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            path,
            data,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (command, expected) in [
        ("iconv -f ISO-8859-9 -t UTF-8 /input", unicode.as_bytes()),
        ("iconv -f UTF-8 -t ISO-8859-9 /unicode", bytes.as_slice()),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(stream_string_to_bytes(&result.stdout), expected);
        assert!(!result.used_typescript_bridge);
    }
    let list = shell.exec("iconv --list").unwrap();
    assert_eq!(list.exit_code, 0);
    for alias in ["ISO-8859-9", "ISO8859-9", "LATIN5", "LATIN-5"] {
        assert!(list.stdout.lines().any(|line| line == format!("{alias}//")));
        let result = shell
            .exec(&format!(
                "printf '\\320' | iconv -f {} -t UTF-8",
                alias.to_ascii_lowercase()
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "Ğ");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn turkish_rejects_invalid_and_unrepresentable_input() {
    for (from, to, input, expected, diagnostic) in [
        (
            "UTF-8",
            "ISO-8859-9",
            b"A\xffB".as_slice(),
            b"A".as_slice(),
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "ISO-8859-9",
            b"A\xc4",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "UTF-16LE",
            "ISO-8859-9",
            b"A\0\x1e",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "UTF-8",
            "ISO-8859-9",
            b"A\xe2\x82\xacB",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "ISO-8859-9",
            b"A\xf0\x9f\x98\x80B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "ISO-8859-9",
            "ASCII",
            b"A\xd0B",
            b"A",
            "illegal input sequence at position 1",
        ),
        ("UTF-8", "ISO-8859-9//IGNORE", b"A\xffB", b"AB", ""),
        ("UTF-8", "ISO-8859-9//IGNORE", b"A\xc3\x90B", b"AB", ""),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input",
            input,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("iconv -f {from} -t {to} /input"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{result:?}"
        );
        if diagnostic.is_empty() {
            assert_eq!(result.stderr, "");
        } else {
            assert!(result.stderr.contains(diagnostic), "{result:?}");
        }
        assert!(!result.used_typescript_bridge);
    }
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // These Latin-1 letters occupy the six Turkish replacement positions.
    for displaced in ['Ð', 'Ý', 'Þ', 'ð', 'ý', 'þ'] {
        let result = shell
            .exec(&format!(
                "printf '{displaced}' | iconv -f UTF-8 -t ISO-8859-9"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            "iconv: illegal input sequence at position 0\n"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn turkish_preserves_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input",
        &[0xd0; 64],
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let command = "iconv -f ISO-8859-9 -t UTF-8 /input";
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_input_bytes: 32,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 64,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 32,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell.exec(command).unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
    }
    shell.set_limits(ShellLimits::default());
    let token = CancellationToken::new();
    token.cancel();
    let error = shell
        .exec_cancellable(command, ExecOptions::default(), token)
        .unwrap_err();
    assert!(error.contains("cancelled"), "{error}");
}
