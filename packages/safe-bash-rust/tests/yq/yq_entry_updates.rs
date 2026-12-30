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

#[test]
fn recursive_entry_renames_preserve_selected_descendants() {
    use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
    use safe_bash_rust::{BackendMode, MemoryVfs, ShellOptions};
    use std::sync::Arc;

    // Recorded with Mike Farah yq 4.53.3 and 4.54.3.
    let filters = [
        "(.. | select(tag == \"!!map\")) |= with_entries(.key |= upcase)",
        "(.. | select(tag == \"!!map\")) |= with_entries(.)",
        "with_entries(.key |= upcase)",
        "(.a | select(tag == \"!!map\")) |= with_entries(.key |= upcase)",
    ];
    for (input, outputs) in [
        (
            "a: {b: 2}\n",
            [
                "{\"A\":{\"B\":2}}\n",
                "{\"a\":{\"b\":2}}\n",
                "{\"A\":{\"b\":2}}\n",
                "{\"a\":{\"B\":2}}\n",
            ],
        ),
        (
            "a: [{b: 2}, {c: 3}]\n",
            [
                "{\"A\":[{\"B\":2},{\"C\":3}]}\n",
                "{\"a\":[{\"b\":2},{\"c\":3}]}\n",
                "{\"A\":[{\"b\":2},{\"c\":3}]}\n",
                "{\"a\":[{\"b\":2},{\"c\":3}]}\n",
            ],
        ),
        (
            "a: []\nb: {}\n",
            [
                "{\"A\":[],\"B\":{}}\n",
                "{\"a\":[],\"b\":{}}\n",
                "{\"A\":[],\"B\":{}}\n",
                "{\"a\":[],\"b\":{}}\n",
            ],
        ),
        (
            "a: 1\n",
            ["{\"A\":1}\n", "{\"a\":1}\n", "{\"A\":1}\n", "{\"a\":1}\n"],
        ),
        (
            "a: {b: {c: 2}}\n",
            [
                "{\"A\":{\"B\":{\"C\":2}}}\n",
                "{\"a\":{\"b\":{\"c\":2}}}\n",
                "{\"A\":{\"b\":{\"c\":2}}}\n",
                "{\"a\":{\"B\":{\"c\":2}}}\n",
            ],
        ),
    ] {
        for (filter, expected) in filters.into_iter().zip(outputs) {
            for inplace in [false, true] {
                let fs = Arc::new(MemoryVfs::new().fuse());
                run_fuse_future(write_fuse_file(
                    fs.as_ref(),
                    b"/input.yml",
                    input.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                let mut shell = Shell::new(
                    fs.clone(),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let flags = if inplace { "-i" } else { "" };
                let result = shell
                    .exec(&format!("yq {flags} -o=json -I=0 '{filter}' /input.yml"))
                    .unwrap();
                assert_eq!(
                    result.exit_code, 0,
                    "{filter}, {input}, {inplace}: {result:?}"
                );
                assert_eq!(result.stderr, "", "{filter}, {input}, {inplace}");
                assert_eq!(
                    result.stdout,
                    if inplace { "" } else { expected },
                    "{filter}, {input}, {inplace}"
                );
                assert!(!result.used_typescript_bridge);
                let bytes = run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    b"/input.yml",
                    &Default::default(),
                ))
                .unwrap();
                assert_eq!(
                    bytes,
                    if inplace { expected } else { input }.as_bytes(),
                    "{filter}, {input}, {inplace}"
                );
            }
        }
    }
}
