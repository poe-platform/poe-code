use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn zero_records_keep_recursive_headers_and_filesystem_state() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let setup = shell.exec("mkdir tree; printf a > tree/z; printf aaa > tree/aa; printf bb > tree/b; chmod 644 tree/z tree/aa tree/b; chmod 755 tree").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    // Recorded GNU coreutils 9.7/9.10 output, LC_ALL=C. References never run here.
    for (args, expected) in [
        ("--zero -R tree", "tree:\naa\0b\0z\0"),
        ("--zero tree", "aa\0b\0z\0"),
        ("-R tree", "tree:\naa\nb\nz\n"),
    ] {
        let result = shell.exec(&format!("ls {args}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{args}"
        );
        assert_eq!(result.stdout, expected, "{args}");
        assert!(!result.used_typescript_bridge);
    }
    let setup = shell
        .exec("mkdir tree/sub; ln tree/aa tree/sub/hard; ln -s ../aa tree/sub/link")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let inspect = "cat tree/z tree/aa tree/b tree/sub/hard; stat -c '%a %h %i' tree tree/z tree/aa tree/b tree/sub/hard tree/sub/link; readlink tree/sub/link";
    let before = shell.exec(inspect).unwrap();
    assert_eq!((before.exit_code, before.stderr.as_str()), (0, ""));
    for (args, expected) in [
        (
            "--zero -R tree",
            "tree:\naa\0b\0sub\0z\0\ntree/sub:\nhard\0link\0",
        ),
        (
            "--zero tree tree/sub",
            "tree:\naa\0b\0sub\0z\0\ntree/sub:\nhard\0link\0",
        ),
        (
            "--zero tree/z tree/sub",
            "tree/z\0\ntree/sub:\nhard\0link\0",
        ),
        ("-R tree", "tree:\naa\nb\nsub\nz\n\ntree/sub:\nhard\nlink\n"),
    ] {
        let result = shell.exec(&format!("ls {args}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{args}"
        );
        assert_eq!(result.stdout, expected, "{args}");
        assert!(!result.used_typescript_bridge);
    }
    let after = shell.exec(inspect).unwrap();
    assert_eq!((after.exit_code, after.stderr.as_str()), (0, ""));
    assert_eq!(after.stdout, before.stdout);

    shell.set_limits(ShellLimits {
        max_output_bytes: 4,
        ..ShellLimits::default()
    });
    assert!(
        shell
            .exec("ls --zero -R tree")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 2,
        ..ShellLimits::default()
    });
    assert!(
        shell
            .exec("ls --zero -R tree")
            .unwrap_err()
            .contains("maxFileSystemOperations")
    );
}

#[test]
fn zero_keeps_literal_names_and_respects_later_quoting() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let setup = shell
        .exec("mkdir names; touch 'names/a\tb\nc' 'names/é'")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    // Recorded GNU option ordering: --zero resets quoting, a later -Q restores it.
    for (args, expected) in [
        ("--zero", "a\tb\nc\0é\0"),
        ("-Q --zero", "a\tb\nc\0é\0"),
        ("--quote-name --zero", "a\tb\nc\0é\0"),
        ("--zero -Q", "\"a\\tb\\nc\"\0\"\\303\\251\"\0"),
        ("--zero --quote-name", "\"a\\tb\\nc\"\0\"\\303\\251\"\0"),
        ("-Q", "\"a\\tb\\nc\"\n\"\\303\\251\"\n"),
    ] {
        let result = shell.exec(&format!("ls {args} names")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{args}"
        );
        assert_eq!(result.stdout, expected, "{args}");
        assert!(!result.used_typescript_bridge);
    }
    // Long format retains provider metadata; only the record terminator changes.
    let setup = shell.exec("ln -s 'a\tb\nc' names/link").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let baseline = shell.exec("ls -lQ names/link").unwrap();
    assert_eq!((baseline.exit_code, baseline.stderr.as_str()), (0, ""));
    for args in ["--zero -lQ", "-l --zero -Q"] {
        let result = shell.exec(&format!("ls {args} names/link")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(
            result.stdout,
            format!("{}\0", baseline.stdout.trim_end_matches('\n'))
        );
        assert!(!result.used_typescript_bridge);
    }
    let literal = shell.exec("ls -l --zero names/link").unwrap();
    assert_eq!((literal.exit_code, literal.stderr.as_str()), (0, ""));
    assert!(literal.stdout.ends_with(" names/link -> a\tb\nc\0"));
    assert!(!literal.used_typescript_bridge);
}
