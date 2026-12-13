use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn jq_map_visits_object_values() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "jq -c 'map(. + 1)'",
            ExecOptions {
                stdin: Some("{\"a\":1,\"b\":10}".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "[2,11]\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}
