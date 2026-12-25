use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn apply_patch_groups_summary_paths_in_patch_order_within_each_kind() {
    for (patch, summary, files, deleted) in [
        (
            "*** Begin Patch\n*** Delete File: b\n*** Update File: a\n@@\n-old\n+new\n*** Add File: out\n+created\n*** End Patch\n",
            "A out\nM a\nD b\n",
            vec![("a", "new\n"), ("out", "created\n")],
            vec!["b"],
        ),
        (
            "*** Begin Patch\n*** Delete File: z-delete\n*** Update File: z-update\n@@\n-old\n+first\n*** Add File: z-add\n+first\n*** Delete File: b\n*** Add File: out\n+second\n*** Update File: a\n@@\n-old\n+second\n*** End Patch\n",
            "A z-add\nA out\nM z-update\nM a\nD z-delete\nD b\n",
            vec![
                ("z-add", "first\n"),
                ("out", "second\n"),
                ("z-update", "first\n"),
                ("a", "second\n"),
            ],
            vec!["z-delete", "b"],
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let seed = shell
            .exec("printf 'old\n' > a; printf 'remove\n' > b; printf 'old\n' > z-update; printf 'remove\n' > z-delete")
            .unwrap();
        assert_eq!(seed.exit_code, 0, "{}", seed.stderr);

        let result = shell
            .exec_with_options(
                "apply_patch",
                ExecOptions {
                    stdin: Some(patch.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stderr, "");
        assert_eq!(
            result.stdout,
            format!("Success. Updated the following files:\n{summary}")
        );
        for (path, expected) in files {
            let actual = shell.exec(&format!("cat {path}")).unwrap();
            assert_eq!(actual.exit_code, 0, "{}", actual.stderr);
            assert_eq!(actual.stdout, expected, "{path}");
        }
        for path in deleted {
            assert_eq!(
                shell.exec(&format!("test ! -e {path}")).unwrap().exit_code,
                0
            );
        }
    }
}
