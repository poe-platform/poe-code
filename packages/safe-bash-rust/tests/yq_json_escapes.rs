use safe_bash_rust::{ExecOptions, SafeBashFs, Shell};

#[test]
fn yq_uses_go_json_escapes_without_changing_raw_or_jq_output() {
    for (code, escaped) in [
        (8, "\\b"),
        (12, "\\f"),
        (127, "\u{7f}"),
        (0x2028, "\\u2028"),
        (0x2029, "\\u2029"),
        (0x1f600, "😀"),
    ] {
        let value = format!("a{}b", char::from_u32(code).unwrap());
        let input = format!("a: \"a\\U{code:08X}b\"\n");
        let (mut shell, fs) = Shell::with_memory_fs();
        for (command, expected) in [
            ("yq -ojson .a", format!("\"a{escaped}b\"\n")),
            ("yq -ojson -0 .a", format!("\"a{escaped}b\"\0")),
            (
                "yq --output-format=json -I0 .",
                format!("{{\"a\":\"a{escaped}b\"}}\n"),
            ),
            ("yq -ojson -I0 -r .", format!("{{\"a\":\"a{escaped}b\"}}\n")),
            ("yq -ojson -r .a", format!("{value}\n")),
            ("yq .a", format!("{value}\n")),
        ] {
            let result = shell
                .exec_with_options(
                    command,
                    ExecOptions {
                        stdin: Some(input.clone()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, expected, "U+{code:04X}: {command}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
        fs.write_file("/doc.yaml", input.as_bytes()).unwrap();
        let result = shell.exec("yq -ojson -s '\"part\"' .a /doc.yaml").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(
            fs.read_file("/part.json").unwrap(),
            format!("\"a{escaped}b\"\n").as_bytes()
        );
        let result = shell.exec("yq -ojson -i .a /doc.yaml").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(
            fs.read_file("/doc.yaml").unwrap(),
            format!("\"a{escaped}b\"\n").as_bytes()
        );
    }
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "jq .",
            ExecOptions {
                stdin: Some("\"a\u{2028}b\"".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.stdout, "\"a\u{2028}b\"\n");
    let result = shell
        .exec_with_options(
            "jq .",
            ExecOptions {
                stdin: Some("\"a\u{7f}b\"".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.stdout, "\"a\\u007fb\"\n");
}
