use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn color_never_keeps_native_ls_plain_and_bounded() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(
            "export LC_ALL=C TZ=UTC; mkdir /tree; \
             printf a > /tree/z; printf aaa > /tree/aa; printf bb > /tree/b; \
             chmod 644 /tree/z /tree/aa /tree/b; chmod 755 /tree; \
             ln /tree/z /hardlink; ln -s tree/z /symlink; touch /--color=never",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();

    // Recorded GNU coreutils 9.10 plain output; no host reference command runs.
    for (args, expected) in [
        ("tree", "aa\nb\nz\n"),
        ("-1 tree", "aa\nb\nz\n"),
        ("--color=never tree", "aa\nb\nz\n"),
        ("tree --color=never", "aa\nb\nz\n"),
        ("--color=never -r tree", "z\nb\naa\n"),
        ("--color=never --color=never tree", "aa\nb\nz\n"),
        ("--color=never -d tree", "tree\n"),
        ("--color=never -F /symlink", "/symlink@\n"),
        ("--color=never -R tree", "tree:\naa\nb\nz\n"),
        ("-- --color=never", "--color=never\n"),
    ] {
        let result = shell.exec(&format!("ls {args}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{args}"
        );
        assert_eq!(result.stdout, expected, "{args}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }

    // This change accepts only never mode; unsupported color modes still fail.
    for option in [
        "--color",
        "--color=always",
        "--color=auto",
        "--color=invalid",
    ] {
        let result = shell.exec(&format!("ls {option} tree")).unwrap();
        assert_eq!(result.exit_code, 2, "{option}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("ls: unrecognized option '{option}'\n")
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }

    for (limits, error) in [
        (
            ShellLimits {
                max_output_bytes: 4,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 0,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
    ] {
        shell.set_limits(limits);
        assert!(
            shell
                .exec("ls --color=never -R tree")
                .unwrap_err()
                .contains(error)
        );
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}
