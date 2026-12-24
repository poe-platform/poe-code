use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn xan_filter_rejects_incomplete_expressions_before_emitting_rows() {
    // Recorded xan 0.62.0-rc.2, release commit 402b12355c991033e2bc275ac08564e4f57b8963:
    // filter 'n >' retains "name,n,g\n", reports a parse error, and exits with status 1.
    for input in ["name,n,g\nbob,2,a\nalice,4,b\ncarol,3,a\n", "name,n,g\n"] {
        for expression in [
            "n >",
            "n ==",
            "n >=",
            "n !=",
            "n > 2 +",
            "n > len(",
            "n > (2",
            "name == \"bob",
            "> 2",
            "n > 0 || n >",
            "n < 0 && n >",
            "not ",
            "",
        ] {
            for invert in ["", "-v"] {
                let mut shell = Shell::new(
                    Arc::new(MemoryVfs::new().fuse()),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let command = format!("xan filter {invert} '{expression}'");
                let result = shell
                    .exec_with_options(
                        &command,
                        ExecOptions {
                            stdin: Some(input.into()),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert_eq!(result.exit_code, 1, "{command}: {result:?}");
                assert_eq!(result.stdout, "name,n,g\n", "{command}");
                assert!(
                    result.stderr.starts_with("xan filter:"),
                    "{command}: {result:?}"
                );
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}

#[test]
fn xan_filter_keeps_complete_comparisons_and_empty_string_literals() {
    for (expression, expected) in [
        ("n > 2", "name,n,g\nalice,4,b\ncarol,3,a\n"),
        ("n > 2 && n < 4", "name,n,g\ncarol,3,a\n"),
        ("name == \"\"", "name,n,g\n"),
        ("n > (1 + 1)", "name,n,g\nalice,4,b\ncarol,3,a\n"),
        ("len(name) > 4", "name,n,g\nalice,4,b\ncarol,3,a\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("xan filter '{expression}'"),
                ExecOptions {
                    stdin: Some("name,n,g\nbob,2,a\nalice,4,b\ncarol,3,a\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn xan_filter_parse_error_retains_header_in_virtual_output() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell
        .exec("printf 'name,n,g\\nbob,2,a\\n' > data.csv")
        .unwrap();
    let result = shell
        .exec("xan filter 'n >' data.csv > result.csv")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(result.stderr.starts_with("xan filter:"));
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("cat result.csv").unwrap().stdout, "name,n,g\n");
    assert_eq!(
        shell.exec("cat data.csv").unwrap().stdout,
        "name,n,g\nbob,2,a\n"
    );
}

#[test]
fn xan_filter_bounds_expression_validation() {
    for (expression, limits, diagnostic) in [
        (
            format!("{}n > 1", "not ".repeat(40)),
            ShellLimits::default(),
            "expression nesting limit",
        ),
        (
            "n > 1".into(),
            ShellLimits {
                max_memory_bytes: 128,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(limits);
        let result = shell.exec_with_options(
            &format!("xan filter '{expression}'"),
            ExecOptions {
                stdin: Some("n\n2\n".into()),
                ..Default::default()
            },
        );
        let error = match result {
            Ok(result) => {
                assert_eq!(result.exit_code, 1, "{result:?}");
                assert!(!result.used_typescript_bridge);
                result.stderr
            }
            Err(error) => error,
        };
        assert!(error.contains(diagnostic), "{error}");
    }
}
