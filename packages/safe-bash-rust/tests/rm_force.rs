use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// Recorded GNU coreutils 9.7 results; no host command is needed at test time.
#[test]
fn force_ignores_nonexistent_directory_qualified_paths_without_collapsing_them() {
    for operand in ["a/", "a//", "a/child", "a/../b", "missing/../b"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        assert_eq!(
            shell
                .exec("printf KEEP > a; printf KEEP > b")
                .unwrap()
                .exit_code,
            0
        );
        for flags in ["-f", "-rf", "-df", "--force", "-if"] {
            let result = shell.exec(&format!("rm {flags} {operand}")).unwrap();
            assert_eq!(result.exit_code, 0, "{flags} {operand}: {result:?}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.stdout, "", "{flags} {operand}");
            assert_eq!(result.stderr, "", "{flags} {operand}");
        }
        for flags in ["", "-fi"] {
            let result = shell.exec(&format!("rm {flags} {operand}")).unwrap();
            assert_eq!(result.exit_code, 1, "{flags} {operand}: {result:?}");
            assert!(
                result.stderr.contains(if operand.starts_with("missing") {
                    "ENOENT"
                } else {
                    "ENOTDIR"
                }),
                "{result:?}"
            );
        }
        assert_eq!(shell.exec("cat a b").unwrap().stdout, "KEEPKEEP");
        let result = shell
            .exec("touch remove; rm -f a/ remove; test ! -e remove")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
    }
}

#[test]
fn force_preserves_permission_and_path_budget_errors() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("mkdir denied; printf KEEP > denied/a; chmod 000 denied")
            .unwrap()
            .exit_code,
        0
    );
    let denied = shell.exec("rm -f denied/a").unwrap();
    assert_eq!(denied.exit_code, 1, "{denied:?}");
    assert!(denied.stderr.contains("EACCES"), "{denied:?}");
    assert_eq!(
        shell.exec("chmod 700 denied; cat denied/a").unwrap().stdout,
        "KEEP"
    );
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_pathname_components: 1,
        ..Default::default()
    });
    let limited = shell.exec("rm -f a/child").unwrap();
    assert_eq!(limited.exit_code, 1, "{limited:?}");
    assert!(limited.stderr.contains("ENAMETOOLONG"), "{limited:?}");
}
