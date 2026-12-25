use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn printf_links_uses_virtual_metadata_and_preserves_find_actions() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("mkdir tree; printf data >tree/a.txt; ln tree/a.txt tree/hard; ln -s a.txt tree/link")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));

    // Recorded GNU findutils 4.9.0 hard-link count: two names for one file.
    for (command, expected) in [
        ("find tree/a.txt -printf '%n\\n'", "2\n"),
        (
            "find tree -type f -links 2 -printf '%f:%n:%s:%y\\n'",
            "a.txt:2:4:f\nhard:2:4:f\n",
        ),
        ("find -P tree/link -printf '%n:%y\\n'", "1:l\n"),
        ("find -L tree/link -printf '%n:%y\\n'", "2:f\n"),
        ("find tree -false -a -printf '%n'", ""),
        ("find tree -true -o -printf '%n'", ""),
        ("find tree -quit -printf '%n'", ""),
        (
            "find tree -type f -printf '%n\\0' -print -quit",
            "2\0tree/a.txt\n",
        ),
        ("find tree/a.txt -printf '%%n:%n\\cignored%n'", "%n:2"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{command}",
        );
        assert!(!result.used_typescript_bridge);
    }

    let result = shell.exec("find /etc/passwd -printf '%n'").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stdout.is_empty());
    assert!(result.stderr.contains("ENOENT"));

    shell.set_limits(ShellLimits {
        max_output_bytes: 2,
        ..Default::default()
    });
    assert_eq!(
        shell
            .exec("find tree/a.txt -printf '%n\\n'")
            .unwrap()
            .stdout,
        "2\n"
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 1,
        ..Default::default()
    });
    assert!(
        shell
            .exec("find tree/a.txt -printf '%n\\n'")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 1,
        ..Default::default()
    });
    assert!(
        shell
            .exec("find tree -printf '%n'")
            .unwrap_err()
            .contains("maxFileSystemOperations")
    );
}
