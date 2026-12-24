use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn map_expression_clauses_match_upstream() {
    // Recorded xan 0.62.0-rc.2 (402b123) result; additional clauses follow
    // upstream docs/cmd/map.md at 807eac7. No reference executable runs here.
    let input = "name,n\na,2\nb,4\n";
    for (expression, expected) in [
        ("n * 2 as double", "name,n,double\na,2,4\nb,4,8\n"),
        (
            "n * 2 as double, n + 1 as next",
            "name,n,double,next\na,2,4,3\nb,4,8,5\n",
        ),
        (
            "n * 2 AS \"double value\"",
            "name,n,double value\na,2,4\nb,4,8\n",
        ),
        ("n * 2\tas\tdouble", "name,n,double\na,2,4\nb,4,8\n"),
        (
            "\"a, as b\" as \"text, as value\", upper(name) as loud",
            "name,n,\"text, as value\",loud\na,2,\"a, as b\",A\nb,4,\"a, as b\",B\n",
        ),
        ("n * 2", "name,n,n * 2\na,2,4\nb,4,8\n"),
    ] {
        for file in ["", "-", "data"] {
            let mut shell = shell();
            assert_eq!(
                shell
                    .exec(&format!("printf '%s' '{input}' >data"))
                    .unwrap()
                    .exit_code,
                0
            );
            let result = shell
                .exec_with_options(
                    &format!("xan map '{expression}' {file}"),
                    ExecOptions {
                        stdin: Some(
                            if file == "data" {
                                "wrong\ninput\n"
                            } else {
                                input
                            }
                            .into(),
                        ),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{expression} {file}: {result:?}");
            assert_eq!(result.stdout, expected, "{expression} {file}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn map_file_operands_are_unambiguous() {
    let mut shell = shell();
    shell.exec("printf 'n\\n2\\n' >data").unwrap();
    for args in [
        "'n * 2' missing",
        "'n * 2 as double' missing",
        "'n * 2 as double' data data",
    ] {
        let result = shell
            .exec(&format!("printf 'n\\n2\\n' | xan map {args}"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
    }
    let result = shell
        .exec("xan map 'n * 2 as double, n + 1 as next' data -o result && cat result")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "n,double,next\n2,4,3\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn map_rejects_malformed_clauses_and_aliases() {
    let mut shell = shell();
    for expression in [
        "n as",
        "n as \"\"",
        "n as \"open",
        "n as a as b",
        "n as a,",
        ",n as a",
        "n as a b",
        "(n as a",
    ] {
        let result = shell
            .exec(&format!("printf 'n\\n2\\n' | xan map '{expression}'"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{expression}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn map_retains_memory_work_and_output_limits() {
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_memory_bytes: 4096,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
        (
            ShellLimits {
                max_loop_iterations: 2,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
        (
            ShellLimits {
                max_output_bytes: 2,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        let mut shell = shell();
        shell.set_limits(limits);
        match shell.exec_with_options(
            "xan map 'n * 2 as double, n + 1 as next'",
            ExecOptions {
                stdin: Some("n\n2\n".into()),
                ..Default::default()
            },
        ) {
            Ok(result) => {
                assert_ne!(result.exit_code, 0, "{result:?}");
                assert!(result.stderr.contains(diagnostic), "{result:?}");
                assert_eq!(result.stdout, "");
                assert!(!result.used_typescript_bridge);
            }
            Err(error) => assert!(error.contains(diagnostic), "{error}"),
        }
    }
}
