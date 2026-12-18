use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn col_line_count_whitespace_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-col/src/line-whitespace-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    for case in cases {
        let string = |key| {
            let Value::String(value) = case.get(key).unwrap() else {
                panic!("string")
            };
            String::from_utf16(value).unwrap()
        };
        let Value::Number(code) = case.get("exitCode").unwrap() else {
            panic!("number")
        };
        let code = code.to_string().parse::<i32>().unwrap();
        let value = string("value");
        for args in [
            format!("-l '{value}'"),
            format!("'-l{value}'"),
            format!("'--lines={value}'"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    &format!("col {args}"),
                    ExecOptions {
                        stdin: Some("x\n".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, code, "{}: {result:?}", string("name"));
            assert_eq!(result.stdout, string("stdout"), "{}", string("name"));
            if code == 0 {
                assert_eq!(result.stderr, "");
            } else {
                assert!(result.stderr.starts_with("col: bad -l argument"));
            }
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn col_unicode_whitespace_moves_without_retaining_cells() {
    let fixture = json::parse(
        include_bytes!("../fixtures/col-whitespace.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(cases) = fixture.get("cases").unwrap() else {
        panic!("cases")
    };
    let (mut shell, _) = Shell::with_memory_fs();
    for case in cases {
        let string = |key| {
            let Value::String(value) = case.get(key).unwrap() else {
                panic!("string")
            };
            String::from_utf16(value).unwrap()
        };
        for options in ["", "-p", "-x", "-xp"] {
            let input = string("input");
            let result = shell
                .exec_with_options(
                    &format!("LC_ALL=C.UTF-8 col {options}"),
                    ExecOptions {
                        stdin: Some(input.clone()),
                        ..Default::default()
                    },
                )
                .unwrap();
            let expected = if options.contains('x') {
                string(if case.get("spaces").is_some() {
                    "spaces"
                } else {
                    "stdout"
                })
            } else {
                string("stdout")
            };
            assert_eq!(result.exit_code, 0, "{options} {input:?}: {result:?}");
            assert_eq!(result.stdout, expected, "{options} {input:?}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn col_unicode_spacing_respects_output_and_column_limits() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_output_bytes: 9,
        ..Default::default()
    });
    assert!(
        shell
            .exec_with_options(
                "col -x",
                ExecOptions {
                    stdin: Some(format!("{}Z\n", "\u{3000}".repeat(4))),
                    ..Default::default()
                }
            )
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(Default::default());
    let result = shell
        .exec_with_options(
            "col -x",
            ExecOptions {
                stdin: Some(format!("{}Z\n", "\u{3000}".repeat(512 * 1024))),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "col: column limit exceeded\n");
    // More than the retained-record allowance in whitespace must not allocate cells.
    let result = shell
        .exec_with_options(
            "col",
            ExecOptions {
                stdin: Some(format!("a{}\n", "\u{2003}".repeat(350_000))),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "a\n");
    assert_eq!(result.stderr, "");
}
