use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell(fs: &MemoryVfs) -> Shell {
    Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    )
}

#[test]
fn command_line_dereference_leaves_broken_children_untouched() {
    let fs = MemoryVfs::new();
    let mut shell = shell(&fs);
    let setup = shell
        .exec("mkdir tree; printf x > tree/good; chmod 644 tree/good; ln -s absent tree/broken")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Recorded GNU coreutils 9.10 projection from the focused broken-link case.
    for flags in [
        "",
        "-H",
        "--dereference-command-line",
        "--dereference-command-line-symlink-to-dir",
        "-L",
    ] {
        let result = shell.exec(&format!("ls {flags} tree")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "broken\ngood\n", ""),
            "{flags}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn operand_policies_preserve_defaults_and_last_option_wins() {
    let fs = MemoryVfs::new();
    let mut shell = shell(&fs);
    let setup = shell.exec("mkdir -p tree/sub; printf x > tree/good; chmod 640 tree/good; touch tree/sub/leaf; ln tree/good hard; ln -s good tree/filelink; ln -s sub tree/dirlink; ln -s tree link; ln -s tree/good filelink; ln -s absent broken; ln -s loop loop").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Recorded GNU coreutils 9.4 status/stdout, LC_ALL=C; no host commands run here.
    for (args, expected) in [
        ("link", "dirlink\nfilelink\ngood\nsub\n"),
        ("-F link", "link@\n"),
        ("-d link", "link\n"),
        ("-dF broken filelink link", "broken@\nfilelink@\nlink@\n"),
        ("-HF link", "dirlink@\nfilelink@\ngood\nsub/\n"),
        (
            "--dereference-command-line -F link",
            "dirlink@\nfilelink@\ngood\nsub/\n",
        ),
        ("-LHF link", "dirlink@\nfilelink@\ngood\nsub/\n"),
        ("-HLF link", "dirlink/\nfilelink\ngood\nsub/\n"),
        ("-HdF filelink link", "filelink\nlink/\n"),
        (
            "--dereference-command-line-symlink-to-dir -dF broken filelink link",
            "broken@\nfilelink@\nlink/\n",
        ),
        (
            "-L --dereference-command-line-symlink-to-dir -dF filelink link",
            "filelink@\nlink/\n",
        ),
        (
            "-H --dereference-command-line-symlink-to-dir -dF filelink link",
            "filelink@\nlink/\n",
        ),
        (
            "--dereference-command-line-symlink-to-dir -L -dF filelink link",
            "filelink\nlink/\n",
        ),
        (
            "--dereference-command-line-symlink-to-dir -H -dF filelink link",
            "filelink\nlink/\n",
        ),
        (
            "-HR link",
            "link:\ndirlink\nfilelink\ngood\nsub\n\nlink/sub:\nleaf\n",
        ),
        (
            "-R --dereference-command-line-symlink-to-dir link",
            "link:\ndirlink\nfilelink\ngood\nsub\n\nlink/sub:\nleaf\n",
        ),
        ("-H tree/dirlink", "leaf\n"),
    ] {
        let result = shell.exec(&format!("ls {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{args}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
    for (args, kind, link_suffix) in [
        ("-ld link", 'l', true),
        ("-Hld link", 'd', false),
        (
            "--dereference-command-line-symlink-to-dir -ld link",
            'd',
            false,
        ),
        ("-Hl filelink", '-', false),
        (
            "--dereference-command-line-symlink-to-dir -l filelink",
            'l',
            true,
        ),
    ] {
        let result = shell.exec(&format!("ls {args}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{args}"
        );
        assert!(result.stdout.starts_with(kind), "{args}: {result:?}");
        assert_eq!(result.stdout.contains(" -> "), link_suffix, "{args}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
    for flags in ["-H", "--dereference-command-line", "-L"] {
        for operand in ["broken", "loop"] {
            let result = shell.exec(&format!("ls {flags} {operand}")).unwrap();
            assert_eq!(
                (result.exit_code, result.stdout.as_str()),
                (2, ""),
                "{flags} {operand}"
            );
            assert!(result.stderr.contains(operand));
            assert!(!result.used_typescript_bridge);
            assert_eq!(fs.export_entries().unwrap(), before);
        }
    }
}

#[test]
fn operand_dereference_retains_execution_limits() {
    let fs = MemoryVfs::new();
    let mut shell = shell(&fs);
    let setup = shell
        .exec("mkdir tree; touch tree/good; ln -s . tree/cycle; ln -s tree link")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    for flags in ["-HR", "-R --dereference-command-line-symlink-to-dir"] {
        shell.set_limits(ShellLimits::default());
        let result = shell.exec(&format!("ls {flags} link")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "link:\ncycle\ngood\n", "")
        );
        assert!(!result.used_typescript_bridge);
        for (limits, expected) in [
            (
                ShellLimits {
                    max_output_bytes: 1,
                    ..ShellLimits::default()
                },
                "maxOutputBytes",
            ),
            (
                ShellLimits {
                    max_filesystem_operations: 0,
                    ..ShellLimits::default()
                },
                "maxFileSystemOperations",
            ),
        ] {
            shell.set_limits(limits);
            let error = shell.exec(&format!("ls {flags} link")).unwrap_err();
            assert!(error.contains(expected), "{error}");
            assert_eq!(fs.export_entries().unwrap(), before);
        }
    }
}

#[test]
fn operand_dereference_keeps_target_search_and_read_permissions() {
    for (mode, status) in [("000", 2), ("100", 1)] {
        let fs = MemoryVfs::new();
        let mut shell = shell(&fs);
        let setup = shell.exec(&format!("mkdir -p private/inner; printf secret > private/inner/file; ln -s private/inner link; chmod {mode} private/inner private")).unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        let before = fs.export_entries().unwrap();
        for flags in [
            "",
            "-H",
            "--dereference-command-line",
            "--dereference-command-line-symlink-to-dir",
            "-L",
        ] {
            let result = shell.exec(&format!("ls {flags} link")).unwrap();
            assert_eq!(
                (result.exit_code, result.stdout.as_str()),
                (status, ""),
                "{mode}: {flags}: {result:?}"
            );
            assert!(result.stderr.contains("EACCES"), "{result:?}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(fs.export_entries().unwrap(), before);
        }
    }
}
