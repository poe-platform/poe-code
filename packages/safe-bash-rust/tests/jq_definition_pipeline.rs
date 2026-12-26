use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn pipeline_continuations_retain_lexical_definitions() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    // Recorded jq 1.8.2 expectations; no reference process runs in tests.
    for (input, filter, expected) in [
        ("null", "1 as $x | def f:.; f|.", "null\n"),
        ("3", "def f: .+1; def g: def h: .+100; f|h; g", "104\n"),
        ("3", "def f: .+1; def g: def g: .+100; g; g", "103\n"),
    ] {
        let result = shell
            .exec(&format!("jq -c '{filter}' <<<'{input}'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}

#[test]
fn pipeline_definitions_capture_bindings_and_keep_their_scope() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    for (filter, expected) in [
        ("1 as $x | def f:$x; f|.", "1\n"),
        ("def f: .+1; (def f: .+100; f|.),f", "103\n4\n"),
        (
            "limit(1; (1 as $x | def f: 1,error(\"unused\"); f|.))",
            "1\n",
        ),
    ] {
        let result = shell.exec(&format!("jq -c '{filter}' <<<'3'")).unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}

#[test]
fn recursive_pipeline_continuation_still_reaches_the_depth_limit() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let result = shell
        .exec("jq -nc '1 as $x | def f:f; try (f|.) catch 42'")
        .unwrap();
    assert_eq!(result.exit_code, 5);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "jq: maxDepth limit exceeded\n");
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("echo ok").unwrap().stdout, "ok\n");
}

#[test]
fn pipeline_definition_continuation_without_output_can_be_cancelled() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_loop_iterations: usize::MAX,
        ..ShellLimits::default()
    });
    let token = CancellationToken::new();
    let cancel = token.clone();
    let task = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(20));
        cancel.cancel();
    });
    let result = shell.exec_cancellable(
        "jq -nc '1 as $x | def f:repeat(empty); try (f|.) catch 42'",
        ExecOptions::default(),
        token,
    );
    task.join().unwrap();
    assert_eq!(result.unwrap_err(), "Execution aborted: cancelled");
    assert_eq!(shell.exec("echo ok").unwrap().stdout, "ok\n");
}
