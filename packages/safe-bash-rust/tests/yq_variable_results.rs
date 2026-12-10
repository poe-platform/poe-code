use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_unbound_variables_produce_no_values_and_do_not_update_paths() {
    let documents = "{\"a\":1,\"b\":10}\n{\"a\":2,\"b\":20}\n";
    for (expression, evaluated, all) in [
        ("$missing", "", ""),
        ("[$missing]", "[]\n[]\n", "[]\n"),
        ("select($missing)", "", ""),
        (".a + $missing", "1\n2\n", "1\n2\n"),
        ("$missing + .a", "1\n2\n", "1\n2\n"),
        ("$missing == $missing", "true\ntrue\n", "true\n"),
        ("$missing == null", "true\ntrue\n", "true\ntrue\n"),
        (".a == $missing", "false\nfalse\n", "false\nfalse\n"),
        ("$missing and true", "false\nfalse\n", "false\n"),
        ("false and $missing", "false\nfalse\n", "false\nfalse\n"),
        ("true or $missing", "true\ntrue\n", "true\ntrue\n"),
        ("$missing or .a", "true\ntrue\n", "true\ntrue\n"),
        ("map($missing)", "[]\n[]\n", "[]\n[]\n"),
        ("map(.)", "[1,10]\n[2,20]\n", "[1,10]\n[2,20]\n"),
        (".a = $missing", documents, documents),
        (".a |= $missing", documents, documents),
        (".a += $missing", documents, documents),
        (
            ".new = $missing",
            "{\"a\":1,\"b\":10,\"new\":null}\n{\"a\":2,\"b\":20,\"new\":null}\n",
            "{\"a\":1,\"b\":10,\"new\":null}\n{\"a\":2,\"b\":20,\"new\":null}\n",
        ),
        (
            ".new |= $missing",
            "{\"a\":1,\"b\":10,\"new\":null}\n{\"a\":2,\"b\":20,\"new\":null}\n",
            "{\"a\":1,\"b\":10,\"new\":null}\n{\"a\":2,\"b\":20,\"new\":null}\n",
        ),
        (".a as $x | .b, $x", "10\n20\n", "10\n20\n10\n20\n"),
        (
            ".a as $x | (.b, $x)",
            "10\n1\n20\n2\n",
            "10\n20\n1\n10\n20\n2\n",
        ),
        (".a | . as $x | ., $x", "1\n2\n", "1\n2\n"),
        (
            ".a as $x | .b as $y | ($x, $y)",
            "1\n10\n2\n20\n",
            "1\n10\n1\n20\n2\n10\n2\n20\n",
        ),
    ] {
        for (mode, expected) in [("eval", evaluated), ("eval-all", all)] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    &format!("yq {mode} -pjson -ojson -I0 '{expression}'"),
                    ExecOptions {
                        stdin: Some(documents.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{mode} {expression}: {result:?}");
            assert_eq!(result.stdout, expected, "{mode} {expression}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn yq_missing_values_do_not_change_jq_assignment_semantics() {
    for (expression, expected) in [(".a = empty", ""), (".a |= empty", "{\"b\":10}\n")] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("jq -c '{expression}'"),
                ExecOptions {
                    stdin: Some("{\"a\":1,\"b\":10}".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{expression}: {result:?}");
        assert_eq!(result.stdout, expected, "{expression}");
        assert_eq!(result.stderr, "");
    }
}

#[test]
fn yq_unbound_variable_respects_exit_status() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "yq -e '$missing'",
            ExecOptions {
                stdin: Some("a: 1\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "Error: no matches found\n");
}

#[test]
fn yq_inplace_keeps_values_when_the_variable_has_no_binding() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let source = b"a: 1\nb: 10\n---\na: 2\nb: 20\n";
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data.yml",
        source,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("yq -i '.a = $missing' /data.yml").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/data.yml",
            &Default::default()
        ))
        .unwrap(),
        source
    );
}
