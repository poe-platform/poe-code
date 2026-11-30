use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn boolean_spelling_preserves_semantics_and_presentation() {
    for spelling in ["TRUE", "True", "true", "FALSE", "False", "false"] {
        let boolean = spelling.to_ascii_lowercase();
        for tag in ["", "!!bool ", "!<tag:yaml.org,2002:bool> "] {
            let input = format!("a: {tag}{spelling}\n");
            for (expression, expected) in [
                ("[.a, (.a | tag)]", format!("[{boolean},\"!!bool\"]\n")),
                (
                    "[.a + \"!\", \"!\" + .a]",
                    format!("[\"{spelling}!\",\"!{spelling}\"]\n"),
                ),
            ] {
                let (mut shell, _) = Shell::with_memory_fs();
                let result = shell
                    .exec_with_options(
                        &format!("yq -ojson -I0 '{expression}'"),
                        ExecOptions {
                            stdin: Some(input.clone()),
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
                    (0, expected.as_str(), ""),
                    "{input:?} {expression}"
                );
                assert!(!result.used_typescript_bridge);
            }
            for expression in ["[.a + null]", ".a += null", "[.a + true]", "[.a + 1]"] {
                let (mut shell, _) = Shell::with_memory_fs();
                let result = shell
                    .exec_with_options(
                        &format!("yq -ojson -I0 '{expression}'"),
                        ExecOptions {
                            stdin: Some(input.clone()),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                let right = if expression.contains("null") {
                    "null"
                } else if expression.contains("true") {
                    "bool"
                } else {
                    "int"
                };
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (
                        1,
                        "",
                        format!("Error: !!bool cannot be added to !!{right}\n").as_str()
                    ),
                    "{input:?} {expression}"
                );
            }
        }
        for value in [
            format!("!!str {spelling}"),
            format!("!<tag:yaml.org,2002:str> {spelling}"),
            format!("\"{spelling}\""),
            format!("'{spelling}'"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    "yq -ojson -I0 '[.a + null]'",
                    ExecOptions {
                        stdin: Some(format!("a: {value}\n")),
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
                (0, format!("[\"{spelling}\"]\n").as_str(), "")
            );
        }
        for (command, expected) in [
            ("yq -0 '.a'", format!("{spelling}\0")),
            ("yq '.a = false'", "a: false\n".to_owned()),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    command,
                    ExecOptions {
                        stdin: Some(format!("a: {spelling}\n")),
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
                (0, expected.as_str(), ""),
                "{command} {spelling}"
            );
        }
        for input in [
            format!("a: {spelling}\n"),
            format!("{spelling}\n"),
            format!("- {spelling}\n"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    "yq '.'",
                    ExecOptions {
                        stdin: Some(input.clone()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.stdout, input);
        }
    }
}
