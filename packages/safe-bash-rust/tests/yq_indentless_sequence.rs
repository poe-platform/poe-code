use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn yq_compact_nested_sequences_keep_types_and_scalar_text() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (input, expected) in [
        ("- - - 1\n    - 2\n  - 3\n- - 4\n", "[[[1,2],3],[4]]\n"),
        (
            "a:\n  - -\n  - - 3\nb: ok\n",
            "{\"a\":[[null],[3]],\"b\":\"ok\"}\n",
        ),
        (
            "a: |\n  - - text\nb:\n  - \"- - quoted\"\n  - - 5\n    - 6\n",
            "{\"a\":\"- - text\\n\",\"b\":[\"- - quoted\",[5,6]]}\n",
        ),
    ] {
        let result = shell
            .exec_with_options(
                "yq -ojson -I0 .",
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
            (0, expected, ""),
            "{input}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn yq_sequence_anchors_respect_document_scope() {
    let (mut shell, _) = Shell::with_memory_fs();
    let anchored = shell
        .exec_with_options(
            "yq -ojson -I0 .",
            ExecOptions {
                stdin: Some("a:\n  - &item\n    b:\n      c: 1\ncopy: *item\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(
        (
            anchored.exit_code,
            anchored.stdout.as_str(),
            anchored.stderr.as_str()
        ),
        (
            0,
            "{\"a\":[{\"b\":{\"c\":1}}],\"copy\":{\"b\":{\"c\":1}}}\n",
            ""
        )
    );
    for input in ["a:\n  - *missing\n", "a: &item 1\n---\na:\n  - *item\n"] {
        let result = shell
            .exec_with_options(
                "yq .",
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert!(result.stderr.contains("unknown alias"), "{result:?}");
    }
    let result = shell
        .exec_with_options(
            "yq -ojson -I0 .",
            ExecOptions {
                stdin: Some("a:\n  - &item 1\n  - *item\n---\na:\n  - &item 2\n  - *item\n".into()),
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
        (0, "{\"a\":[1,1]}\n{\"a\":[2,2]}\n", "")
    );
}

#[test]
fn yq_zero_and_one_indent_keep_minimum_yaml_layout() {
    let input = "a:\n  b:\n    - 1\n    - 2\n";
    let (mut shell, _) = Shell::with_memory_fs();
    for flags in ["", "-I0", "-I1"] {
        let result = shell
            .exec_with_options(
                &format!("yq {flags} ."),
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
            (0, input, ""),
            "{flags}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn yq_keeps_indentless_sequences_inside_mapping_values() {
    for (input, expected) in [
        (
            "targets:\n- a\n- b\nname: docs\n",
            r#"{"targets":["a","b"],"name":"docs"}"#,
        ),
        (
            "config:\n  targets:\n  - a\n  - b\n  name: docs\nactive: true\n",
            r#"{"config":{"targets":["a","b"],"name":"docs"},"active":true}"#,
        ),
        (
            "targets:\n# comment\n\n- a\n-\nname: docs\n",
            r#"{"targets":["a",null],"name":"docs"}"#,
        ),
        (
            "targets:\n- name: first\n  enabled: true\n- name: second\nname: docs\n",
            r#"{"targets":[{"name":"first","enabled":true},{"name":"second"}],"name":"docs"}"#,
        ),
        (
            "targets: &items\n- a\n- b\ncopy: *items\nname: docs\n",
            r#"{"targets":["a","b"],"copy":["a","b"],"name":"docs"}"#,
        ),
        (
            "- targets:\n  - a\n  - b\n  name: docs\n- name: next\n",
            r#"[{"targets":["a","b"],"name":"docs"},{"name":"next"}]"#,
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("printf %s '{input}' | yq -I 0 -p=yaml -o=json ."),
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
        assert_eq!(result.exit_code, 0, "{input}: {}", result.stderr);
        assert_eq!(result.stdout, format!("{expected}\n"), "{input}");
        assert_eq!(result.stderr, "", "{input}");
    }
}

#[test]
fn yq_preserves_sequence_and_mapping_boundaries() {
    for (input, expected) in [
        (
            "targets:\nname: docs\n",
            r#"{"targets":null,"name":"docs"}"#,
        ),
        (
            "targets:\n  - a\n  - b\nname: docs\n",
            r#"{"targets":["a","b"],"name":"docs"}"#,
        ),
        (
            "- targets:\n- name: docs\n",
            r#"[{"targets":null},{"name":"docs"}]"#,
        ),
        (
            "- targets:\n  name: docs\n",
            r#"[{"targets":null,"name":"docs"}]"#,
        ),
        (
            "-   targets:\n    - a\n    name: docs\n- name: next\n",
            r#"[{"targets":["a"],"name":"docs"},{"name":"next"}]"#,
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
        assert_eq!(result.exit_code, 0, "{input}: {}", result.stderr);
        assert_eq!(result.stdout, format!("{expected}\n"), "{input}");
        assert_eq!(result.stderr, "", "{input}");
    }
}
