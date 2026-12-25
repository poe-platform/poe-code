use safe_bash_rust::{
    AgentRunCommandRequest, PoeAgentShellHost, PoeAgentShellOptions, Shell, ShellLimits,
};

#[test]
fn background_job_quota_rejects_before_side_effects() {
    for maximum in [0, 1, 100_000] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(ShellLimits {
            max_background_jobs: maximum,
            ..Default::default()
        });
        let result = shell.exec("printf child & wait");
        if maximum == 0 {
            assert!(result.unwrap_err().contains("maxBackgroundJobs"));
            assert!(shell.exec("touch /unreachable & wait").unwrap_err().contains("maxBackgroundJobs"));
            assert_eq!(shell.exec("test ! -e /unreachable").unwrap().exit_code, 0);
        } else {
            let out = result.unwrap();
            assert_eq!((out.exit_code, out.stdout.as_str(), out.stderr.as_str()), (0, "child", ""));
        }
        assert_eq!(shell.exec("printf foreground").unwrap().stdout, "foreground");
    }
}

#[test]
fn background_job_quota_is_shared_and_released() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(ShellLimits {
        max_background_jobs: 1,
        max_loop_iterations: 64,
        ..Default::default()
    });
    for script in [
        "{ touch /unreachable & wait; } & wait",
        "{ while :; do :; done; } & touch /unreachable & wait",
    ] {
        assert!(shell.exec(script).unwrap_err().contains("maxBackgroundJobs"));
        assert_eq!(shell.exec("test ! -e /unreachable").unwrap().exit_code, 0);
    }
    let out = shell.exec("printf first & wait; printf second & wait").unwrap();
    assert_eq!((out.exit_code, out.stdout.as_str(), out.stderr.as_str()), (0, "firstsecond", ""));
    let out = shell.exec("{ while :; do :; done; } & kill $!; wait $!; printf recovered & wait").unwrap();
    assert_eq!((out.exit_code, out.stdout.as_str(), out.stderr.as_str()), (0, "recovered", ""));
}

#[test]
fn background_list_overlaps_foreground_and_wait_retains_status() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(ShellLimits {
        max_loop_iterations: 64,
        ..Default::default()
    });
    let result = shell.exec("{ while [ ! -e /ready ]; do :; done; printf child; exit 7; } & printf foreground; touch /ready; wait $!; printf ':%s' \"$?\"").unwrap();
    assert_eq!(
        (
            result.stdout.as_str(),
            result.stderr.as_str(),
            result.exit_code
        ),
        ("foregroundchild:7", "", 0)
    );
    let result = shell
        .exec("printf before; false; printf ':%s' \"$?\"")
        .unwrap();
    assert_eq!(
        (
            result.stdout.as_str(),
            result.stderr.as_str(),
            result.exit_code
        ),
        ("before:1", "", 0)
    );
}

#[test]
fn agent_background_returns_a_live_handle_and_can_be_cancelled() {
    let (_, fs) = Shell::with_memory_fs();
    let mut host = PoeAgentShellHost::new(
        std::sync::Arc::new(fs.fuse()),
        PoeAgentShellOptions::default(),
    );
    let handle = host
        .run_command(AgentRunCommandRequest {
            command: "while [ ! -e /ready ]; do :; done; touch /should-not-exist".into(),
            run_in_background: true,
            ..Default::default()
        })
        .expect("background launch must return before the command completes");
    let status = host.read_background(&handle).unwrap();
    assert_eq!(status.status, "running");
    assert_eq!(status.exit_code, None);
    assert!(
        !host
            .kill_background(&handle)
            .unwrap()
            .contains("already exited")
    );
    assert_eq!(
        host.run_command(AgentRunCommandRequest {
            command: "test ! -e /should-not-exist".into(),
            ..Default::default()
        })
        .unwrap(),
        ""
    );
}

#[test]
fn background_output_is_visible_in_write_order_and_state_stays_local() {
    let (mut shell, _) = Shell::with_memory_fs();
    let out = shell.exec("v=parent; { printf first; touch /ready; while [ ! -e /finish ]; do :; done; v=child; cd /; printf last; } & while [ ! -e /ready ]; do :; done; printf middle; touch /finish; wait; printf ':%s' \"$v\"").unwrap();
    assert_eq!(
        (out.stdout.as_str(), out.stderr.as_str(), out.exit_code),
        ("firstmiddlelast:parent", "", 0)
    );
}

#[test]
fn background_cancellation_prevents_later_side_effects() {
    let (mut shell, _) = Shell::with_memory_fs();
    let out = shell.exec("{ while :; do :; done; touch /unreachable; } & kill -0 $!; printf 'live=%s;' \"$?\"; kill $!; wait $!; printf 'exit=%s' \"$?\"; test ! -e /unreachable").unwrap();
    assert_eq!(
        (out.stdout.as_str(), out.stderr.as_str(), out.exit_code),
        ("live=0;exit=143", "", 0)
    );
}

#[test]
fn background_output_and_work_share_the_foreground_limits() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(ShellLimits {
        max_output_bytes: 3,
        ..Default::default()
    });
    assert!(
        shell
            .exec("printf xx & printf yy; wait")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(ShellLimits {
        max_loop_iterations: 8,
        ..Default::default()
    });
    assert!(
        shell
            .exec("while :; do :; done & wait")
            .unwrap_err()
            .contains("maxLoopIterations")
    );
    shell.set_limits(ShellLimits {
        max_memory_bytes: 1,
        ..Default::default()
    });
    assert!(
        shell
            .exec("true & wait")
            .unwrap_err()
            .contains("Memory budget")
    );
}

#[test]
fn agent_sleep_returns_live_and_termination_interrupts_the_timer() {
    let (_, fs) = Shell::with_memory_fs();
    let mut host = PoeAgentShellHost::new(
        std::sync::Arc::new(fs.fuse()),
        PoeAgentShellOptions::default(),
    );
    let handle = host
        .run_command(AgentRunCommandRequest {
            command: "sleep 60; touch /late".into(),
            run_in_background: true,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(host.read_background(&handle).unwrap().status, "running");
    host.kill_background(&handle).unwrap();
    assert_eq!(host.read_background(&handle).unwrap().exit_code, Some(143));
    host.run_command(AgentRunCommandRequest {
        command: "test ! -e /late".into(),
        ..Default::default()
    })
    .unwrap();
}

#[test]
fn wait_next_selects_a_completed_job_without_waiting_for_a_blocked_job() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(ShellLimits {
        max_loop_iterations: 32,
        ..Default::default()
    });
    let out = shell.exec("false & first=$!; { while [ ! -e /ready ]; do :; done; exit 7; } & second=$!; wait -n -p finished; printf '%s:%s;' \"$?\" \"$finished\"; touch /ready; wait $second; printf '%s' \"$?\"").unwrap();
    assert_eq!(
        (out.stdout.as_str(), out.stderr.as_str(), out.exit_code),
        ("1:1001;7", "", 0)
    );
    let out = shell.exec("(exit 17) & saved=$!; wait $saved; { while [ ! -e /second-ready ]; do :; done; } & active=$!; wait -n $saved $active; printf '%s' \"$?\"; touch /second-ready; wait $active").unwrap();
    assert_eq!(
        (out.stdout.as_str(), out.stderr.as_str(), out.exit_code),
        ("17", "", 0)
    );
}

#[test]
fn pending_provider_work_resumes_after_a_foreground_command() {
    use safe_bash_rust::{CommandResult, vfs::fuse_runtime::run_fuse_future};
    use std::sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    };
    use std::task::Poll;
    let (mut shell, _) = Shell::with_memory_fs();
    let started = Arc::new(AtomicBool::new(false));
    let released = Arc::new(AtomicBool::new(false));
    for (name, hold) in [("hold", true), ("release", false)] {
        let started = started.clone();
        let released = released.clone();
        shell.register_command(
            name,
            Arc::new(move |ctx| {
                if hold {
                    started.store(true, Ordering::SeqCst);
                }
                run_fuse_future(std::future::poll_fn(|_| {
                    if let Err(error) = ctx.budget().check_cancelled() {
                        return Poll::Ready(Err(error));
                    }
                    if (if hold { &released } else { &started }).load(Ordering::SeqCst) {
                        Poll::Ready(Ok(()))
                    } else {
                        Poll::Pending
                    }
                }))?;
                if !hold {
                    released.store(true, Ordering::SeqCst);
                }
                Ok(CommandResult {
                    stdout: if hold { "child" } else { "foreground" }.into(),
                    stderr: String::new(),
                    exit_code: 0,
                    cwd: ctx.cwd.clone(),
                    env: ctx.env.clone(),
                })
            }),
        );
    }
    let out = shell.exec("hold & release; wait").unwrap();
    assert_eq!(
        (out.stdout.as_str(), out.stderr.as_str(), out.exit_code),
        ("foregroundchild", "", 0)
    );
}

#[test]
fn reused_evaluators_restore_their_output_after_background_work() {
    use safe_bash_rust::{
        ExecutionBudget, MemoryVfs, shell::eval::EvalState, vfs::fuse::FuseFileSystem,
    };
    use std::{collections::BTreeMap, sync::Arc};
    let fs: Arc<dyn FuseFileSystem> = Arc::new(MemoryVfs::new().fuse());
    let mut cwd = "/".into();
    let mut env = BTreeMap::new();
    let budget = ExecutionBudget::default();
    let commands = BTreeMap::new();
    let mut state = EvalState::new(&mut cwd, &mut env, &fs, &budget, &commands, false);
    assert_eq!(
        state
            .eval_script_str("printf first & wait", "")
            .unwrap()
            .stdout,
        "first"
    );
    let out = state
        .eval_script_str("printf next; printf error >&2", "")
        .unwrap();
    assert_eq!(
        (out.stdout.as_str(), out.stderr.as_str(), out.exit_code),
        ("next", "error", 0)
    );
}

#[test]
fn background_readers_share_default_input_with_their_parent() {
    let (mut shell, _) = Shell::with_memory_fs();
    for script in [
        r#"{ { read -r first; printf '%s;' "$first"; } <&0 & wait $!; read -r second; printf '%s' "$second"; } <<< $'one\ntwo'"#,
        r#"{ ( { read -r first; printf '%s;' "$first"; } <&0 & wait $! ); read -r second; printf '%s' "$second"; } <<< $'one\ntwo'"#,
    ] {
        let out = shell.exec(script).unwrap();
        assert_eq!(
            (out.stdout.as_str(), out.stderr.as_str(), out.exit_code),
            ("one;two", "", 0)
        );
    }
}
