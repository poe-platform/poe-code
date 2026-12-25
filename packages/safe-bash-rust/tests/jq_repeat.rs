use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell(limits: ShellLimits) -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    shell.set_limits(limits);
    shell
}

#[test]
fn repeat_lazily_reuses_the_original_input() {
    // Compact jq 1.8.2 expectations; no reference process runs in tests.
    for (filter, expected) in [
        ("[limit(3;repeat(.+1))]", "[1,1,1]\n"),
        ("[limit(5;repeat(.+1,.+2))]", "[1,2,1,2,1]\n"),
        ("[limit(0;repeat(error))]", "[]\n"),
        ("first(repeat(1,error(\"unused\")))", "1\n"),
        ("[limit(2;repeat(1,2,error(\"unused\")))]", "[1,2]\n"),
        ("[limit(3;repeat(range(1000000)))]", "[0,1,2]\n"),
        ("[try repeat(1,error(\"stop\")) catch .]", "[1,\"stop\"]\n"),
        ("[label $out | repeat(1,break $out)]", "[1]\n"),
        ("[limit(3;repeat(repeat(.+1)))]", "[1,1,1]\n"),
        ("def f(g): repeat(g); [limit(3;f(.+1))]", "[1,1,1]\n"),
        ("def repeat(f): f; [repeat(.+1)]", "[1]\n"),
        ("builtins | index(\"repeat/1\") != null", "true\n"),
    ] {
        let result = shell(ShellLimits::default())
            .exec(&format!("jq -c '{filter}' <<<'0'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}

#[test]
fn repeat_obeys_the_shared_work_budget_even_without_output() {
    for (filter, status, stdout, stderr) in [
        ("[limit(3;repeat(1))]", 0, "[1,1,1]\n", ""),
        (
            "repeat(1)",
            5,
            "1\n1\n1\n",
            "jq: maxLoopIterations limit exceeded\n",
        ),
        (
            "try repeat(empty) catch 42",
            5,
            "",
            "jq: maxLoopIterations limit exceeded\n",
        ),
        (
            "[limit(2;repeat(1)),limit(2;repeat(2))]",
            5,
            "",
            "jq: maxLoopIterations limit exceeded\n",
        ),
        (
            "[limit(3;repeat(repeat(1)))]",
            5,
            "",
            "jq: maxLoopIterations limit exceeded\n",
        ),
    ] {
        let result = shell(ShellLimits {
            max_loop_iterations: 3,
            ..ShellLimits::default()
        })
        .exec(&format!("jq -nc '{filter}'"))
        .unwrap();
        assert_eq!(result.exit_code, status, "{filter}: {result:?}");
        assert_eq!(result.stdout, stdout, "{filter}");
        assert_eq!(result.stderr, stderr, "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}

#[test]
fn repeat_obeys_output_limits() {
    assert_eq!(
        shell(ShellLimits {
            max_output_bytes: 256,
            ..ShellLimits::default()
        })
        .exec("jq -nc 'repeat(1)'")
        .unwrap_err(),
        "Execution aborted: Shell limit exceeded: maxOutputBytes (256)"
    );
}

#[test]
fn repeat_without_output_can_be_cancelled() {
    let token = safe_bash_rust::CancellationToken::new();
    let cancel = token.clone();
    let task = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(20));
        cancel.cancel();
    });
    let result = shell(ShellLimits {
        max_loop_iterations: usize::MAX,
        ..ShellLimits::default()
    })
    .exec_cancellable(
        "jq -nc 'try repeat(empty) catch 42'",
        ExecOptions::default(),
        token,
    );
    task.join().unwrap();
    assert_eq!(result.unwrap_err(), "Execution aborted: cancelled");
}
