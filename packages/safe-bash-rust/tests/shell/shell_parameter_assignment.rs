use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn parameter_assignment_returns_the_converted_value() {
    for operator in [":=", "="] {
        for (declaration, parameter, operand, expected) in [
            ("declare -i v", "v", "2+3", "5|5"),
            ("declare -u v", "v", "abc", "ABC|ABC"),
            ("declare -l v", "v", "ABC", "abc|abc"),
            ("declare -ai v", "v", "2+3", "5|5"),
            ("declare -Ai v", "v", "2+3", "5|5"),
            ("declare -au v", "v[0]", "abc", "ABC|ABC"),
            ("declare -i v; declare -n ref=v", "ref", "2+3", "5|5"),
            ("declare -ai v; declare -n ref='v[0]'", "ref", "2+3", "5|5"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let source = format!(
                "{declaration}; printf '%s|%s' \"${{{parameter}{operator}{operand}}}\" \"$v\""
            );
            let result = shell.exec(&source).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stderr.as_str(),
                    result.stdout.as_str()
                ),
                (0, "", expected),
                "{source}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn parameter_assignment_converts_once_and_only_when_missing() {
    for (source, expected) in [
        (
            "declare -i v; n=2; printf '%s|%s|%s' \"${v:=n++}\" \"$v\" \"$n\"",
            "2|2|3",
        ),
        (
            "declare -i v; n=2; printf '%s|%s|%s' \"${v=n++}\" \"$v\" \"$n\"",
            "2|2|3",
        ),
        (
            "declare -i v w; n=2; printf '%s|%s|%s|%s' \"${v:=${w:=n++}}\" \"$v\" \"$w\" \"$n\"",
            "2|2|2|3",
        ),
        (
            "declare -i v w; n=2; printf '%s|%s|%s|%s' \"${v=${w=n++}}\" \"$v\" \"$w\" \"$n\"",
            "2|2|2|3",
        ),
        ("declare -u v=''; printf '%s|%s' \"${v=abc}\" \"$v\"", "|"),
        (
            "declare -u v=''; printf '%s|%s' \"${v:=abc}\" \"$v\"",
            "ABC|ABC",
        ),
        (
            "declare -i v=7; n=2; printf '%s|%s|%s' \"${v:=n++}\" \"$v\" \"$n\"",
            "7|7|2",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(source).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stderr.as_str(),
                result.stdout.as_str()
            ),
            (0, "", expected),
            "{source}"
        );
    }
}

#[test]
fn readonly_parameter_assignment_discards_the_current_input_unit() {
    for operator in [":=", "="] {
        for command in [
            ": \"VALUE\"",
            "[[ \"VALUE\" ]]",
            "result=VALUE",
            "f() { : \"VALUE\"; printf skipped; }; f",
            "if : \"VALUE\"; then printf skipped; fi",
            ": <<< \"VALUE\"",
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let command = command.replace("VALUE", &format!("${{v{operator}$((n=9))}}"));
            let source = format!(
                "readonly v; n=1; {command}; printf skipped\nprintf '%s:%s:%s' \"$?\" \"$n\" \"$v\""
            );
            let result = shell.exec(&source).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "1:9:", "shell: line 1: v: readonly variable\n"),
                "{source}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn readonly_parameter_assignment_matches_bash_input_modes() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/readonly-parameter.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("cases");
    };
    let mut failures = Vec::new();
    for case in cases {
        let text = |key| {
            let Some(Value::String(value)) = case.get(key) else {
                panic!("{key}");
            };
            String::from_utf16(value).unwrap()
        };
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &text("source"),
                ExecOptions {
                    stdin: Some(text("stdin")),
                    ..Default::default()
                },
            )
            .unwrap();
        let Some(Value::Number(code)) = case.get("exitCode") else {
            panic!("exitCode");
        };
        if (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str(),
        ) != (
            *code as i32,
            text("stdout").as_str(),
            text("stderr").as_str(),
        ) {
            failures.push(format!("{}: {result:?}", text("name")));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn unquoted_parameter_assignment_evaluates_its_operand_once() {
    for readonly in [false, true] {
        for operator in [":=", "="] {
            let (mut shell, fs) = Shell::with_memory_fs();
            let source = format!(
                "{}result=${{v{operator}$(printf x >> /calls; printf side >&2; printf value)}}\nprintf '%s|%s' \"$?\" \"$v\"",
                if readonly { "readonly v; " } else { "" }
            );
            let result = shell.exec(&source).unwrap();
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/calls", &Default::default()))
                    .unwrap(),
                b"x",
                "{source}"
            );
            assert_eq!(result.stdout, if readonly { "1|" } else { "0|value" });
            assert_eq!(
                result.stderr,
                if readonly {
                    "sideshell: line 1: v: readonly variable\n"
                } else {
                    "side"
                }
            );
            assert_eq!(result.exit_code, 0);
        }
    }
}

#[test]
fn fatal_parameter_expansion_preserves_completed_substitution_output() {
    for operator in ["?", ":?"] {
        for quoted in [false, true] {
            let (mut shell, _) = Shell::with_memory_fs();
            let word = format!("${{v{operator}$(printf side >&2; printf required)}}");
            let word = if quoted { format!("\"{word}\"") } else { word };
            let source = format!(": {word}; printf skipped\nprintf skipped");
            let result = shell.exec(&source).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (127, "", "sideshell: line 1: v: required\n"),
                "{source}"
            );
        }
    }
}

#[test]
fn command_prefix_expansion_uses_input_before_command_redirects() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        b"inner",
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec_with_options(
            "f() { printf '%s|' \"$value\"; cat; }; value=$(cat) f < /input",
            ExecOptions {
                stdin: Some("outer".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "outer|inner", "")
    );
}
