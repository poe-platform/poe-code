use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn entry_updates_preserve_values_and_tags_through_pipelines() {
    for tag in ["", "!custom "] {
        for (filter, expected) in [
            (r#"with_entries(.value |= . + "!") | .a"#, "\"hello!\"\n"),
            (
                r#"with_entries(.value |= . + "!")"#,
                "{\"a\":\"hello!\",\"b\":\"plain!\"}\n",
            ),
            (
                r#"to_entries | map(.value |= . + "!") | from_entries | .a"#,
                "\"hello!\"\n",
            ),
            (r#"with_entries(.value += "!") | .a"#, "\"hello!\"\n"),
            ("with_entries(.value |= .) | .a", "\"hello\"\n"),
            (r#"with_entries(.value = "!") | .a"#, "\"!\"\n"),
            (
                r#"with_entries(.value |= . + "!") | .a | tag"#,
                if tag.is_empty() {
                    "\"!!str\"\n"
                } else {
                    "\"!custom\"\n"
                },
            ),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    &format!("yq -ojson -I0 '{filter}'"),
                    ExecOptions {
                        stdin: Some(format!("a: {tag}hello\nb: plain\n")),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{filter}, tag {tag:?}: {result:?}");
            assert_eq!(result.stderr, "", "{filter}, tag {tag:?}");
            assert_eq!(result.stdout, expected, "{filter}, tag {tag:?}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn recursive_filters_on_shallow_documents_fit_the_stack_budget() {
    for (filter, expected) in [
        ("sort_keys(..)", "{\"a\":[{}]}\n"),
        ("[.. | tag]", "[\"!!map\",\"!!seq\",\"!!map\"]\n"),
        ("..", "{\"a\":[{}]}\n[{}]\n{}\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("yq -ojson -I0 '{filter}'"),
                ExecOptions {
                    stdin: Some("a: [{}]\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
        assert_eq!(result.stderr, "", "{filter}");
        assert_eq!(result.stdout, expected, "{filter}");
        assert!(!result.used_typescript_bridge);
    }
}
