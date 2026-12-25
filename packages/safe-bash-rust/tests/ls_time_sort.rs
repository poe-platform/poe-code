use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn explicit_mtime_uses_recorded_gnu_order_unless_sort_or_long_format_overrides_it() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let setup = shell
        .exec(
            "mkdir tree; printf a > tree/z; printf aaa > tree/aa; printf bb > tree/b; \
         chmod 644 tree/z tree/aa tree/b; chmod 755 tree; \
         ln tree/z hard; ln -s tree/z link; \
         touch -d @1704164646 tree/z; touch -d @1704164647 tree/aa; \
         touch -d @1704164648 tree/b; touch -d @1704164600 tree",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let inspect = "cat tree/z tree/aa tree/b hard; stat -c '%a %h %i %Y' tree tree/z tree/aa tree/b hard link; readlink link";
    let before = shell.exec(inspect).unwrap();
    assert_eq!((before.exit_code, before.stderr.as_str()), (0, ""));

    // Recorded GNU coreutils 9.7/9.10 ordering. No host reference commands run.
    for (flags, stdout) in [
        ("--time=mtime", "b\naa\nz\n"),
        ("--time mtime", "b\naa\nz\n"),
        ("--time=modification", "b\naa\nz\n"),
        ("--time=mtime -r", "z\naa\nb\n"),
        ("", "aa\nb\nz\n"),
        ("--time=mtime --sort=name", "aa\nb\nz\n"),
        ("--sort=name --time=mtime", "aa\nb\nz\n"),
        ("--sort=name -u", "aa\nb\nz\n"),
        ("-u --time=mtime", "b\naa\nz\n"),
        ("--time=mtime -S", "aa\nb\nz\n"),
        ("-S --time=mtime", "aa\nb\nz\n"),
        ("--time=mtime --sort=time", "b\naa\nz\n"),
        ("--sort=name -t --time=mtime", "b\naa\nz\n"),
        ("-t --sort=name --time=mtime", "aa\nb\nz\n"),
    ] {
        let result = shell.exec(&format!("ls {flags} tree")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(result.stdout, stdout, "{flags}");
        assert!(!result.used_typescript_bridge);
    }
    // Long-format comparisons retain the provider's own allocation and identity.
    for flags in ["-l", "-n", "-g", "-o", "-lt", "--sort=none", "-U", "-f"] {
        let baseline = shell.exec(&format!("ls {flags} tree")).unwrap();
        assert_eq!((baseline.exit_code, baseline.stderr.as_str()), (0, ""));
        for flags in [
            format!("{flags} --time=mtime"),
            format!("--time=mtime {flags}"),
        ] {
            let result = shell.exec(&format!("ls {flags} tree")).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{flags}"
            );
            assert_eq!(result.stdout, baseline.stdout, "{flags}");
            assert!(!result.used_typescript_bridge);
        }
    }
    let after = shell.exec(inspect).unwrap();
    assert_eq!((after.exit_code, after.stderr.as_str()), (0, ""));
    assert_eq!(after.stdout, before.stdout);

    shell.set_limits(ShellLimits {
        max_output_bytes: 1,
        ..ShellLimits::default()
    });
    assert!(
        shell
            .exec("ls --time=mtime tree")
            .unwrap_err()
            .contains("maxOutputBytes")
    );

    shell.set_limits(ShellLimits {
        max_filesystem_operations: 3,
        ..ShellLimits::default()
    });
    let result = shell.exec("ls --time=mtime --sort=name tree").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "aa\nb\nz\n");
    assert!(
        shell
            .exec("ls --time=mtime tree")
            .unwrap_err()
            .contains("maxFileSystemOperations")
    );
}

#[test]
fn explicit_name_sort_overrides_access_time_without_mutating_files() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let setup = shell
        .exec(
            "mkdir tree; printf a > tree/z; printf aaa > tree/aa; printf bb > tree/b; \
         chmod 644 tree/z tree/aa tree/b; chmod 755 tree; \
         ln tree/z hard; ln -s tree/z link; \
         touch -d @1704164646 tree/z; touch -d @1704164647 tree/aa; \
         touch -d @1704164648 tree/b; touch -d @1704164600 tree",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();

    // Recorded GNU coreutils 9.10 name order: aa, b, z. Explicit timestamps
    // make the conflicting access-time order deterministic without host commands.
    for (flags, stdout) in [
        ("--time=access --sort=name", "aa\nb\nz\n"),
        ("--sort=name --time=access", "aa\nb\nz\n"),
        ("--time access --sort name", "aa\nb\nz\n"),
        ("-u --sort=name", "aa\nb\nz\n"),
        ("--sort=name -u", "aa\nb\nz\n"),
        ("--time=access --sort=name -r", "z\nb\naa\n"),
        ("--time=access", "b\naa\nz\n"),
        ("--sort=name --time=access -t", "b\naa\nz\n"),
        ("-t --time=access --sort=name", "aa\nb\nz\n"),
    ] {
        let result = shell.exec(&format!("ls {flags} tree")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, stdout, ""),
            "{flags}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }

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
        let error = shell.exec("ls --time=access --sort=name tree").unwrap_err();
        assert!(error.contains(expected), "{error}");
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}
