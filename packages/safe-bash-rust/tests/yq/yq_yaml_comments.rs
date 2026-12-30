use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::collections::BTreeMap;
use std::sync::Arc;

#[test]
fn yq_head_comments_belong_to_selected_nodes() {
    // Recorded Mike Farah yq 4.53.3/4.54.3 behavior; no reference tool runs here.
    for header in ["# title\n", ""] {
        let input = format!("{header}a: first\n# next\nb: second\n");
        for (expression, yaml, json) in [
            (
                "head_comment",
                if header.is_empty() { "\n" } else { "title\n" },
                if header.is_empty() {
                    "\"\"\n"
                } else {
                    "\"title\"\n"
                },
            ),
            (".a | key | head_comment", "\n", "\"\"\n"),
            (".b | key | head_comment", "next\n", "\"next\"\n"),
            (".a | head_comment", "\n", "\"\"\n"),
            (".b | head_comment", "\n", "\"\"\n"),
            (
                "[... | select(is_key) | head_comment]",
                "- \"\"\n- next\n",
                "[\"\",\"next\"]\n",
            ),
            ("[.[] | head_comment]", "- \"\"\n- \"\"\n", "[\"\",\"\"]\n"),
        ] {
            for (options, expected) in [("", yaml), ("-o=json -I=0", json)] {
                let mut shell = Shell::new(
                    Arc::new(MemoryVfs::new().fuse()),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let setup = shell
                    .exec_with_options(
                        "cat > /input.yml",
                        ExecOptions {
                            stdin: Some(input.clone()),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert_eq!(setup.exit_code, 0, "{setup:?}");
                let command = format!("yq {options} '{expression}' /input.yml");
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
                assert_eq!(result.stderr, "", "{command}");
                assert!(!result.used_typescript_bridge, "{command}");
                assert_eq!(result.stdout, expected, "{command} on {input:?}");
                assert_eq!(shell.exec("cat /input.yml").unwrap().stdout, input);
            }
        }
    }
}

#[test]
fn yq_comment_assignments_edit_metadata() {
    // Recorded Mike Farah yq 4.53.3/4.54.3 output; no reference tool runs here.
    for (input, expression, expected) in [
        (
            "a: hi\n",
            ".a head_comment = \"comment\"",
            "a: hi\n# comment\n",
        ),
        (
            "a: hi\n",
            ".a line_comment = \"comment\"",
            "a: hi # comment\n",
        ),
        (
            "a: 1 # old\nb: &v 2\n",
            ".a head_comment = \"hello\"",
            "a: 1 # old\n# hello\nb: &v 2\n",
        ),
        (
            "a: 1 # old\nb: &v 2\n",
            ".a line_comment = \"\"",
            "a: 1\nb: &v 2\n",
        ),
        (
            "- one # old\n- two\n",
            ".[0] head_comment = \"hello\"",
            "# hello\n- one # old\n- two\n",
        ),
        (
            "- one # old\n- two\n",
            ".[0] line_comment = \"hello\"",
            "- one # hello\n- two\n",
        ),
        (
            "a:\n  b: 1\nc: 2\n",
            ".a head_comment = \"hello\"",
            "a:\n  # hello\n  b: 1\nc: 2\n",
        ),
        (
            "a: dog\nb: cat\n",
            ".[] line_comment |= .",
            "a: dog # dog\nb: cat # cat\n",
        ),
        (
            "a: dog\n",
            ".a line_comment = (\"first\", \"second\")",
            "a: dog # first\n",
        ),
        (
            "a: dog\n",
            ".a line_comment = \"one\\ntwo\"",
            "a: dog # one\n\n# two\n",
        ),
        (
            "a: hi\n",
            ".\"a head_comment\" = \"value\"",
            "a: hi\na head_comment: value\n",
        ),
        (
            "a: hi\n",
            ".line_comment = \"value\"",
            "a: hi\nline_comment: value\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("yq '{}'", expression.replace('\'', "'\\''")),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{expression}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{expression}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, expected, "{expression}");
    }
}

#[test]
fn yq_comment_assignments_obey_memory_limits() {
    for metadata in ["head_comment", "line_comment"] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(safe_bash_rust::ShellLimits {
            max_memory_bytes: 8192,
            ..Default::default()
        });
        let result = shell
            .exec_with_options(
                &format!("yq '.[] {metadata} = (\"a\" * 512)'"),
                ExecOptions {
                    stdin: Some(format!("[{}]", ["1"; 16].join(","))),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains("maxMemoryBytes"), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn yq_removes_trailing_yaml_comments_without_changing_scalar_values() {
    for (yaml, expected) in [
        (
            "title: \"issue #7\" # editorial\ncount: 3 # units\n",
            "{\"title\":\"issue #7\",\"count\":3}\n",
        ),
        (
            "title: 'issue #7' # editorial\nplain: issue#7 # editorial\napostrophe: user's issue # editorial\nquote: say \"hello # editorial\ncount: 3\t# units\n",
            "{\"title\":\"issue #7\",\"plain\":\"issue#7\",\"apostrophe\":\"user's issue\",\"quote\":\"say \\\"hello\",\"count\":3}\n",
        ),
        (
            "values: # list\n  - 3 # units\n  - 'issue #7' # editorial\nempty: # nothing\nflag: true # enabled\n",
            "{\"values\":[3,\"issue #7\"],\"empty\":null,\"flag\":true}\n",
        ),
        (
            "values: [3, 'issue #7'] # editorial\nobject: {count: 3, title: 'issue #7'} # editorial\n",
            "{\"values\":[3,\"issue #7\"],\"object\":{\"count\":3,\"title\":\"issue #7\"}}\n",
        ),
        (
            "title: | # literal\n  issue #7\nfolded: > # folded\n  #7\n",
            "{\"title\":\"issue #7\\n\",\"folded\":\"#7\\n\"}\n",
        ),
        ("3 # units\n", "3\n"),
        ("'issue: #7' # editorial\n", "\"issue: #7\"\n"),
        (
            "title: &title 'issue #7' # editorial\ncopy: *title # reference\n",
            "{\"title\":\"issue #7\",\"copy\":\"issue #7\"}\n",
        ),
        ("- # entry\n  count: 3 # units\n", "[{\"count\":3}]\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let script = format!(
            "printf %s '{}' | yq -I 0 -p=yaml -o=json .",
            yaml.replace('\'', "'\\''")
        );
        let result = shell
            .exec_with_options(
                &script,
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
        assert_eq!(result.exit_code, 0, "{script}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{script}");
        assert_eq!(result.stdout, expected, "{script}");
    }
}

#[test]
fn yq_comments_leave_quoted_escape_sequences_unchanged() {
    for value in [
        r#""say \" #7""#,
        r#""path \\ #7""#,
        "'it''s #7'",
        r#""end \\""#,
    ] {
        let mut outputs = Vec::new();
        for comment in ["", " # editorial"] {
            let (mut shell, _) = Shell::with_memory_fs();
            let yaml = format!("title: {value}{comment}\n");
            let script = format!(
                "printf %s '{}' | yq -I 0 -p=yaml -o=json .",
                yaml.replace('\'', "'\\''")
            );
            let result = shell
                .exec_with_options(
                    &script,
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
            assert_eq!(result.exit_code, 0, "{script}: {}", result.stderr);
            assert_eq!(result.stderr, "", "{script}");
            outputs.push(result.stdout);
        }
        assert_eq!(outputs[0], outputs[1], "{value}");
    }
}
