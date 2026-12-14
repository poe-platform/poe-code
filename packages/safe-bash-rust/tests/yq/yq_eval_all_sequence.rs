use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_eval_all_preserves_sequence_order_and_collects_in_context() {
    for (expression, expected) in [
        (".a, .b", "1\n2\n10\n20\n"),
        ("(.a, .b) | . + 1", "2\n3\n11\n21\n"),
        ("[.a, .b]", "[1,10,2,20]\n"),
        ("[documentIndex, .a]", "[0,1,1,2]\n"),
        (".a | [.]", "[1]\n[2]\n"),
        ("[.a] | .[]", "1\n2\n"),
        ("[.a | [.]]", "[[1],[2]]\n"),
        ("[]", "[]\n"),
        (".a | []", "[]\n[]\n"),
        ("select(documentIndex == 1) | [.a,.b]", "[2,20]\n"),
        ("select(documentIndex == 1) | .a, .b", "2\n10\n20\n"),
        (".a + .b", "11\n21\n12\n22\n"),
        (".a + 1", "2\n2\n3\n3\n"),
        (".a as $x | .b + $x", "11\n21\n12\n22\n"),
        (".a as $x | [$x]", "[1,1]\n[2,2]\n"),
        (".a as $x | (.b, $x)", "10\n20\n1\n10\n20\n2\n"),
        (". as $x | $x.a", "1\n2\n"),
        (".a as $x | $x | documentIndex", "0\n1\n"),
        (".a as $x | select(false) | $x", "1\n2\n"),
        ("(.a,.b) | . as $x | . + $x", "2\n4\n20\n40\n"),
        (
            ".a as $x | [(.b as $y | $y), $x]",
            "[10,1,20,1]\n[10,2,20,2]\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("yq eval-all -ojson -I0 '{expression}'"),
                ExecOptions {
                    stdin: Some("a: 1\nb: 10\n---\na: 2\nb: 20\n".into()),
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
fn yq_eval_all_preserves_result_origins() {
    for (expression, expected) in [
        (".a, .b", "1\n---\n2\n---\n10\n---\n20\n"),
        (
            "select(documentIndex == 1) | .a, .b",
            "2\n---\n10\n---\n20\n",
        ),
        (".a + 1", "2\n2\n---\n3\n3\n"),
        (".a | [.]", "- 1\n---\n- 2\n"),
        ("[.a]", "- 1\n- 2\n"),
        (".a | type", "!!int\n---\n!!int\n"),
        ("{\"a\": .a}", "a: 1\n---\na: 2\n"),
        ("select(documentIndex == 1) | [.a], 0", "- 2\n0\n0\n"),
        ("select(documentIndex == 1) | .a, 0", "2\n---\n0\n0\n"),
        ("documentIndex + 1", "1\n1\n2\n2\n"),
    ] {
        for flag in ["", "-N"] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    &format!("yq eval-all -r {flag} '{expression}'"),
                    ExecOptions {
                        stdin: Some("a: 1\nb: 10\n---\na: 2\nb: 20\n".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{expression}: {result:?}");
            assert_eq!(
                result.stdout,
                if flag.is_empty() {
                    expected.into()
                } else {
                    expected.replace("---\n", "")
                },
                "{flag} {expression}"
            );
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn yq_eval_all_selects_files_without_losing_document_metadata() {
    for (expression, expected) in [
        ("select(fileIndex == 0) | .a", "1\n2\n"),
        ("[fileIndex, documentIndex, .a]", "[0,0,1,0,1,2,1,0,3]\n"),
        ("select(fi == 1) | .a, select(fi == 0) | .b", "3\n10\n20\n"),
        (
            "select(fileIndex == 0) * select(fileIndex == 1)",
            "{\"a\":3,\"b\":30}\n{\"a\":3,\"b\":30}\n",
        ),
        (". as $item ireduce ({}; . * $item)", "{\"a\":3,\"b\":30}\n"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/a.yml",
            b"a: 1\nb: 10\n---\na: 2\nb: 20\n",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/b.yml",
            b"a: 3\nb: 30\n",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!("yq ea -ojson -I0 '{expression}' /a.yml /b.yml"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{expression}: {result:?}");
        assert_eq!(result.stdout, expected, "{expression}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn yq_eval_all_bounds_intermediate_sequences_and_cross_products() {
    use safe_bash_rust::ShellLimits;
    for (expression, limits, expected) in [
        (
            ".a + .b",
            ShellLimits {
                max_loop_iterations: 6,
                ..ShellLimits::default()
            },
            "maxSteps",
        ),
        (
            "[range(0; 10000)]",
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
                &format!("yq ea '{expression}'"),
                ExecOptions {
                    stdin: Some("a: 1\nb: 10\n---\na: 2\nb: 20\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{expression}: {result:?}");
        assert!(result.stderr.contains(expected), "{expression}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
}
