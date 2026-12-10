use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_scalar_unwrapping_defaults_to_yaml_and_respects_explicit_flags() {
    for (command, input, expected) in [
        ("yq .a", "a: \"true\"\n", "true\n"),
        ("yq .a", "a: \"#invoice\"\n", "#invoice\n"),
        ("yq .a", "a: \"a\\nb\"\n", "a\nb\n"),
        ("yq .", "a: \"true\"\n", "a: \"true\"\n"),
        ("yq --unwrapScalar=false .a", "a: \"true\"\n", "\"true\"\n"),
        ("yq -r=false .a", "a: \"true\"\n", "\"true\"\n"),
        ("yq -ojson .a", "a: \"true\"\n", "\"true\"\n"),
        ("yq -ojson -r .a", "a: \"true\"\n", "true\n"),
        ("yq --unwrapScalar=false -r .a", "a: \"true\"\n", "true\n"),
        (
            "yq -r --unwrapScalar=false .a",
            "a: \"true\"\n",
            "\"true\"\n",
        ),
        (
            "yq eval-all '.a | type'",
            "a: 1\n---\na: 2\n",
            "!!int\n---\n!!int\n",
        ),
        ("yq -0 .a", "a: \"true\"\n", "true\0"),
        ("yq -0 -ojson .a", "a: \"a\\0b\"\n", "\"a\\u0000b\"\0"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn yq_unwrapped_nul_cannot_be_used_with_nul_separated_output() {
    for command in ["yq -0 .a", "yq -0 -r .a", "yq -0 -ojson -r .a"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some("a: \"a\\0b\"\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            "Error: can't serialise value because it contains NUL char and you are using NUL separated output\n"
        );
    }
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "yq -0 '.[]'",
            ExecOptions {
                stdin: Some("- ok\n- \"a\\0b\"\n- after\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "ok\0");
    assert_eq!(
        result.stderr,
        "Error: can't serialise value because it contains NUL char and you are using NUL separated output\n"
    );
}

#[test]
fn yq_inferred_json_output_keeps_quotes_unless_yaml_is_requested() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/doc.json",
        b"{\"a\":\"true\"}",
        &Default::default(),
    ))
    .unwrap();
    for (command, expected) in [
        ("yq .a /doc.json", "\"true\"\n"),
        ("yq -oyaml .a /doc.json", "true\n"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
    }
}

#[test]
fn yq_scalar_unwrapping_applies_to_inplace_and_split_output() {
    for (flags, expected) in [("", "true\n"), ("--unwrapScalar=false", "\"true\"\n")] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/doc.yml",
            b"a: \"true\"\n",
            &Default::default(),
        ))
        .unwrap();
        let split = shell
            .exec(&format!("yq {flags} -s '\"piece\"' .a /doc.yml"))
            .unwrap();
        assert_eq!(split.exit_code, 0, "{split:?}");
        assert_eq!(split.stdout, "");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/piece.yml",
                &Default::default()
            ))
            .unwrap(),
            expected.as_bytes()
        );
        let inplace = shell.exec(&format!("yq {flags} -i .a /doc.yml")).unwrap();
        assert_eq!(inplace.exit_code, 0, "{inplace:?}");
        assert_eq!(inplace.stdout, "");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/doc.yml", &Default::default())).unwrap(),
            expected.as_bytes()
        );
    }
}

#[test]
fn yq_nul_output_failure_preserves_the_inplace_source() {
    let source = b"- ok\n- \"a\\0b\"\n- after\n";
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/doc.yml",
        source,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("yq -i -0 '.[]' /doc.yml").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(
        result.stderr,
        "Error: can't serialise value because it contains NUL char and you are using NUL separated output\n"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/doc.yml", &Default::default())).unwrap(),
        source
    );
}
