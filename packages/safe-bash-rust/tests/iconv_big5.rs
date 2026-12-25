use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn big5_converts_recorded_bytes_natively() {
    // Recorded Debian glibc 2.42 iconv results: UTF-8 e4 b8 80 <-> BIG5 a4 40.
    for (from, to, input, expected) in [
        (
            "UTF-8",
            "BIG5",
            b"\xe4\xb8\x80".as_slice(),
            b"\xa4\x40".as_slice(),
        ),
        ("BIG5", "UTF-8", b"\xa4\x40", b"\xe4\xb8\x80"),
        (
            "UTF-8",
            "BIG5",
            "中文十卅\u{80}".as_bytes(),
            b"\xa4\xa4\xa4\xe5\xa4\x51\xa4\xca\x80",
        ),
        (
            "BIG5",
            "UTF-8",
            b"\xa4\xa4\xa4\xe5\xa4\x51\xa4\xca\x80",
            "中文十卅\u{80}".as_bytes(),
        ),
        ("BIG5", "UTF-16LE", b"\xa4\x40", b"\0\x4e"),
        ("UTF-16BE", "BIG5", b"\x4e\0", b"\xa4\x40"),
        // GNU/glibc mappings retained in the command's recorded extended tables.
        ("UTF-8", "BIG5", "═╞╪╡仝▓\u{f6b1}\u{f70e}\u{f70f}\u{f74d}\u{f74e}\u{f7ab}\u{f7ac}\u{f848}".as_bytes(),
            b"\xa2\xa4\xa2\xa5\xa2\xa6\xa2\xa7\xc9\x69\xf9\xfe\xc6\xa1\xc6\xfe\xc7\x40\xc7\x7e\xc7\xa1\xc7\xfe\xc8\x40\xc8\xfe"),
        ("BIG5", "UTF-8",
            b"\xa2\xa4\xa2\xa5\xa2\xa6\xa2\xa7\xc9\x69\xf9\xfe\xc6\xa1\xc6\xfe\xc7\x40\xc7\x7e\xc7\xa1\xc7\xfe\xc8\x40\xc8\xfe",
            "═╞╪╡仝▓\u{f6b1}\u{f70e}\u{f70f}\u{f74d}\u{f74e}\u{f7ab}\u{f7ac}\u{f848}".as_bytes()),
        ("ASCII", "BIG5", b"A\0\n", b"A\0\n"),
        ("BIG5", "ASCII", b"A\0\n", b"A\0\n"),
        ("ISO-8859-1", "UTF-8", b"\x80\xe9", b"\xc2\x80\xc3\xa9"),
        ("UTF-8", "ISO-8859-1", b"\xc3\xa9", b"\xe9"),
        ("UTF-8", "UTF-8", b"\xe4\xb8\x80", b"\xe4\xb8\x80"),
        ("UTF-8", "BIG5", b"", b""),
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
fn big5_lists_aliases_and_preserves_pipeline_bytes() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let listed = shell.exec("iconv --list").unwrap();
    assert_eq!(listed.exit_code, 0);
    for alias in ["BIG5", "BIG-5", "BIGFIVE", "CP950", "CSBIG5"] {
        assert!(
            listed
                .stdout
                .lines()
                .any(|line| line == format!("{alias}//"))
        );
        let result = shell
            .exec(&format!(
                "printf '一' | iconv -f UTF-8 -t {} | iconv -f {alias} -t UTF-8",
                alias.to_ascii_lowercase()
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "一");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn big5_rejects_invalid_and_incomplete_input_without_replacement() {
    for (from, to, input, expected, diagnostic) in [
        (
            "BIG5",
            "UTF-8",
            b"A\x81".as_slice(),
            "A",
            "illegal input sequence at position 1",
        ),
        (
            "BIG5",
            "UTF-8",
            b"A\xffB",
            "A",
            "illegal input sequence at position 1",
        ),
        (
            "BIG5",
            "UTF-8",
            b"A\xa4\x20B",
            "A",
            "illegal input sequence at position 1",
        ),
        (
            "BIG5",
            "UTF-8",
            b"A\xa3\xc0B",
            "A",
            "illegal input sequence at position 1",
        ),
        (
            "BIG5",
            "UTF-8",
            b"A\xfa\x40B",
            "A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "BIG5",
            "A①B".as_bytes(),
            "A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "BIG5",
            "A\u{ffed}B".as_bytes(),
            "A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "BIG5",
            "A\u{2008a}B".as_bytes(),
            "A",
            "illegal input sequence at position 1",
        ),
        (
            "BIG5",
            "UTF-8",
            b"A\xa4",
            "A",
            "incomplete character or shift sequence at end of buffer",
        ),
        (
            "BIG5",
            "UTF-8",
            b"A\xa4\x40\xff",
            "A一",
            "illegal input sequence at position 3",
        ),
        ("BIG5", "UTF-8//IGNORE", b"A\xa4\x20B", "A B", ""),
        ("BIG5", "UTF-8//IGNORE", b"A\xffB", "AB", ""),
        (
            "BIG5",
            "UTF-8//IGNORE",
            b"A\xa4",
            "A",
            "incomplete character or shift sequence at end of buffer",
        ),
        (
            "BIG5",
            "ASCII",
            b"A\xa4\x40B",
            "A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "BIG5",
            b"A\xffB",
            "A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "BIG5",
            b"A\xe4\xb8",
            "A",
            "incomplete character or shift sequence at end of buffer",
        ),
        (
            "UTF-8",
            "BIG5",
            "A😀B".as_bytes(),
            "A",
            "illegal input sequence at position 1",
        ),
        ("UTF-8", "BIG5//IGNORE", "A😀B".as_bytes(), "AB", ""),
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
        assert_eq!(result.exit_code, 1, "{from} -> {to} {input:?}: {result:?}");
        assert_eq!(result.stdout, expected, "{result:?}");
        assert_eq!(
            result.stderr,
            if diagnostic.is_empty() {
                String::new()
            } else {
                format!("iconv: {diagnostic}\n")
            }
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn big5_preserves_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input",
        &[0xa4, 0x40].repeat(64),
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
    let command = "iconv -f BIG5 -t UTF-8 /input";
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
        (
            ShellLimits {
                max_loop_iterations: 16,
                ..Default::default()
            },
            "maxLoopIterations",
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
