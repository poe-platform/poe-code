use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

fn shell(input: &[u8]) -> Shell {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input",
        input,
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    )
}

#[test]
fn iconv_accepts_unambiguous_long_options_and_preserves_conversion_results() {
    // Recorded glibc 2.42 reference: --from=UTF-8 --to=ASCII input, 41 -> 41, status 0.
    // Neighboring byte conversions retain binary data and the prefix on invalid input.
    for (options, input, expected, status) in [
        (
            "--from=UTF-8 --to=ASCII",
            b"A".as_slice(),
            b"A".as_slice(),
            0,
        ),
        ("--f UTF-8 --t ASCII", b"A\0\n", b"A\0\n", 0),
        ("--from-c=UTF-8 --to-c=ISO-8859-1", b"\xc3\xa9", b"\xe9", 0),
        ("--from ISO-8859-1 --to UTF-8", b"\xe9", b"\xc3\xa9", 0),
        ("--from-code=UTF-8 --to-code=ASCII", b"A", b"A", 0),
        ("-fUTF-8 -tASCII", b"A", b"A", 0),
        ("--from=UTF-8 --to=ASCII", b"A\xff", b"A", 1),
        ("--from=UTF-8 --to=ASCII", b"A\xc3", b"A", 1),
        ("--from=UTF-8 --to=ASCII", b"A\xc3\xa9", b"A", 1),
    ] {
        let result = shell(input)
            .exec(&format!("iconv {options} input"))
            .unwrap();
        assert_eq!(result.exit_code, status, "{options}: {result:?}");
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{result:?}"
        );
        assert_eq!(result.stderr.is_empty(), status == 0, "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn iconv_resolves_other_long_options_and_keeps_the_option_terminator() {
    let mut shell = shell(b"A");
    for (shortened, full) in [
        ("--l", "--list"),
        ("--h", "--help"),
        ("--u", "--usage"),
        ("--vers", "--version"),
        ("--verb input", "--verbose input"),
        ("--s input", "--silent input"),
    ] {
        let result = shell.exec(&format!("iconv {shortened}")).unwrap();
        let expected = shell.exec(&format!("iconv {full}")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected.stdout);
        assert_eq!(result.stderr, expected.stderr);
        assert!(!result.used_typescript_bridge);
    }
    for output in ["--o=converted", "--out converted"] {
        let result = shell
            .exec(&format!("iconv --f UTF-8 --t UTF-16LE {output} input"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let converted = shell.exec("cat converted").unwrap();
        assert_eq!(stream_string_to_bytes(&converted.stdout), b"A\0");
    }
    let result = shell
        .exec("cp input ./--from; iconv --f=UTF-8 --t=ASCII -- --from")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "A");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn iconv_rejects_ambiguous_unknown_and_malformed_long_options() {
    for (options, diagnostic) in [
        ("--v", "ambiguous"),
        ("--ver", "ambiguous"),
        ("--ver=x", "ambiguous"),
        ("--from-codes=UTF-8", "unsupported option"),
        ("--=UTF-8", "unsupported option"),
        ("--from", "requires an argument"),
        ("--t", "requires an argument"),
        ("--out", "requires an argument"),
        ("--l=yes", "doesn't allow an argument"),
        ("--silent=yes", "doesn't allow an argument"),
    ] {
        let result = shell(b"A").exec(&format!("iconv {options}")).unwrap();
        assert_eq!(result.exit_code, 64, "{options}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains(diagnostic), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn iconv_abbreviated_options_preserve_limits_and_cancellation() {
    let mut shell = shell(&[0xe9; 64]);
    let command = "iconv --from=ISO-8859-1 --to=UTF-8 input";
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
