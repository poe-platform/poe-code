use safe_bash_rust::Shell;

#[test]
fn background_ignored_term_matches_recorded_bash() {
    let reference: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/background-ignored-term.json")).unwrap();
    for case in reference["cases"].as_array().unwrap() {
        // Native Shell advances a virtual clock. The public WASM tests cover
        // real sleeps; these native cases keep children live with file gates.
        if case["requiresHostWait"] == true {
            continue;
        }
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
