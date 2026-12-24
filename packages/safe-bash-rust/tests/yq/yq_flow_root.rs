use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_rejects_unterminated_flow_input() {
    // Recorded Mike Farah yq 4.53.3 and 4.54.3 diagnostic.
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "yq '.'",
            ExecOptions {
                stdin: Some("a: [\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (
            1,
            "",
            "Error: bad file '-': yaml: while parsing a flow node at line 1: did not find expected node content\n"
        )
    );
}

#[test]
fn yq_preserves_literal_brackets() {
    for input in ["a: '['\n", "a: \"[\"\n", "a: '{'\n", "a: \"{\"\n"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "yq '.'",
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, input, "")
        );
    }
}

#[test]
fn yq_invalid_flow_files_fail_without_in_place_changes() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for input in ["a: [\n", "a: {\n", "a: [1\n", "a: {b: 1\n"] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.yaml",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        for command in [
            "yq . /input.yaml",
            "yq -i . /input.yaml",
            "yq ea . /input.yaml",
        ] {
            let result = shell.exec(command).unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.exit_code, 1, "{command}: {input:?}: {result:?}");
            assert_eq!(result.stdout, "");
            assert!(
                result
                    .stderr
                    .starts_with("Error: bad file '/input.yaml': yaml: "),
                "{result:?}"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/input.yaml",
                    &Default::default()
                ))
                .unwrap(),
                input.as_bytes(),
            );
        }
    }
}

#[test]
fn yq_nested_assignment_expands_an_empty_flow_root() {
    // Recorded Mike Farah yq 4.53.3 and 4.54.3 output.
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "yq '.a.b = 2'",
            ExecOptions {
                stdin: Some("{}\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "a:\n  b: 2\n", "")
    );
}

#[test]
fn yq_assignment_preserves_flow_style_only_for_existing_children() {
    // Recorded Mike Farah yq 4.53.3 results; no reference process runs in tests.
    for (input, expression, expected) in [
        ("{}\n", ".", "{}\n"),
        ("{}\n", ".a = 2", "a: 2\n"),
        ("{}\n", ".a.b |= 2", "a:\n  b: 2\n"),
        ("{}\n", ".a = {\"b\": 2}", "a:\n  b: 2\n"),
        ("{x: 1}\n", ".a.b = 2", "{x: 1, a: {b: 2}}\n"),
        ("{a: {}}\n", ".a.b = 2", "{a: {b: 2}}\n"),
        ("a: {}\n", ".a.b = 2", "a:\n  b: 2\n"),
        ("[]\n", ".[0].a = 2", "- a: 2\n"),
        ("a: []\n", ".a[0] = 2", "a:\n  - 2\n"),
        ("{a: 1}\n", "del(.a) | .b = 2", "b: 2\n"),
        ("{}\n", ".a.b = 2 | . style = \"flow\"", "{a: {b: 2}}\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("yq '{expression}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{expression} on {input:?}"
        );
    }
}

#[test]
fn yq_reads_root_flow_collections_without_inventing_mapping_keys() {
    for (input, expected) in [
        ("[{ok: true}, 1]", "[{\"ok\":true},1]\n"),
        ("[1, {ok: true}]", "[1,{\"ok\":true}]\n"),
        (
            "{threshold: 3, values: [4, 5]}",
            "{\"threshold\":3,\"values\":[4,5]}\n",
        ),
        (
            "{nested: {ok: true}, values: [null, false]}",
            "{\"nested\":{\"ok\":true},\"values\":[null,false]}\n",
        ),
        (
            "{\"api:v2\": \"ready, now\"} # comment",
            "{\"api:v2\":\"ready, now\"}\n",
        ),
        ("# comment\n[{ok: true}, 1]\n", "[{\"ok\":true},1]\n"),
        (
            "[{ok: true}]\n---\n{ok: false}\n",
            "[{\"ok\":true}]\n{\"ok\":false}\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("printf '%s' '{input}' | yq -I0 -o=json '.'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {result:?}");
        assert_eq!(result.stdout, expected, "{input}");
        assert_eq!(result.stderr, "");
    }
}
