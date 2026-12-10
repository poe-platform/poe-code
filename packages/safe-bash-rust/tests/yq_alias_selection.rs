use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn selected_aliases_keep_identity_in_yaml_and_expand_in_json() {
    for (definition, json) in [
        ("\"same\"", "\"same\""),
        ("[1, 2]", "[1,2]"),
        ("true", "true"),
        ("7", "7"),
        ("{x: 1}", "{\"x\":1}"),
    ] {
        let input = format!("a: &v {definition}\nb: *v\n");
        for expression in [".b", ".b?", ".b | select(.)", ".b as $v | $v"] {
            for (flags, expected) in [
                ("", "*v\n".to_owned()),
                ("--unwrapScalar=false", "*v\n".into()),
                ("-P", "*v\n".into()),
                ("-0", "*v\0".into()),
                ("-ojson -I0", format!("{json}\n")),
            ] {
                let (mut shell, _) = Shell::with_memory_fs();
                let result = shell
                    .exec_with_options(
                        &format!("yq {flags} '{expression}'"),
                        ExecOptions {
                            stdin: Some(input.clone()),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                assert_eq!(
                    result.stdout, expected,
                    "{definition}: {flags} {expression}"
                );
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
            }
        }
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.yaml",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("yq '[.b, .b]' /input.yaml").unwrap();
        assert_eq!(result.stdout, "- *v\n- *v\n", "{result:?}");
        let split = shell.exec("yq -s '\"piece\"' .b /input.yaml").unwrap();
        assert_eq!(split.exit_code, 0, "{split:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/piece.yml",
                &Default::default()
            ))
            .unwrap(),
            b"*v\n"
        );
        let saved = shell.exec("yq -i .b /input.yaml").unwrap();
        assert_eq!(saved.exit_code, 0, "{saved:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/input.yaml",
                &Default::default()
            ))
            .unwrap(),
            b"*v\n"
        );
    }
}

#[test]
fn alias_identity_does_not_survive_replacement_or_leak_between_documents() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (input, expression, expected) in [
        ("a: &v true\nb: *v\n", ".b != false", "true\n"),
        ("a: &v same\nb: *v\n", ".b | . = \"new\"", "new\n"),
        (
            "a: &v same\nb: *v\n",
            ".b = \"new\"",
            "a: &v same\nb: new\n",
        ),
        ("a: &v same\nb: *v\n", "explode(.) | .b", "same\n"),
        (
            "a: &first same\nb: *first\n---\na: &second other\nb: *second\n",
            ".b",
            "*first\n---\n*second\n",
        ),
        (
            "a: &v same\nb: *v\nc: &v other\nd: *v\n",
            ".b, .d",
            "*v\n*v\n",
        ),
    ] {
        let result = shell
            .exec_with_options(
                &format!("yq '{expression}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected, "{expression}: {input}");
        assert_eq!(result.stderr, "");
    }
}
