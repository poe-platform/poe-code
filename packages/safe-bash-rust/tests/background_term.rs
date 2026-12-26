use safe_bash_rust::{CommandResult, Shell, vfs::fuse_runtime::run_fuse_future};
use std::sync::Arc;
use std::task::Poll;
use std::time::{Duration, Instant};

#[test]
fn background_term_matches_recorded_bash() {
    let reference: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/background-term.json")).unwrap();
    for case in reference["cases"].as_array().unwrap() {
        let (mut shell, _) = Shell::with_memory_fs();
        // Shell's native default sleep advances virtual time. Keep these jobs
        // alive until the parent signals them, as the public host timer does.
        shell.register_command("sleep", Arc::new(|ctx| {
            assert_eq!(ctx.args, ["0.12"]);
            let deadline = Instant::now() + Duration::from_millis(120);
            run_fuse_future(std::future::poll_fn(|_| {
                if ctx.budget().cancel_token.is_cancelled() || Instant::now() >= deadline {
                    Poll::Ready(())
                } else {
                    Poll::Pending
                }
            }));
            Ok(CommandResult {
                stdout: String::new(), stderr: String::new(), exit_code: 0,
                cwd: ctx.cwd.clone(), env: ctx.env.clone(),
            })
        }));
        let out = shell.exec(case["script"].as_str().unwrap()).unwrap();
        assert_eq!(
            serde_json::json!({"exitCode": out.exit_code, "stdout": out.stdout, "stderr": out.stderr}),
            serde_json::json!({"exitCode": case["exitCode"], "stdout": case["stdout"], "stderr": case["stderr"]}),
            "{}",
            case["name"],
        );
    }
}
