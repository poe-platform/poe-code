use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn ls_author_uses_owner_in_long_output_and_preserves_native_filesystem() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    let setup = shell
        .exec(
            "mkdir tree; printf a > tree/z; printf aaa > tree/aa; printf bb > tree/b; \
             chmod 644 tree/z tree/aa tree/b; chmod 755 tree; \
             touch -d @1704164646 tree/z; touch -d @1704164647 tree/aa; \
             touch -d @1704164648 tree/b; touch -d @1704164600 tree; \
             printf x > original; ln original hard; ln -s original link",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    let topology = shell
        .exec("stat -c '%i %h' original hard link; readlink link")
        .unwrap();
    assert_eq!((topology.exit_code, topology.stderr.as_str()), (0, ""));

    // Recorded GNU coreutils 9.10 file rows. MemoryVfs supplies uid/gid 0;
    // its existing listing omits the provider-dependent allocation total.
    for (flags, fields) in [
        ("-n --author", "0 0 0"),
        ("--author -n", "0 0 0"),
        ("-l --author", "0 0 0"),
        ("-ng --author", "0 0"),
        ("-no --author", "0 0"),
        ("-ngo --author", "0"),
        ("--author --author -n", "0 0 0"),
        ("-n", "0 0"),
        ("-ng", "0"),
        ("-no", "0"),
    ] {
        for (operand, expected) in [
            (
                "tree",
                format!(
                    "-rw-r--r-- 1 {fields} 3 Jan  2  2024 aa\n\
                     -rw-r--r-- 1 {fields} 2 Jan  2  2024 b\n\
                     -rw-r--r-- 1 {fields} 1 Jan  2  2024 z\n"
                ),
            ),
            (
                "tree/z",
                format!("-rw-r--r-- 1 {fields} 1 Jan  2  2024 tree/z\n"),
            ),
        ] {
            let result = shell.exec(&format!("ls {flags} {operand}")).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{flags}"
            );
            assert_eq!(result.stdout, expected, "{flags} {operand}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(fs.export_entries().unwrap(), before);
        }
    }
    for flags in ["", "--author", "--author -1", "-1 --author"] {
        let result = shell.exec(&format!("ls {flags} tree")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, "aa\nb\nz\n");
        assert!(!result.used_typescript_bridge);
    }
    let malformed = shell.exec("ls -n --author=yes tree").unwrap();
    assert_eq!(malformed.exit_code, 2);
    assert_eq!(malformed.stdout, "");
    assert!(!malformed.stderr.is_empty());
    assert!(!malformed.used_typescript_bridge);

    let after = shell
        .exec("stat -c '%i %h' original hard link; readlink link")
        .unwrap();
    assert_eq!((after.exit_code, after.stderr.as_str()), (0, ""));
    assert_eq!(after.stdout, topology.stdout);
    assert_eq!(fs.export_entries().unwrap(), before);

    for (limits, diagnostic) in [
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
                .exec("ls -n --author tree")
                .unwrap_err()
                .contains(diagnostic)
        );
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}
