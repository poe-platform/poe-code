use safe_bash_rust::Shell;

#[test]
fn background_sigint_matches_recorded_bash() {
    let reference: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/background-sigint.json")).unwrap();
    for case in reference["cases"].as_array().unwrap() {
        let (mut shell, _) = Shell::with_memory_fs();
        let out = shell.exec(case["script"].as_str().unwrap()).unwrap();
        assert_eq!(
            serde_json::json!({"exitCode": out.exit_code, "stdout": out.stdout, "stderr": out.stderr}),
            serde_json::json!({"exitCode": case["exitCode"], "stdout": case["stdout"], "stderr": case["stderr"]}),
            "{}",
            case["name"],
        );
    }
}
