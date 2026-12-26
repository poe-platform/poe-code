use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn hash_reports_empty_tables_and_preserves_listing_options() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    for (script, stdout) in [
        ("hash", "hash: hash table empty\n"),
        ("hash -r; hash", "hash: hash table empty\n"),
        (
            "hash -p /bin/tool tool; hash -r; hash",
            "hash: hash table empty\n",
        ),
        (
            "hash -p /bin/tool tool; hash -d tool; hash",
            "hash: hash table empty\n",
        ),
        ("hash --", "hash: hash table empty\n"),
        ("hash -l", ""),
        ("hash -r", ""),
        ("hash -rl", ""),
        ("hash -p /bin/tool tool; hash -r", ""),
        (
            "hash -p /bin/tool tool; hash; hash -l; hash -t tool",
            "hits\tcommand\n   0\t/bin/tool\nbuiltin hash -p '/bin/tool' 'tool'\n/bin/tool\n",
        ),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.stdout, stdout, "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert_eq!(result.exit_code, 0, "{script}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn hash_errors_do_not_report_an_empty_table() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    for (script, status, error) in [
        ("hash -z", 2, "invalid option"),
        ("hash -p", 2, "option requires an argument"),
        ("hash -t", 1, "option requires arguments"),
        ("hash -t missing", 1, "not found"),
        ("hash -d missing", 1, "not found"),
        ("set +h; hash", 1, "hashing disabled"),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.stdout, "", "{script}");
        assert!(result.stderr.contains(error), "{script}: {}", result.stderr);
        assert_eq!(result.exit_code, status, "{script}");
        assert!(!result.used_typescript_bridge);
    }
}
