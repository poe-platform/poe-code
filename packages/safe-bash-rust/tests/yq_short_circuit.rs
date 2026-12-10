use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn yq_logical_operators_skip_decisive_right_operands() {
    for (expression, evaluated, all) in [
        ("false and (1 + {})", "false\nfalse\n", "false\nfalse\n"),
        ("true or (1 + {})", "true\ntrue\n", "true\ntrue\n"),
        ("false and true", "false\nfalse\n", "false\nfalse\n"),
        ("true or false", "true\ntrue\n", "true\ntrue\n"),
        (
            ". and (true,false)",
            "false\ntrue\nfalse\n",
            "false\ntrue\ntrue\nfalse\nfalse\n",
        ),
        (
            ". or (true,false)",
            "true\nfalse\ntrue\n",
            "true\ntrue\nfalse\nfalse\ntrue\n",
        ),
        ("(. and true) | documentIndex", "0\n0\n", "0\n0\n0\n"),
        (
            "(. or false) | filename",
            "\"\"\n\"\"\n",
            "\"\"\n\"\"\n\"\"\n",
        ),
        ("$missing and (1 + {})", "false\nfalse\n", "false\n"),
        ("$missing or $missing", "false\nfalse\n", "false\n"),
    ] {
        for (mode, expected) in [("eval", evaluated), ("eval-all", all)] {
            let (mut shell, fs) = Shell::with_memory_fs();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.yaml",
                b"false\n---\ntrue\n",
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec(&format!("yq {mode} -ojson -I0 '{expression}' /input.yaml"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{mode} {expression}: {result:?}");
            assert_eq!(result.stdout, expected, "{mode} {expression}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn logical_metadata_does_not_advance_the_next_input_document() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.yaml",
        b"false\n---\ntrue\n---\nfalse\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("yq -ojson -I0 '(. and true), documentIndex' /input.yaml")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "false\n0\ntrue\n1\nfalse\n2\n");
    assert_eq!(result.stderr, "");
}
