use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_preserves_source_quotes_through_selection_and_collection() {
    // Byte expectations checked against Mike yq 4.54.3.
    let document = "plain: same\nsingle: 'same'\ndouble: \"same\"\nseq:\n  - plain\n  - 'single'\n  - \"double\"\n";
    for (input, expression, expected) in [
        ("\"root\"\n", ".", "\"root\"\n"),
        ("'it''s λ'\n", ".", "'it''s λ'\n"),
        (document, ".", document),
        (document, ".single", "'same'\n"),
        (document, ".double", "\"same\"\n"),
        (document, ".plain", "same\n"),
        (document, ".seq", "- plain\n- 'single'\n- \"double\"\n"),
        (document, ".seq[]", "plain\n'single'\n\"double\"\n"),
        (document, ".seq[-1]", "\"double\"\n"),
        (document, ".seq[1:]", "- 'single'\n- \"double\"\n"),
        (document, ".seq[]?", "plain\n'single'\n\"double\"\n"),
        (document, ".single?", "'same'\n"),
        (document, ".seq | .[1]", "'single'\n"),
        (
            document,
            "[.double,.plain,.single]",
            "- \"same\"\n- same\n- 'same'\n",
        ),
        (document, ".double | select(. == \"same\")", "\"same\"\n"),
        (document, ".double as $v | $v", "\"same\"\n"),
        (document, ".single + \"tail\"", "'sametail'\n"),
        ("{a: 'one', b: \"two\"}\n", ".[]", "'one'\n\"two\"\n"),
        (
            "[plain, 'one', \"two\"]\n",
            ".[]",
            "plain\n'one'\n\"two\"\n",
        ),
        ("outer:\n  \"a.b\": 'one'\n", ".outer[\"a.b\"]", "'one'\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!(
                    "yq --unwrapScalar=false '{}'",
                    expression.replace('\'', "'\\''")
                ),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{expression}: {result:?}");
        assert_eq!(result.stdout, expected, "{expression} on {input}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn yq_json_input_format_controls_source_quotes() {
    for (flags, expected) in [("", "\"plain\"\n"), ("-pjson", "plain\n")] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("yq {flags} -oyaml --unwrapScalar=false .a"),
                ExecOptions {
                    stdin: Some("{\"a\":\"plain\"}".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
    }
}

#[test]
fn yq_quote_metadata_respects_memory_limits() {
    let input: String = (0..64)
        .map(|index| format!("key{index}: 'same'\n"))
        .collect();
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 8192,
        ..Default::default()
    });
    let result = shell
        .exec_with_options(
            "yq .",
            ExecOptions {
                stdin: Some(input),
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.contains("maxMemoryBytes"), "{result:?}");
}

#[test]
fn yq_quote_style_respects_raw_pretty_and_file_output() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/doc.yml",
        b"a: 'same'\n",
        &Default::default(),
    ))
    .unwrap();
    for (flags, expected) in [
        ("", "same\n"),
        ("--unwrapScalar=false", "'same'\n"),
        ("--unwrapScalar=false -0", "'same'\0"),
        ("--unwrapScalar=false -P", "same\n"),
        ("-ojson", "\"same\"\n"),
    ] {
        let result = shell.exec(&format!("yq {flags} .a /doc.yml")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected, "{flags}");
    }
    let split = shell
        .exec("yq --unwrapScalar=false -s '\"piece\"' .a /doc.yml")
        .unwrap();
    assert_eq!(split.exit_code, 0, "{split:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/piece.yml",
            &Default::default()
        ))
        .unwrap(),
        b"'same'\n"
    );
    let saved = shell.exec("yq -i '.a = \"new\"' /doc.yml").unwrap();
    assert_eq!(saved.exit_code, 0, "{saved:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/doc.yml", &Default::default())).unwrap(),
        b"a: 'new'\n"
    );
}
