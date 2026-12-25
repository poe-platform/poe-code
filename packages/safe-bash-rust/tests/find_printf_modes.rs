use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn fixture() -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("mkdir tree; printf a >tree/a.txt; chmod 640 tree/a.txt; chmod 750 tree; ln -s a.txt tree/link; ln -s /etc/passwd outside")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    shell
}

#[test]
fn find_printf_octal_and_symbolic_modes() {
    let mut shell = fixture();
    // Compact recorded GNU findutils 4.9.0 outputs; no host reference execution.
    for (mode, expected) in [
        ("640", "640|-rw-r-----\n"),
        ("0", "0|----------\n"),
        ("755", "755|-rwxr-xr-x\n"),
        ("4755", "4755|-rwsr-xr-x\n"),
        ("2640", "2640|-rw-r-S---\n"),
        ("7777", "7777|-rwsrwsrwt\n"),
        ("7000", "7000|---S--S--T\n"),
    ] {
        let result = shell
            .exec(&format!(
                "chmod {mode} tree/a.txt; find tree/a.txt -printf '%m|%M\\n'"
            ))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "mode {mode}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn find_printf_modes_follow_selected_entry_and_preserve_formatting() {
    let mut shell = fixture();
    for (arguments, expected) in [
        ("tree -maxdepth 0 -printf '%m|%M\\n'", "750|drwxr-x---\n"),
        ("-P tree/link -printf '%m|%M\\n'", "777|lrwxrwxrwx\n"),
        ("-H tree/link -printf '%m|%M\\n'", "640|-rw-r-----\n"),
        ("-L tree/link -printf '%m|%M\\n'", "640|-rw-r-----\n"),
        ("-L outside -printf '%m|%M\\n'", "777|lrwxrwxrwx\n"),
        (
            "tree/a.txt -type f -perm 640 -size 1c -printf '%p|%f|%h|%P|%H|%s|%d|%y|%%|%m|%M\\t\\101\\n\\cignored'",
            "tree/a.txt|a.txt|tree||tree/a.txt|1|0|f|%|640|-rw-r-----\tA\n",
        ),
        ("tree/a.txt -false -a -printf '%m%M'", ""),
        ("tree/a.txt -true -o -printf '%m%M'", ""),
        (
            "tree/a.txt -printf '%m\\0%M\\0' -quit -print",
            "640\0-rw-r-----\0",
        ),
        ("tree/a.txt -printf '%m' , -print", "640tree/a.txt\n"),
    ] {
        let result = shell.exec(&format!("find {arguments}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{arguments}"
        );
        assert!(!result.used_typescript_bridge);
    }
    let missing = shell.exec("find /etc/passwd -printf '%m|%M'").unwrap();
    assert_eq!(missing.exit_code, 1);
    assert!(missing.stdout.is_empty());
    assert!(missing.stderr.contains("ENOENT"));
}

#[test]
fn find_printf_modes_obey_output_and_filesystem_budgets() {
    let mut shell = fixture();
    shell.set_limits(ShellLimits {
        max_output_bytes: 4,
        ..Default::default()
    });
    let error = shell.exec("find tree/a.txt -printf '%M'").unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 1,
        ..Default::default()
    });
    let error = shell.exec("find tree -printf '%m'").unwrap_err();
    assert!(error.contains("maxFileSystemOperations"), "{error}");
}
