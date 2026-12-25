use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn gbk_converts_recorded_bytes_natively() {
    // Recorded glibc iconv bytes: UTF-8 e4 b8 80 <-> GBK d2 bb.
    for (from, to, input, expected) in [
        (
            "UTF-8",
            "GBK",
            b"\xe4\xb8\x80".as_slice(),
            b"\xd2\xbb".as_slice(),
        ),
        ("GBK", "UTF-8", b"\xd2\xbb", b"\xe4\xb8\x80"),
        (
            "UTF-8",
            "GBK",
            "A\0中文€\n".as_bytes(),
            b"A\0\xd6\xd0\xce\xc4\x80\n",
        ),
        (
            "GBK",
            "UTF-8",
            b"A\0\xd6\xd0\xce\xc4\x80\n",
            "A\0中文€\n".as_bytes(),
        ),
        ("GBK", "UTF-16LE", b"\xd2\xbb", b"\x00\x4e"),
        ("UTF-16BE", "GBK", b"\x4e\x00", b"\xd2\xbb"),
        ("GBK", "UTF-8", b"\x81\x40\xfe\x4f", "丂﨩".as_bytes()),
        ("UTF-8", "GBK", "丂﨩".as_bytes(), b"\x81\x40\xfe\x4f"),
        ("ASCII", "GBK", b"A\0\n", b"A\0\n"),
        ("GBK", "ASCII", b"A\0\n", b"A\0\n"),
        ("ISO-8859-1", "UTF-8", b"\xe9", b"\xc3\xa9"),
        ("UTF-8", "ISO-8859-1", b"\xc3\xa9", b"\xe9"),
        ("UTF-8", "GBK", b"", b""),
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
fn gbk_rejects_invalid_and_incomplete_input() {
    for (from, to, input, expected, diagnostic) in [
        (
            "GBK",
            "UTF-8",
            b"A\xffB".as_slice(),
            b"A".as_slice(),
            "illegal input sequence at position 1",
        ),
        (
            "GBK",
            "UTF-8",
            b"A\x81 B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "GBK",
            "UTF-8",
            b"A\x81\x7fB",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "GBK",
            "UTF-8",
            b"A\x81",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "GBK",
            "UTF-8",
            b"A\x81\x30\x81\x30",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "GBK",
            b"A\xffB",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "GBK",
            b"A\xe4\xb8",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "UTF-8",
            "GBK",
            "A😀B".as_bytes(),
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "GBK",
            "ASCII",
            b"A\xd2\xbbB",
            b"A",
            "illegal input sequence at position 1",
        ),
        ("GBK", "UTF-8//IGNORE", b"A\x81 B", b"A B", ""),
        ("GBK", "UTF-8//IGNORE", b"A\xffB", b"AB", ""),
        ("UTF-8", "GBK//IGNORE", "A😀B".as_bytes(), b"AB", ""),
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
fn gbk_preserves_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input",
        &b"\xd2\xbb".repeat(64),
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
    let command = "iconv -f GBK -t UTF-8 input";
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
                max_loop_iterations: 8,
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

#[test]
fn gbk_rejects_gb18030_only_assignments() {
    // Recorded glibc GBK rejects these GB18030 and private-use assignments.
    for (bytes, unicode) in [
        (b"\xa2\xe3".as_slice(), "€"),
        (b"\xa3\xa0", "\u{3000}"),
        (b"\xa6\xd9", "\u{fe10}"),
        (b"\xa8\xbc", "\u{1e3f}"),
        (b"\xa8\xbf", "\u{1f9}"),
        (b"\xa9\x89", "\u{303e}"),
        (b"\xfe\x50", "\u{2e81}"),
        (b"\xfe\xfe", "\u{e4c5}"),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input",
            bytes,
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
        let result = shell.exec("iconv -f GBK -t UTF-8 input").unwrap();
        assert_eq!(result.exit_code, 1, "{bytes:?}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            "iconv: illegal input sequence at position 0\n"
        );
        assert!(!result.used_typescript_bridge);
        // Euro and ideographic space have different, valid GBK representations.
        if unicode != "€" && unicode != "\u{3000}" {
            let result = shell
                .exec(&format!("printf '{unicode}' | iconv -f UTF-8 -t GBK"))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{unicode}: {result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(
                result.stderr,
                "iconv: illegal input sequence at position 0\n"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn gbk_lists_and_accepts_aliases() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let listed = shell.exec("iconv --list").unwrap();
    assert_eq!(listed.exit_code, 0);
    for alias in ["GBK", "CP936", "MS936", "WINDOWS-936"] {
        assert!(
            listed
                .stdout
                .lines()
                .any(|line| line == format!("{alias}//"))
        );
        let result = shell
            .exec(&format!(
                "printf '一' | iconv -f UTF-8 -t {alias} | iconv -f {} -t UTF-8",
                alias.to_ascii_lowercase()
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "一");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
