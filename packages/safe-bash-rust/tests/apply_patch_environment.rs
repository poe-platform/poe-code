use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn apply_patch_environment_preamble_uses_the_callers_vfs() {
    // Codex 0.177.4 accepts the first case and creates a with exactly "hi\n".
    for (metadata, command, literal_argument) in [
        ("*** Environment ID: abc", "apply_patch", false),
        ("*** Environment ID:remote", "apply_patch", false),
        (
            " \t*** Environment ID: /other/environment \t",
            "apply_patch",
            false,
        ),
        ("*** Environment ID: abc", "apply-patch", true),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(shell.exec("mkdir /work; cd /work").unwrap().exit_code, 0);
        let patch = format!("*** Begin Patch\n{metadata}\n*** Add File: a\n+hi\n*** End Patch\n");
        let result = if literal_argument {
            shell.exec(&format!("{command} '{patch}'"))
        } else {
            shell.exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(patch),
                    ..Default::default()
                },
            )
        }
        .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 0, "{metadata}: {}", result.stderr);
        assert_eq!(result.stderr, "");
        assert_eq!(
            result.stdout,
            "Success. Updated the following files:\nA a\n"
        );
        assert_eq!(shell.exec("cat /work/a").unwrap().stdout, "hi\n");
        assert_eq!(shell.exec("test ! -e /other").unwrap().exit_code, 0);
    }
}

#[test]
fn apply_patch_invalid_environment_preambles_publish_nothing() {
    for body in [
        "*** Environment ID:\n*** Add File: a\n+hi",
        "*** Environment ID: \t\n*** Add File: a\n+hi",
        "*** Environment ID: one\n*** Environment ID: two\n*** Add File: a\n+hi",
        "*** Add File: a\n+hi\n*** Environment ID: late",
        "*** Environment ID: abc",
    ] {
        let storage = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(storage.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let before = storage.export_entries().unwrap();
        let result = shell
            .exec_with_options(
                "apply_patch",
                ExecOptions {
                    stdin: Some(format!("*** Begin Patch\n{body}\n*** End Patch\n")),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_ne!(result.exit_code, 0, "{body}");
        assert_eq!(result.stdout, "");
        assert_eq!(storage.export_entries().unwrap(), before);
    }
}

#[test]
fn apply_patch_environment_metadata_preserves_path_guards() {
    let storage = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(storage.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("mkdir /work; echo retained > /protected; ln -s /protected /work/link; cd /work")
            .unwrap()
            .exit_code,
        0
    );
    let before = storage.export_entries().unwrap();
    for (path, error) in [
        ("../protected", "parent traversal is unsupported"),
        ("link", "symlink paths are unsupported"),
    ] {
        let result = shell
            .exec_with_options(
                "apply_patch",
                ExecOptions {
                    stdin: Some(format!(
                        "*** Begin Patch\n*** Environment ID: /\n*** Add File: a\n+hi\n*** Delete File: {path}\n*** End Patch\n"
                    )),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_ne!(result.exit_code, 0);
        assert!(result.stderr.contains(error), "{}", result.stderr);
        assert_eq!(result.stdout, "");
        assert_eq!(storage.export_entries().unwrap(), before);
    }
}
