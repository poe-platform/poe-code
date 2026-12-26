use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_rejects_hexadecimal_json_input_before_publishing() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for format in ["-p=json", "-p=j"] {
        for input in ["0x10", "[0x10]", "{\"v\":0X10}"] {
            let result = shell
                .exec_with_options(
                    &format!("yq {format} -ojson -I0 ."),
                    ExecOptions {
                        stdin: Some(input.into()),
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
                (1, "", "Error: bad file '-': invalid JSON input\n"),
                "{input}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/invalid.json",
        b"[0x10]",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("yq -i . /invalid.json").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (
            1,
            "",
            "Error: bad file '/invalid.json': invalid JSON input\n"
        )
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/invalid.json",
            &Default::default()
        ))
        .unwrap(),
        b"[0x10]"
    );
    let empty = shell.exec("yq -p=json -ojson -I0 .").unwrap();
    assert_eq!(
        (
            empty.exit_code,
            empty.stdout.as_str(),
            empty.stderr.as_str()
        ),
        (0, "null\n", "")
    );
}

#[test]
fn yq_json_preserves_numeric_spelling() {
    // Byte expectations checked against Mike yq 4.54.3.
    for (expression, input, expected) in [
        ("1.20", "", "1.20"),
        ("1e3", "", "1e3"),
        ("1e+03", "", "1e+03"),
        ("1E3", "", "1E3"),
        ("-0.0", "", "-0.0"),
        ("1e-07", "", "1e-07"),
        ("0.00000010", "", "0.00000010"),
        (
            "[1.20,-0.0,1e+03,9223372036854775807]",
            "",
            "[1.20,-0.0,1e+03,9223372036854775807]",
        ),
        ("{\"value\": 1e+03}", "", "{\"value\":1e+03}"),
        (
            "{\"value\": -1.20, \"zero\": -0.0}",
            "",
            "{\"value\":-1.20,\"zero\":-0.0}",
        ),
        (
            ".",
            "a: 1.20\nb: 1e+03\nc: -0.0\n",
            "{\"a\":1.20,\"b\":1e+03,\"c\":-0.0}",
        ),
        (
            ".",
            "[1.20,1e+03,-0.0,\"1.20\"]",
            "[1.20,1e+03,-0.0,\"1.20\"]",
        ),
        (".a[]", "a: [1.20, 1e+03, -0.0]\n", "1.20\n1e+03\n-0.0"),
        (".", "!!float 1.20\n", "1.20"),
        (".", "!!float \"1e+03\"\n", "1e+03"),
        ("1.20 + 0", "", "1.2"),
        ("-0", "", "0"),
        (
            ".",
            "a: \"1.20\"\nb: !!str 1e+03\n",
            "{\"a\":\"1.20\",\"b\":\"1e+03\"}",
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/numbers.yml",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let (option, operand) = if input.is_empty() {
            ("-n", "")
        } else {
            ("", "/numbers.yml")
        };
        let result = shell
            .exec(&format!(
                "yq -ojson -I0 {option} -- '{expression}' {operand}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{expression}: {result:?}");
        assert_eq!(
            result.stdout,
            format!("{expected}\n"),
            "{expression} on {input}"
        );
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn jq_keeps_its_own_number_formatting() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("jq -cn '[1e3,1e+03,-0]' ").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    // Recorded jq 1.8.2: negating a decimal zero literal clears its sign.
    assert_eq!(result.stdout, "[1E+3,1E+3,0]\n");
}

#[test]
fn yq_decodes_json_numbers_without_changing_yaml_spelling() {
    // Byte expectations checked against Mike yq 4.54.3.
    let (mut shell, fs) = Shell::with_memory_fs();
    for (input, expected) in [
        ("[1.20,1e+03,-0.0]", "[1.2,1000,0]"),
        ("1.20", "1.2"),
        ("1e+03", "1000"),
        ("-0.0", "0"),
        ("-0", "0"),
        (
            "{\"nested\":[1.20,{\"n\":1e+03,\"z\":-0.0}],\"s\":\"1.20\"}",
            "{\"nested\":[1.2,{\"n\":1000,\"z\":0}],\"s\":\"1.20\"}",
        ),
        (
            "[9007199254740993,9223372036854775807,9223372036854774784,-9223372036854775809,18446744073709551615]",
            "[9007199254740992,9.223372036854776e+18,9223372036854774784,-9223372036854775808,1.8446744073709552e+19]",
        ),
        (
            "[1e-7,1e-6,1e20,1.234567890123456789,5e-324,-0e3,1e-400]",
            "[1e-07,1e-06,1e+20,1.2345678901234567,5e-324,0,0]",
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/numbers.json",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        for command in [
            "yq -p=json -ojson -I0 .",
            "yq -p=j -ojson -I0 .",
            "yq -ojson -I0 . /numbers.json",
            "yq -p=json -ojson -I0 '. as $n | [$n] | .[]'",
        ] {
            let result = shell
                .exec_with_options(
                    command,
                    ExecOptions {
                        stdin: Some(input.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(
                (result.exit_code, result.stdout, result.stderr),
                (0, format!("{expected}\n"), String::new()),
                "{command} on {input}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
    let input = "[1.20,1e+03,-0.0,9007199254740993]";
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/numbers.json",
        input.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    for command in [
        "yq -ojson -I0 .",
        "yq -p=yaml -ojson -I0 .",
        "yq -p=yaml -ojson -I0 . /numbers.json",
    ] {
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stdout, result.stderr),
            (0, format!("{input}\n"), String::new()),
            "{command}"
        );
    }
}

#[test]
fn yq_json_number_tags_and_overflow_match_decoded_values() {
    let (mut shell, _) = Shell::with_memory_fs();
    let tags = shell
        .exec_with_options(
            "yq -p=json -ojson -I0 '[.[] | tag]'",
            ExecOptions {
                stdin: Some("[1.20,1e+03,-0.0,9223372036854775807,-9223372036854775808]".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(
        (tags.exit_code, tags.stdout.as_str(), tags.stderr.as_str()),
        (
            0,
            "[\"!!float\",\"!!int\",\"!!int\",\"!!float\",\"!!int\"]\n",
            ""
        )
    );
    for input in ["1e309".to_owned(), "9".repeat(400)] {
        let result = shell
            .exec_with_options(
                "yq -p=json -ojson -I0 .",
                ExecOptions {
                    stdin: Some(input),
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
            (1, "", "Error: bad file '-': invalid JSON input\n")
        );
    }
}
