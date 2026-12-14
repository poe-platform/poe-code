use safe_bash_rust::{ExecOptions, Shell, ShellLimits};

#[test]
fn yq_literal_chains_preserve_document_combinations_and_context() {
    for (expression, expected) in [
        (".a + 1 + 2", "4\n4\n4\n4\n5\n5\n5\n5\n"),
        ("(.a + 1 + 2)", "4\n4\n4\n4\n5\n5\n5\n5\n"),
        ("(.a + 1) + 2", "4\n4\n4\n4\n5\n5\n5\n5\n"),
        (".a + (1 + 2)", "4\n4\n4\n4\n5\n5\n5\n5\n"),
        (".a * 2 + 3", "5\n5\n5\n5\n10\n10\n10\n10\n"),
        (".b - 3 - 2", "9\n9\n9\n9\n19\n19\n19\n19\n"),
        ("select(.a > 0) | .a + 1 + 2", "4\n4\n4\n4\n5\n5\n5\n5\n"),
        ("select(documentIndex == 1) | .a + 1 + 2", "5\n"),
        ("select(false) | .a + 1 + 2", ""),
        (".a | . + 1 + 2", "4\n5\n"),
        ("(.a, .b) | . + 1 + 2", "4\n5\n13\n23\n"),
        ("[.a + 1 + 2]", "[4,5]\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("yq ea -ojson -I0 '{expression}'"),
                ExecOptions {
                    stdin: Some("a: 1\nb: 10\n---\na: 2\nb: 20\n".into()),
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
fn yq_literal_chain_cross_products_obey_limits() {
    for (expression, limits, expected) in [
        (
            ".a + 1 + 2",
            ShellLimits {
                max_loop_iterations: 12,
                ..ShellLimits::default()
            },
            "maxSteps",
        ),
        (
            ".a + 1 + 2 + 3 + 4 + 5 + 6",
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
                    stdin: Some("a: 1\n---\na: 2\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{expression}: {result:?}");
        assert!(result.stderr.contains(expected), "{expression}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
}
