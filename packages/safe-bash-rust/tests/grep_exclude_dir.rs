use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn fixture() -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("mkdir -p tree/nest; printf 'hit\\n' | tee tree/a.txt tree/z.log tree/nest/x")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    shell
}

#[test]
fn trailing_slashes_match_recorded_gnu_directory_exclusions() {
    let mut shell = fixture();
    // Recorded GNU grep 3.11 bytes for the three-file tree above.
    for pattern in ["nest", "nest/", "nest///", "nes?/", "ne*/"] {
        let command = format!("grep -r --exclude-dir='{pattern}' hit tree");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(
            result.stdout.as_bytes(),
            b"tree/a.txt:hit\ntree/z.log:hit\n",
            "{command}"
        );
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn directory_exclusions_keep_unrelated_names_and_path_components() {
    let mut shell = fixture();
    let setup = shell
        .exec(
            "mkdir -p tree/nested tree/other; printf 'hit\\n' | tee tree/nested/x tree/other/nest",
        )
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    for (pattern, expected) in [
        (
            "nest/",
            "tree/a.txt:hit\ntree/nested/x:hit\ntree/other/nest:hit\ntree/z.log:hit\n",
        ),
        (
            "tree/nest/",
            "tree/a.txt:hit\ntree/nest/x:hit\ntree/nested/x:hit\ntree/other/nest:hit\ntree/z.log:hit\n",
        ),
    ] {
        let command = format!("grep -r --exclude-dir '{pattern}' hit tree");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn directory_exclusions_preserve_recursive_symlink_policy() {
    let mut shell = fixture();
    let setup = shell.exec("ln -s nest tree/link").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    for (flags, root, expected) in [
        ("-r", "tree", "tree/a.txt:hit\ntree/z.log:hit\n"),
        (
            "-R",
            "tree",
            "tree/a.txt:hit\ntree/link/x:hit\ntree/z.log:hit\n",
        ),
        ("-r", "tree/link", "tree/link/x:hit\n"),
    ] {
        for pattern in ["nest", "nest/"] {
            let command = format!("grep {flags} --exclude-dir={pattern} hit {root}");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stdout, expected, "{command}");
            assert_eq!(result.stderr, "", "{command}");
            assert!(!result.used_typescript_bridge);
        }
    }
}
