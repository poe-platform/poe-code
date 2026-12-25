use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("mkdir /workspace; cd /workspace; touch a b; mkdir d; ln -s a filelink; ln -s d dirlink")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    shell
}

#[test]
fn pathchk_rejects_traversal_through_regular_files() {
    let mut shell = shell();
    // Recorded GNU coreutils 9.7 and 9.10: exit 1, empty stdout, ENOTDIR.
    // Keep the native diagnostic's existing quotes around the operand.
    for flags in ["", "-P"] {
        for path in [
            "./a/../b",
            "/workspace/a/../b",
            "./a/./b",
            "./a/..",
            "./a/",
            "./a/b",
            "./filelink/../b",
        ] {
            let command = format!("pathchk {flags} -- {path}");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 1, "{command}: {result:?}");
            assert_eq!(result.stdout, "", "{command}");
            assert_eq!(
                result.stderr,
                format!("pathchk: '{path}': Not a directory\n"),
                "{command}"
            );
            assert!(!result.used_typescript_bridge, "{command}");
        }
    }
}

#[test]
fn pathchk_accepts_directory_traversal_and_missing_names() {
    let mut shell = shell();
    for flags in ["", "-P"] {
        for path in [
            "./d/../b",
            "/workspace/d/../b",
            "./d/./../b",
            "./d/..",
            "./d/",
            "./dirlink/../b",
            "./a",
            "./missing/child",
            "./missing/../a/child",
            "./d/../missing",
        ] {
            let command = format!("pathchk {flags} -- {path}");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stdout, "", "{command}");
            assert_eq!(result.stderr, "", "{command}");
            assert!(!result.used_typescript_bridge, "{command}");
        }
    }
}

#[test]
fn pathchk_portable_mode_does_not_check_filesystem_traversal() {
    let mut shell = shell();
    for flags in ["-p", "-pP", "--portability"] {
        let result = shell.exec(&format!("pathchk {flags} -- ./a/../b")).unwrap();
        assert_eq!(result.exit_code, 0, "{flags}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
