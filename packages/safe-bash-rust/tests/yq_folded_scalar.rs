use config_mutations_rust::{value::Value, yaml};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn yq_preserves_block_scalar_paragraphs() {
    for (scalar, expected) in [
        (">\n  one\n  two\n\n  three\n", "one two\\nthree\\n"),
        (">\n  one\n\n\n  two\n", "one\\n\\ntwo\\n"),
        (">\n\n  one\n  two\n\n", "\\none two\\n"),
        (">\n  one\n    two\n  three\n", "one\\n  two\\nthree\\n"),
        ("|\n  one\n  two\n\n  three\n", "one\\ntwo\\n\\nthree\\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!(
                    "printf %s 'description: {scalar}next: yes\n' | yq -I 0 -p=yaml -o=json ."
                ),
                ExecOptions {
                    cwd: Some("/".into()),
                    env: BTreeMap::from([
                        ("LC_ALL".into(), "C".into()),
                        ("TZ".into(), "UTC".into()),
                    ]),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{scalar}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{scalar}");
        assert_eq!(
            result.stdout,
            format!("{{\"description\":\"{expected}\",\"next\":\"yes\"}}\n"),
            "{scalar}"
        );
    }
}

#[test]
fn yq_inplace_preserves_folded_memo_when_updating_revision() {
    for (header, trailing, ending) in [
        (">-", "\n", ""),
        (">", "\n\n", "\n"),
        (">+", "\n\n", "\n\n"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let input = format!(
            "revision: 4\nmemo: {header}\n  Review invoice totals\n  before approval.{trailing}"
        );
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/report.yaml",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("yq -i '.revision += 1' /report.yaml").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let saved = String::from_utf8(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/report.yaml",
                &Default::default(),
            ))
            .unwrap(),
        )
        .unwrap();
        let parsed = yaml::parse(&saved.encode_utf16().collect::<Vec<_>>(), None).unwrap();
        assert_eq!(
            parsed.value.get("revision"),
            Some(&Value::Number(5.0)),
            "{saved}"
        );
        assert_eq!(
            parsed.value.get("memo"),
            Some(&Value::String(
                format!("Review invoice totals before approval.{ending}")
                    .encode_utf16()
                    .collect()
            )),
            "{saved}"
        );
    }
}

#[test]
fn yq_folded_headers_preserve_indentation_and_chomping() {
    for (input, expected) in [
        (
            "memo: >- # strip\n  one\n  two\n\nnext: 2\n",
            r#"{"memo":"one two","next":2}"#,
        ),
        (
            "memo: >+\n  one\n\n  two\n\nnext: 2\n",
            r#"{"memo":"one\ntwo\n\n","next":2}"#,
        ),
        (
            "memo: >2-\n    one\n    two\nnext: 2\n",
            r#"{"memo":"  one\n  two","next":2}"#,
        ),
        (
            "memo: >-2\n  one\n  two\nnext: 2\n",
            r#"{"memo":"one two","next":2}"#,
        ),
        (
            "memo: >+\n\n  # body  \n  ---\n\n",
            r#"{"memo":"\n# body   ---\n\n"}"#,
        ),
        (
            "memo: >-\n  one\n\n    two\n\n  three\n",
            r#"{"memo":"one\n\n  two\n\nthree"}"#,
        ),
        ("memo: >+\n  one", r#"{"memo":"one"}"#),
        ("memo: >\n  one", r#"{"memo":"one"}"#),
        ("memo: >-\nnext: 2\n", r#"{"memo":"","next":2}"#),
        ("memo: >+\n\n\nnext: 2\n", r#"{"memo":"\n\n","next":2}"#),
        ("- >-\n  one\n  two\n- end\n", r#"["one two","end"]"#),
        (
            "- memo: >2+\n    one\n    two\n\n  next: 2\n",
            r#"[{"memo":"one two\n\n","next":2}]"#,
        ),
        (
            "outer:\n  memo: >-\n    one\n      two\n    three\n  next: 2\n",
            r#"{"outer":{"memo":"one\n  two\nthree","next":2}}"#,
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "yq -I 0 -p=yaml -o=json .",
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, format!("{expected}\n"), "{input}");
    }
}
