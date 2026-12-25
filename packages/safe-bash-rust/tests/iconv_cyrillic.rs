use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn iconv_converts_iso8859_5_natively() {
    // Recorded Debian glibc 2.42 iconv pair: UTF-8 d0 af <-> ISO-8859-5 cf.
    for (from, to, input, expected) in [
        (
            "UTF-8",
            "ISO-8859-5",
            b"\xd0\xaf".as_slice(),
            b"\xcf".as_slice(),
        ),
        ("ISO-8859-5", "UTF-8", b"\xcf", b"\xd0\xaf"),
        ("ASCII", "ISO-8859-5", b"A\0\n", b"A\0\n"),
        ("ISO-8859-5", "ASCII", b"A\0\n", b"A\0\n"),
        ("ISO-8859-5", "UTF-16LE", b"\xcf", b"\x2f\x04"),
        ("UTF-16BE", "ISO-8859-5", b"\x04\x2f", b"\xcf"),
        ("ISO-8859-1", "UTF-8", b"\xe9", b"\xc3\xa9"),
        ("UTF-8", "ISO-8859-1", b"\xc3\xa9", b"\xe9"),
        ("UTF-8", "ASCII", b"hello", b"hello"),
        ("UTF-8", "UTF-8", b"\xd0\xaf", b"\xd0\xaf"),
        ("UTF-8", "ISO-8859-5", b"", b""),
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
fn iconv_iso8859_5_rejects_invalid_and_unrepresentable_input() {
    for (from, to, input, expected, diagnostic) in [
        (
            "UTF-8",
            "ISO-8859-5",
            b"A\xffB".as_slice(),
            b"A".as_slice(),
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "ISO-8859-5",
            b"A\xd0",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "UTF-16LE",
            "ISO-8859-5",
            b"A\0\x2f",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "UTF-8",
            "ISO-8859-5",
            b"A\xc3\xa9B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "ISO-8859-5",
            b"A\xf0\x9f\x98\x80B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "ISO-8859-5",
            "ASCII",
            b"A\xcfB",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "ASCII",
            "ISO-8859-5",
            b"A\xcfB",
            b"A",
            "illegal input sequence at position 1",
        ),
        ("UTF-8", "ISO-8859-5//IGNORE", b"A\xffB", b"AB", ""),
        ("UTF-8", "ISO-8859-5//IGNORE", b"A\xc3\xa9B", b"AB", ""),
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
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("iconv -f {from} -t {to} input"))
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
}

#[test]
fn iconv_iso8859_5_maps_all_bytes_and_lists_aliases() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let bytes: Vec<u8> = (0..=255).collect();
    // ISO-8859-5 maps 00..9f identically and a0..ff to these Unicode scalars.
    let unicode = (0..=0x9f).map(char::from).collect::<String>()
        + "\u{a0}ЁЂЃЄЅІЇЈЉЊЋЌ\u{ad}ЎЏАБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдежзийклмнопрстуфхцчшщъыьэюя№ёђѓєѕіїјљњћќ§ўџ";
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
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let listed = shell.exec("iconv --list").unwrap();
    assert_eq!(listed.exit_code, 0);
    for alias in ["ISO-8859-5", "ISO8859-5", "CYRILLIC"] {
        assert!(
            listed
                .stdout
                .lines()
                .any(|line| line == format!("{alias}//"))
        );
        for (command, expected) in [
            (
                format!("iconv -f {} -t UTF-8 input", alias.to_ascii_lowercase()),
                unicode.as_bytes(),
            ),
            (
                format!("iconv -f UTF-8 -t {alias} unicode"),
                bytes.as_slice(),
            ),
        ] {
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stderr, "");
            assert_eq!(
                stream_string_to_bytes(&result.stdout),
                expected,
                "{command}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn iconv_iso8859_5_preserves_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input",
        &[0xcf; 64],
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let command = "iconv -f ISO-8859-5 -t UTF-8 input";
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
