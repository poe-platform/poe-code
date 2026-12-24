use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn select_rejects_missing_names_before_emitting_any_rows() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded xan 0.62.0-rc.2, release commit
    // 402b12355c991033e2bc275ac08564e4f57b8963, `select missing`:
    // stdout "", status 1, and the diagnostic below. No reference tool runs here.
    for input in ["name,n,g\nbob,2,a\nalice,4,b\ncarol,3,a\n", "name,n,g\n"] {
        for selection in [
            "missing",
            "name,missing",
            "missing,name",
            "name:missing",
            "missing:g",
            "!missing",
            "missing[0]",
        ] {
            let result = shell
                .exec(&format!("printf '{input}' | xan select '{selection}'"))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{selection}: {result:?}");
            assert_eq!(result.stdout, "", "{selection}: {result:?}");
            assert_eq!(
                result.stderr,
                "xan select: 'missing' does not exist as a named header in the given CSV data.\n",
                "{selection}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
    for target in ["existing.csv", "new.csv"] {
        let setup = shell.exec("printf KEEP > /existing.csv").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec(&format!(
                "printf 'name,n\nbob,2\n' | xan select name,missing -o /{target}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "");
        let preserved = shell
            .exec("cat /existing.csv && test ! -e /new.csv")
            .unwrap();
        assert_eq!(preserved.exit_code, 0, "{preserved:?}");
        assert_eq!(preserved.stdout, "KEEP");
    }
}

#[test]
fn select_keeps_valid_named_and_positional_selections() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (selection, expected) in [
        ("name", "name\nbob\n"),
        ("name,n", "name,n\nbob,2\n"),
        ("name:name", "name\nbob\n"),
        ("!n", "name\nbob\n"),
        ("name[0]", "name\nbob\n"),
        ("0", "name\nbob\n"),
        (":0", "name\nbob\n"),
        ("na*", "name\nbob\n"),
    ] {
        let result = shell
            .exec(&format!(
                "printf 'name,n\nbob,2\n' | xan select '{selection}'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{selection}: {result:?}");
        assert_eq!(result.stdout, expected, "{selection}");
        assert_eq!(result.stderr, "", "{selection}");
        assert!(!result.used_typescript_bridge);
    }
}
