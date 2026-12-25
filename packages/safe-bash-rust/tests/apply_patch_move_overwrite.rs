use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn apply_patch_move_overwrites_existing_destination() {
    // Recorded Codex 0.177.4 move-overwrite result, also covering unchanged output.
    for existing in ["existing", "new"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let seed = shell
            .exec(&format!(
                "printf 'old\\n' > /a; printf '{existing}\\n' > /out"
            ))
            .unwrap();
        assert_eq!(seed.exit_code, 0, "{}", seed.stderr);
        let result = shell
            .exec_with_options(
                "apply_patch",
                ExecOptions {
                    stdin: Some("*** Begin Patch\n*** Update File: a\n*** Move to: out\n@@\n-old\n+new\n*** End Patch\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stderr, "");
        assert_eq!(
            result.stdout,
            "Success. Updated the following files:\nM out\n"
        );
        assert_eq!(shell.exec("cat /out").unwrap().stdout, "new\n");
        assert_eq!(shell.exec("test ! -e /a").unwrap().exit_code, 0);
    }
}

#[test]
fn apply_patch_move_publication_failure_preserves_source_and_destination() {
    for failure in ["quota", "parent permission"] {
        let storage = MemoryVfs::with_limits(safe_bash_rust::vfs::MemoryVfsLimits {
            max_file_bytes: 9,
            ..Default::default()
        })
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(storage.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(
            shell
                .exec("mkdir /dest; printf 'old\\n' > /a; printf 'existing\\n' > /dest/out")
                .unwrap()
                .exit_code,
            0
        );
        let replacement = if failure == "quota" {
            "too large for destination"
        } else {
            assert_eq!(shell.exec("chmod 555 /dest").unwrap().exit_code, 0);
            "new"
        };
        let result = shell
            .exec_with_options(
                "apply_patch",
                ExecOptions {
                    stdin: Some(format!("*** Begin Patch\n*** Update File: /a\n*** Move to: /dest/out\n@@\n-old\n+{replacement}\n*** End Patch\n")),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 1, "{failure}: {}", result.stderr);
        assert!(
            result.stderr.contains(if failure == "quota" {
                "file too large"
            } else {
                "permission denied"
            }),
            "{}",
            result.stderr
        );
        assert_eq!(result.stdout, "");
        assert_eq!(shell.exec("cat /a").unwrap().stdout, "old\n");
        assert_eq!(shell.exec("cat /dest/out").unwrap().stdout, "existing\n");
    }
}

#[test]
fn apply_patch_move_preflights_destination_before_any_publication() {
    for (setup, destination, error) in [
        ("mkdir /out", "/out", "not a regular file"),
        ("ln -s /guard /out", "/out", "symlink paths are unsupported"),
        (
            "mkdir /dir; ln -s /dir /out",
            "/out/file",
            "symlink paths are unsupported",
        ),
        ("", "../out", "parent traversal is unsupported"),
        ("ln /a /out", "/out", "same backing entry"),
        ("ln /guard /out", "/out", "same backing entry"),
        (
            "printf 'existing\\n' > /out; chmod 444 /out",
            "/out",
            "permission denied",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(
            shell
                .exec("printf 'old\\n' > /a; printf 'guard\\n' > /guard")
                .unwrap()
                .exit_code,
            0
        );
        if !setup.is_empty() {
            assert_eq!(shell.exec(setup).unwrap().exit_code, 0, "{setup}");
        }
        let result = shell
            .exec_with_options(
                "apply_patch",
                ExecOptions {
                    stdin: Some(format!("*** Begin Patch\n*** Add File: /first\n+first\n*** Update File: /a\n*** Move to: {destination}\n@@\n-old\n+new\n*** Update File: /guard\n@@\n-guard\n+changed\n*** End Patch\n")),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_ne!(result.exit_code, 0, "{setup}");
        assert!(result.stderr.contains(error), "{setup}: {}", result.stderr);
        assert_eq!(result.stdout, "");
        assert_eq!(shell.exec("cat /a").unwrap().stdout, "old\n");
        assert_eq!(shell.exec("cat /guard").unwrap().stdout, "guard\n");
        assert_eq!(shell.exec("test ! -e /first").unwrap().exit_code, 0);
    }
}
