#![cfg(not(target_arch = "wasm32"))]
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn ruby_threads_share_guest_state_and_join_without_host_processes() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/threads.rb",
        include_bytes!("../../safe-bash-command-ruby/src/fixtures/threads.rb"),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("ruby /threads.rb").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "done\nthreads ok\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        shell.exec("ruby -e 'puts (0...100).sum'").unwrap().stdout,
        "4950\n"
    );
}

#[test]
fn ruby_threads_retain_input_output_memory_and_execution_budgets() {
    for (source, limits, expected) in [
        (
            "3.times { Thread.new { puts \"abc\" }.join }",
            ShellLimits {
                max_output_bytes: 8,
                ..Default::default()
            },
            "output byte limit",
        ),
        (
            "Thread.new { STDIN.read }.join",
            ShellLimits {
                max_input_bytes: 8,
                ..Default::default()
            },
            "input byte limit",
        ),
        (
            "Thread.new { \"x\" * (128 * 1024 * 1024) }.join",
            ShellLimits::default(),
            "memory",
        ),
        (
            "Thread.new { loop {} }.join",
            ShellLimits {
                max_loop_iterations: 1000,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(limits);
        let result = shell.exec_with_options(
            &format!("ruby -e '{source}'"),
            ExecOptions {
                stdin: Some("x".repeat(32)),
                ..Default::default()
            },
        );
        assert!(
            format!("{result:?}").contains(expected),
            "{source}: {result:?}"
        );
    }
}
