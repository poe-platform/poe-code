use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{ExecOptions, Shell, ShellLimits};

#[test]
fn col_c_and_posix_escape_each_non_ascii_byte() {
    // Recorded util-linux 2.39.3 output; escapes pass through cursor handling.
    for locale in ["C", "POSIX"] {
        for options in ["", "-p", "-bx"] {
            for (input, expected) in [
                ("a\\377b\\n", "a\\xffb\n"),
                ("a\\303b\\n", "a\\xc3b\n"),
                ("a\\200b\\n", "a\\x80b\n"),
                ("aé中\\n", "a\\xc3\\xa9\\xe4\\xb8\\xad\n"),
                ("aé界\\n", "a\\xc3\\xa9\\xe7\\x95\\x8c\n"),
                ("\\200\\303", "\\x80\\xc3\n"),
                (
                    "a\\tb\\n",
                    if options == "-bx" {
                        "a       b\n"
                    } else {
                        "a\tb\n"
                    },
                ),
            ] {
                let (mut shell, _) = Shell::with_memory_fs();
                let result = shell
                    .exec(&format!("printf '{input}' | LC_ALL={locale} col {options}"))
                    .unwrap();
                assert_eq!(
                    result.exit_code, 0,
                    "{locale} {options} {input}: {result:?}"
                );
                assert_eq!(result.stdout, expected, "{locale} {options} {input}");
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}

#[test]
fn col_locale_precedence_and_utf8_decoding() {
    for (env, expected) in [
        ("LC_ALL=C LC_CTYPE=C.UTF-8 LANG=C.UTF-8", "\\xc3\\xa9\n"),
        ("LC_ALL= LC_CTYPE=POSIX LANG=C.UTF-8", "\\xc3\\xa9\n"),
        ("LC_ALL= LC_CTYPE= LANG=C", "\\xc3\\xa9\n"),
        ("LC_ALL=C.UTF-8 LC_CTYPE=C LANG=POSIX", "é\n"),
        ("LC_ALL= LC_CTYPE=en_US.utf8 LANG=C", "é\n"),
        ("LC_ALL= LC_CTYPE= LANG=", "é\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("printf 'é\\n' | {env} col")).unwrap();
        assert_eq!(result.exit_code, 0, "{env}: {result:?}");
        assert_eq!(result.stdout, expected, "{env}");
        assert_eq!(result.stderr, "");
    }
    for input in ["\\377", "\\303", "\\303X"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("printf '{input}' | LC_ALL=C.UTF-8 col"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{input}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "col: input must be valid UTF-8\n");
    }
}

#[test]
fn col_byte_escapes_obey_cursor_and_output_limits() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("printf '\\377\\bZ\\tX\\n' | LC_ALL=C col -bx")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "\\xfZ    X\n");
    assert_eq!(result.stderr, "");

    shell.set_limits(ShellLimits {
        max_output_bytes: 8,
        ..Default::default()
    });
    assert!(
        shell
            .exec_with_options(
                "LC_ALL=C col",
                ExecOptions {
                    stdin: Some("é\n".into()),
                    ..Default::default()
                }
            )
            .unwrap_err()
            .contains("maxOutputBytes")
    );
}

#[test]
fn col_c_locale_streams_across_reads_with_bounded_memory() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let mut input = vec![b'\r'; 65535];
    input.extend_from_slice(b"\xc3\xa9\x08Z\n");
    input.extend_from_slice(&b"\xff\n".repeat(2048));
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        &input,
        &Default::default(),
    ))
    .unwrap();
    shell.set_limits(ShellLimits {
        max_memory_bytes: 256 * 1024,
        ..Default::default()
    });
    let result = shell.exec("LC_ALL=C col -bxl1 < /input").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        result.stdout,
        format!("\\xc3\\xaZ\n{}", "\\xff\n".repeat(2048))
    );
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}
