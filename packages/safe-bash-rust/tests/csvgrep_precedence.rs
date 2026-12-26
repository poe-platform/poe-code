use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn csvgrep_prefers_regex_then_file_then_substring() {
    // The first case records csvkit 2.2.0 / agate 1.14.2 on CPython 3.12.3.
    for (options, expected) in [
        ("-r '^a$' -f values -m b", "x,y\na,a\na,b\n"),
        ("-m b -f values -r '^a$'", "x,y\na,a\na,b\n"),
        ("-r '^a$' -m b", "x,y\na,a\na,b\n"),
        ("-r '^a$' -f values", "x,y\na,a\na,b\n"),
        ("-r '^a$' -f values -m b -i", "x,y\nb,a\nb,b\n"),
        ("-f values -m a", "x,y\nb,a\nb,b\n"),
        ("-r '' -f values -m a", "x,y\nb,a\nb,b\n"),
        ("-r '' -m b", "x,y\nb,a\nb,b\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(shell.exec("printf 'b\\n' > values").unwrap().exit_code, 0);
        let result = shell
            .exec_with_options(
                &format!("csvgrep -c 1 {options}"),
                ExecOptions {
                    stdin: Some("x,y\na,a\na,b\nb,a\nb,b\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.stdout, expected, "{options}: {result:?}");
        assert_eq!(result.stderr, "", "{options}");
        assert_eq!(result.exit_code, 0, "{options}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat values").unwrap().stdout, "b\n");
    }
}

#[test]
fn csvgrep_still_admits_losing_file_operands() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec_with_options(
            "csvgrep -c 1 -r '^a$' -f missing -m b",
            ExecOptions {
                stdin: Some("x,y\na,a\nb,b\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 2, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(
        result
            .stderr
            .contains("argument -f/--file: can't open 'missing'"),
        "{result:?}"
    );
    assert!(!result.used_typescript_bridge);

    assert_eq!(
        shell
            .exec("printf 'aaaaaaaaaaaaaaaaa' > values")
            .unwrap()
            .exit_code,
        0
    );
    shell.set_limits(ShellLimits {
        max_input_bytes: 16,
        ..Default::default()
    });
    let result = shell.exec_with_options(
        "csvgrep -c 1 -r '^a$' -f values -m b",
        ExecOptions {
            stdin: Some("x\na\nb\n".into()),
            ..Default::default()
        },
    );
    match result {
        Err(error) => assert!(error.contains("maxInputBytes"), "{error}"),
        Ok(result) => {
            assert_ne!(result.exit_code, 0, "{result:?}");
            assert!(result.stderr.contains("maxInputBytes"), "{result:?}");
        }
    }
}

#[test]
fn csvgrep_numeric_cells_use_the_winning_matcher_error() {
    for options in ["-r '^0$' -f values -m 0", "-r '^0$' -m 0"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(shell.exec("printf '0\\n' > values").unwrap().exit_code, 0);
        let result = shell
            .exec_with_options(
                &format!("csvgrep -u 2 -c 1 {options}"),
                ExecOptions {
                    stdin: Some("\"x\",\"y\"\n0,\"a\"\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(result.stdout, "x,y\n", "{options}");
        assert_eq!(
            result.stderr, "TypeError: expected string or bytes-like object, got 'float'\n",
            "{options}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
