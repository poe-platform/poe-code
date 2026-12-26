use safe_bash_rust::{Shell, ShellLimits};

#[test]
fn disown_wait_matches_recorded_bash() {
    let reference: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/disown-wait.json")).unwrap();
    for case in reference["cases"].as_array().unwrap() {
        let (mut shell, _) = Shell::with_memory_fs();
        let out = shell.exec(case["script"].as_str().unwrap()).unwrap();
        assert_eq!(out.exit_code, case["exitCode"], "{}", case["name"]);
        assert_eq!(out.stdout, case["stdout"], "{}", case["name"]);
        assert_eq!(out.stderr, case["stderr"], "{}", case["name"]);
    }
}

#[test]
fn disown_hides_jobs_without_waiting_for_or_abandoning_children() {
    for operand in ["\"$p\"", "%1", "", "-a", "-r"] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(ShellLimits {
            max_loop_iterations: 256,
            ..Default::default()
        });
        let out = shell
            .exec(&format!(
                r#"
            {{ touch ready; while [ ! -e release ]; do :; done; printf child; exit 7; }} & p=$!
            while [ ! -e ready ]; do :; done
            disown {operand}; printf 'disown:%s;' "$?"
            jobs
            wait "$p"; printf 'wait:%s;' "$?"
            wait "$p"; printf 'again:%s;' "$?"
            wait %1 2>/dev/null; printf 'job:%s;' "$?"
            disown "$p" 2>/dev/null; printf 'removed:%s;' "$?"
            touch release
        "#
            ))
            .unwrap();
        assert_eq!(out.exit_code, 0, "{operand}");
        assert_eq!(out.stderr, "", "{operand}");
        assert_eq!(
            out.stdout, "disown:0;wait:0;again:0;job:127;removed:1;child",
            "{operand}"
        );
        let out = shell.exec("jobs; wait \"$p\"; printf '%s' \"$?\"").unwrap();
        assert_eq!(out.stdout, "0", "{operand}");
        assert_eq!(out.stderr, "", "{operand}");
    }
}

#[test]
fn disown_nohup_keeps_the_job_and_its_exit_status() {
    let (mut shell, _) = Shell::with_memory_fs();
    let out = shell
        .exec(
            r#"
        { while [ ! -e release ]; do :; done; exit 7; } & p=$!
        disown -h "$p"
        jobs -p > listed; read -r listed < listed
        [ "$listed" = "$p" ]; printf 'listed:%s;' "$?"
        touch release; wait "$p"; printf 'wait:%s' "$?"
    "#,
        )
        .unwrap();
    assert_eq!(out.exit_code, 0);
    assert_eq!(out.stderr, "");
    assert_eq!(out.stdout, "listed:0;wait:7");
}
