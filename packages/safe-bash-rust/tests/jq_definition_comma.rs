use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn comma_continuations_retain_lexical_definitions() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    // Recorded jq expectations (1.8.2 scope cases, 1.7 keyword keys).
    // Tests do not execute native jq.
    for (filter, expected) in [
        (
            "def f:1; def g:f, def f:2; def g:3; f, def f:g; f,g; g",
            "1\n2\n3\n3\n",
        ),
        ("def f:1; def g:f, def f:2; f; g", "1\n2\n"),
        ("def f:1; f, def f:2; f,f", "1\n2\n2\n"),
        ("def f:1; (f, def f:2; f,f),f", "1\n2\n2\n1\n"),
        ("def f:1; f, def g:2,3; g,g", "1\n2\n3\n2\n3\n"),
        ("{def:1, x:2}", "{\"def\":1,\"x\":2}\n"),
        ("{def :1, x:2}", "{\"def\":1,\"x\":2}\n"),
    ] {
        let result = shell.exec(&format!("jq -c '{filter}' <<<'null'")).unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}

#[test]
fn recursive_comma_continuation_still_reaches_the_depth_limit() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let result = shell.exec("jq -nc '1, def f:f; try f catch 42'").unwrap();
    assert_eq!(result.exit_code, 5);
    assert_eq!(result.stdout, "1\n");
    assert_eq!(result.stderr, "jq: maxDepth limit exceeded\n");
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("echo ok").unwrap().stdout, "ok\n");
}
