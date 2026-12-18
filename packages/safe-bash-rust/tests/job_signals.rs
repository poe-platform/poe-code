use safe_bash_rust::Shell;

#[test]
fn virtual_job_signals() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (stop, resume) in [
        ("-STOP", "-CONT"),
        ("-n 20", "-n 18"),
        ("-TTIN", "-SIGCONT"),
        ("-22", "-18"),
    ] {
        let out = shell.exec(
            &format!("(exit 7) & kill {stop} %1; echo stop=$?; jobs -s; jobs -r; wait %1; echo wait=$?; kill {resume} %1; echo resume=$?; jobs -s; jobs -r; wait %1; echo exit=$?")
        ).unwrap();
        assert_eq!(out.stderr, "", "{stop}");
        assert_eq!(out.exit_code, 0);
        let signal = match stop {
            "-STOP" => 19,
            "-n 20" => 20,
            "-TTIN" => 21,
            _ => 22,
        };
        assert_eq!(
            out.stdout,
            format!(
                "stop=0\n[1]+  {:<24}( exit 7 ) &\nwait={}\nresume=0\n[1]+  {:<24}( exit 7 ) &\nexit=7\n",
                "Stopped",
                128 + signal,
                "Running"
            )
        );
        shell.exec("wait").unwrap();
    }
    for signal in ["CHLD", "URG", "WINCH", "17", "23", "28", "CONT"] {
        let out = shell
            .exec(&format!(
                "(exit 7) & kill -{signal} %1; echo kill=$?; wait %1"
            ))
            .unwrap();
        assert_eq!(out.stderr, "");
        assert_eq!(out.stdout, "kill=0\n");
        assert_eq!(out.exit_code, 7);
        shell.exec("wait").unwrap();
    }
    let out = shell
        .exec("true & kill -STOP %1; kill -TERM %1; wait %1")
        .unwrap();
    assert_eq!(out.stderr, "");
    assert_eq!(out.exit_code, 143);
}

#[test]
fn stopped_jobs_survive_wait_and_disown_running() {
    let (mut shell, _) = Shell::with_memory_fs();
    let out = shell.exec("(exit 9) & pid=$!; kill -STOP $pid; kill -0 $pid; echo probe=$?; wait -n; echo next=$?; wait; disown -r; jobs -s; kill -CONT $pid; wait $pid").unwrap();
    assert_eq!(out.stderr, "");
    assert_eq!(
        out.stdout,
        format!("probe=0\nnext=127\n[1]+  {:<24}( exit 9 ) &\n", "Stopped")
    );
    assert_eq!(out.exit_code, 9);
}

#[test]
fn job_signal_errors_and_cleanup() {
    let (mut shell, _) = Shell::with_memory_fs();
    for command in [
        "kill -STOP %99",
        "kill -CONT 999999",
        "kill -WINCH %99",
        "kill -32 %1",
    ] {
        let out = shell.exec(command).unwrap();
        assert_eq!(out.exit_code, 1, "{command}");
        assert!(!out.stderr.is_empty(), "{command}");
        assert_eq!(out.stdout, "");
    }
    let out = shell
        .exec("true & kill -STOP %1; disown %1; jobs -s; kill -CONT %1")
        .unwrap();
    assert_eq!(out.exit_code, 1);
    assert_eq!(out.stdout, "");
    assert!(out.stderr.contains("no such job"));
}
