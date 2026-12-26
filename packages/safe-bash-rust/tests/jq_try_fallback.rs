use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn try_binds_before_fallback_and_preserves_explicit_grouping() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    // Recorded jq 1.7 expectations (the reported fallback also matches 1.8.2).
    // Tests never execute a reference process.
    for (filter, stdout) in [
        ("try error(0) // 1", "1\n"),
        ("(try error(0)) // 1", "1\n"),
        ("try (error(0) // 1)", ""),
        ("try(error(0)//1)", ""),
        ("try error(0) catch false // 1", "1\n"),
        ("try error(0) catch (false // 1)", "1\n"),
        ("try false catch 2 // 1", "1\n"),
        ("try (error(0) // 1) catch 2", "2\n"),
        ("try error(0) // false // 1", "1\n"),
        ("[try (false, error(0)) // 1]", "[1]\n"),
        ("[try (2, error(0)) // 1]", "[2]\n"),
        ("first(try (1, error(0)) // error(1))", "1\n"),
        ("try error(0) catch 2 + 1", "3\n"),
        ("try 2 catch 0 + 1", "3\n"),
        ("try -1 // 2", "-1\n"),
        ("try -1 catch 2", "-1\n"),
        ("try error(0) catch -1 // 2", "-1\n"),
        ("try -1 - 2", "-3\n"),
        ("def try_value: 2; try_value // 1", "2\n"),
        ("2 as $try | $try - 1", "1\n"),
        (r#"{"try":2,"catch":3} | [.try-1,.catch-1]"#, "[1,2]\n"),
    ] {
        let result = shell.exec(&format!("jq -c '{filter}' <<<'null'")).unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
        assert_eq!(result.stdout, stdout, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}

#[test]
fn try_does_not_catch_fallback_handler_or_consumer_errors() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    for filter in [
        r#"try error(0) // error("outside")"#,
        r#"try error(0) catch error("outside") // 1"#,
        r#"(try 1 catch 2 // 3) | error("outside")"#,
        r#"(try error(0) catch 1 // 3) | error("outside")"#,
        r#"(try error(0) // 1) | error("outside")"#,
    ] {
        let result = shell.exec(&format!("jq -c '{filter}' <<<'null'")).unwrap();
        assert_eq!(result.exit_code, 5, "{filter}: {result:?}");
        assert_eq!(result.stdout, "", "{filter}");
        assert_eq!(
            result.stderr, "jq: error (at <stdin>:1): outside\n",
            "{filter}"
        );
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}
