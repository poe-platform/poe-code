use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell, ShellLimits};

#[test]
fn yq_ireduce_sums_bound_items() {
    // Recorded Mike Farah yq 4.53.3 and 4.54.3 output.
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "yq '.[] as $item ireduce (0; . + $item)'",
            ExecOptions {
                stdin: Some("[1, 2, 3]\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "6\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn yq_ireduce_merges_all_documents() {
    // Recorded Mike Farah yq 4.53.3 and 4.54.3 output.
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "yq eval-all '. as $item ireduce ({}; . * $item)'",
            ExecOptions {
                stdin: Some("a: 1\n---\nb: 2\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "a: 1\nb: 2\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn yq_ireduce_keeps_initial_context_and_nested_bindings() {
    for (expression, input, expected) in [
        (".[] as $item ireduce (42; . + $item)", "[]", "42\n"),
        (
            ".values[] as $item ireduce (.initial; . + $item)",
            r#"{"initial":10,"values":[1,2,3]}"#,
            "16\n",
        ),
        (
            ".initial as $initial | .values[] as $item ireduce ($initial; . + $item)",
            r#"{"initial":10,"values":[1,2,3]}"#,
            "16\n",
        ),
        (
            ".[] as $item ireduce (0; . + ($item[] as $item ireduce (0; . + $item)))",
            "[[1,2],[3,4]]",
            "10\n",
        ),
        (
            ".[] as $item ireduce ((0, 10); . + $item)",
            "[1,2,3]",
            "6\n16\n",
        ),
        (
            "(.[] | select(. > 1)) as $item ireduce (0; . + $item) | . * 2",
            "[1,2,3]",
            "10\n",
        ),
        (".[] as\t$item\nireduce(0; . + $item)", "[1,2,3]", "6\n"),
        (
            r#".[] as $item ireduce ("as $x ireduce (;|)"; . + $item)"#,
            r#"["!"]"#,
            "\"as $x ireduce (;|)!\"\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("yq -ojson -I0 '{expression}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{expression}: {result:?}");
        assert_eq!(result.stdout, expected, "{expression}");
        assert_eq!(result.stderr, "", "{expression}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn yq_ireduce_keeps_document_and_file_metadata() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (path, source) in [("/a.yml", "a: 1\n---\na: 2\n"), ("/b.yml", "a: 3\n")] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            source.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    let result = shell.exec("yq ea -ojson -I0 '. as $item ireduce ([]; . + [($item | fileIndex), ($item | documentIndex), $item.a])' /a.yml /b.yml").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "[0,0,1,0,1,2,1,0,3]\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn yq_ireduce_distinguishes_eval_from_eval_all() {
    for (mode, expected) in [("eval", "3\n7\n"), ("eval-all", "10\n")] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("yq {mode} -ojson -I0 '.[] as $item ireduce (0; . + $item)'"),
                ExecOptions {
                    stdin: Some("[1,2]\n---\n[3,4]\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{mode}: {result:?}");
        assert_eq!(result.stdout, expected, "{mode}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn yq_ireduce_publishes_inplace_through_the_vfs() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data.yml",
        b"a: 1\n---\nb: 2\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("yq ea -i '. as $item ireduce ({}; . * $item)' /data.yml")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/data.yml",
            &Default::default()
        ))
        .unwrap(),
        b"a: 1\nb: 2\n"
    );
}

#[test]
fn yq_ireduce_rejects_malformed_accumulators() {
    for expression in [
        ".[] as $item ireduce (0)",
        ".[] as $item ireduce (; . + $item)",
        ".[] as $item ireduce (0;)",
        ".[] as $item ireduce (0; .; .)",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("yq '{expression}'"),
                ExecOptions {
                    stdin: Some("[1,2]".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{expression}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            "Error: bad expression, please check expression syntax\n"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn yq_ireduce_does_not_rewrite_literals_or_unrelated_file_selections() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("yq ea -n 'select(fileIndex == 0) | \". as $item ireduce (; .)\"'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, ". as $item ireduce (; .)\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn yq_ireduce_enforces_step_and_memory_limits() {
    for (expression, limits, expected) in [
        (
            ".[] as $item ireduce (0; . + $item)",
            ShellLimits {
                max_loop_iterations: 20,
                ..ShellLimits::default()
            },
            "maxSteps",
        ),
        (
            ".[] as $item ireduce (\"x\"; . + .)",
            ShellLimits {
                max_memory_bytes: 4096,
                ..ShellLimits::default()
            },
            "maxMemoryBytes",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(limits);
        let result = shell
            .exec_with_options(
                &format!("yq '{expression}'"),
                ExecOptions {
                    stdin: Some("[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains(expected), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}
