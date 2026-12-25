use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn xtype_uses_the_opposite_follow_policy() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(
            "mkdir -p tree/dir; touch tree/a tree/dir/b; ln -s a tree/link-file; \
             ln -s dir tree/link-dir; ln -s missing tree/broken; ln -s tree/a/child notdir; \
             ln -s /etc/passwd outside",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));

    // Compact GNU findutils 4.9.0 results; traversal order is filesystem-specific.
    for (arguments, expected) in [
        ("-P tree -xtype f", "tree/a\ntree/dir/b\ntree/link-file\n"),
        ("-P tree -xtype d", "tree\ntree/dir\ntree/link-dir\n"),
        ("-P tree -xtype l", "tree/broken\n"),
        ("-P notdir -xtype l", "notdir\n"),
        ("-P outside -xtype l", "outside\n"),
        ("-H tree -xtype f", "tree/a\ntree/dir/b\ntree/link-file\n"),
        (
            "-L tree -xtype l",
            "tree/broken\ntree/link-dir\ntree/link-file\n",
        ),
        ("-L tree -xtype f", "tree/a\ntree/dir/b\ntree/link-dir/b\n"),
        ("-P tree/link-file -xtype f", "tree/link-file\n"),
        ("-H tree/link-file -xtype l", "tree/link-file\n"),
        ("-H tree/link-dir -xtype l", "tree/link-dir\n"),
        ("-H tree/broken -xtype l", "tree/broken\n"),
        (
            "-P tree -type l -xtype f,d",
            "tree/link-dir\ntree/link-file\n",
        ),
        ("-L tree -type f -xtype l", "tree/link-file\n"),
        (
            "-P tree/link-file -xtype f -printf '%y:%f\\n'",
            "l:link-file\n",
        ),
        (
            "-L tree/link-file -xtype l -printf '%y:%f\\n'",
            "f:link-file\n",
        ),
    ] {
        let result = shell.exec(&format!("find {arguments}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{arguments}"
        );
        assert!(!result.used_typescript_bridge);
        let mut lines: Vec<_> = result.stdout.lines().collect();
        lines.sort_unstable();
        assert_eq!(lines, expected.lines().collect::<Vec<_>>(), "{arguments}");
    }
    for arguments in ["tree -xtype", "tree -xtype ff", "tree -xtype z"] {
        let result = shell.exec(&format!("find {arguments}")).unwrap();
        assert_eq!(result.exit_code, 2, "{arguments}");
        assert!(result.stdout.is_empty());
    }
}

#[test]
fn xtype_preserves_short_circuiting_and_budgets() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("ln -s loop loop; touch file; ln -s file link")
            .unwrap()
            .exit_code,
        0
    );
    for expression in [
        "-false -a -xtype f",
        "-true -o -xtype f",
        "-quit -o -xtype f",
    ] {
        let result = shell.exec(&format!("find -P loop {expression}")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec("find -P loop -xtype l").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("ELOOP"));
    assert!(result.stdout.is_empty());

    shell.set_limits(ShellLimits {
        max_output_bytes: 4,
        ..Default::default()
    });
    assert!(
        shell
            .exec("find -P link -xtype f")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 1,
        ..Default::default()
    });
    assert!(
        shell
            .exec("find -P link -xtype f")
            .unwrap_err()
            .contains("maxFileSystemOperations")
    );
}
