use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn cp1252_converts_recorded_bytes_natively() {
    // Debian glibc 2.42 iconv: UTF-8 e2 82 ac <-> CP1252 80.
    for (from, to, input, expected) in [
        (
            "UTF-8",
            "CP1252",
            b"\xe2\x82\xac".as_slice(),
            b"\x80".as_slice(),
        ),
        ("CP1252", "UTF-8", b"\x80", b"\xe2\x82\xac"),
        ("CP1252", "UTF-16LE", b"\x80", b"\xac\x20"),
        ("UTF-16BE", "CP1252", b"\x20\xac", b"\x80"),
        ("ASCII", "CP1252", b"A\0\n", b"A\0\n"),
        ("CP1252", "ASCII", b"A\0\n", b"A\0\n"),
        ("ISO-8859-1", "UTF-8", b"\x80\xe9", b"\xc2\x80\xc3\xa9"),
        ("UTF-8", "ISO-8859-1", b"\xc3\xa9", b"\xe9"),
        ("UTF-8", "UTF-8", b"\xe2\x82\xac", b"\xe2\x82\xac"),
        ("UTF-8", "CP1252", b"", b""),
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
fn cp1252_maps_every_defined_byte_and_lists_aliases() {
    // CP1252's defined C1 positions; 00..7f and a0..ff map identically.
    let c1 = b"\x80\x82\x83\x84\x85\x86\x87\x88\x89\x8a\x8b\x8c\x8e\x91\x92\x93\x94\x95\x96\x97\x98\x99\x9a\x9b\x9c\x9e\x9f";
    let bytes: Vec<u8> = (0..=0x7f)
        .chain(c1.iter().copied())
        .chain(0xa0..=0xff)
        .collect();
    let unicode = (0..=0x7f).map(char::from).collect::<String>()
        + "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ"
        + &(0xa0..=0xff).map(char::from).collect::<String>();
    let fs = Arc::new(MemoryVfs::new().fuse());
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
    for (command, expected) in [
        ("iconv -f CP1252 -t UTF-8 input", unicode.as_bytes()),
        ("iconv -f UTF-8 -t CP1252 unicode", bytes.as_slice()),
        (
            "iconv -f CP1252 -t UTF-8 input | iconv -f UTF-8 -t CP1252",
            bytes.as_slice(),
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(stream_string_to_bytes(&result.stdout), expected);
        assert!(!result.used_typescript_bridge);
    }
    let listed = shell.exec("iconv --list").unwrap();
    assert_eq!(listed.exit_code, 0);
    for alias in ["CP1252", "WINDOWS-1252"] {
        assert!(
            listed
                .stdout
                .lines()
                .any(|line| line == format!("{alias}//"))
        );
        let result = shell
            .exec(&format!(
                "printf '\\200' | iconv -f {} -t UTF-8",
                alias.to_ascii_lowercase()
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "€");
        let result = shell
            .exec(&format!("printf '€' | iconv -f UTF-8 -t {alias}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), b"\x80");
    }
}

#[test]
fn cp1252_rejects_undefined_bytes_and_unrepresentable_characters() {
    let mut cases = vec![
        ("UTF-8", "CP1252", b"A\xffB".to_vec()),
        ("UTF-8", "CP1252", "A😀B".as_bytes().to_vec()),
        ("CP1252", "ASCII", b"A\x80B".to_vec()),
    ];
    for byte in [0x81, 0x8d, 0x8f, 0x90, 0x9d] {
        cases.push(("CP1252", "UTF-8", vec![b'A', byte, b'B']));
    }
    for cp in 0x80..=0x9f {
        cases.push((
            "UTF-8",
            "CP1252",
            format!("A{}B", char::from(cp)).into_bytes(),
        ));
    }
    for (from, to, input) in cases {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input",
            &input,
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
        for (suffix, stdout, stderr) in [
            ("", "A", "iconv: illegal input sequence at position 1\n"),
            ("//IGNORE", "AB", ""),
        ] {
            let result = shell
                .exec(&format!("iconv -f {from} -t {to}{suffix} input"))
                .unwrap();
            assert_eq!(
                result.exit_code, 1,
                "{from} -> {to}{suffix} {input:?}: {result:?}"
            );
            assert_eq!(result.stdout, stdout);
            assert_eq!(result.stderr, stderr);
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn cp1252_preserves_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input",
        &[0x80; 64],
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
    let command = "iconv -f CP1252 -t UTF-8 input";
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
