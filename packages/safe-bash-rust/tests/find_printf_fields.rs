use safe_bash_rust::vfs::stream_string_to_bytes;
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
        .exec("mkdir tree; touch tree/a.txt tree/é.txt; ln -s /etc/passwd tree/outside")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    shell
}

#[test]
fn find_printf_path_width_and_precision() {
    let mut shell = fixture();
    // First three cases retain recorded GNU findutils 4.9.0 audit outputs.
    for (format, expected) in [
        ("%10f\\n", "     a.txt\n"),
        ("%-10f\\n", "a.txt     \n"),
        ("%.2f\\n", "a.\n"),
        ("%10.2f|%-10.2f", "        a.|a.        "),
        ("%2f|%.0f|%.f", "a.txt||"),
        ("%12p|%6h|%12H|%3P", "  tree/a.txt|  tree|  tree/a.txt|   "),
        ("%%|%f\\t\\101\\n\\cignored", "%|a.txt\tA\n"),
    ] {
        let result = shell
            .exec(&format!("find tree/a.txt -printf '{format}'"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{format}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn find_printf_fields_count_bytes_and_preserve_partial_utf8() {
    let mut shell = fixture();
    let result = shell
        .exec("find tree/é.txt -printf '%8f|%.2f|%4.1f|%-4.1f'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        stream_string_to_bytes(&result.stdout),
        b"  \xc3\xa9.txt|\xc3\xa9|   \xc3|\xc3   "
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn find_printf_fields_preserve_predicates_short_circuiting_and_isolation() {
    let mut shell = fixture();
    for (args, expected) in [
        ("tree/a.txt -type f -name '*.txt' -printf '%8f'", "   a.txt"),
        ("tree/a.txt -false -a -printf '%999999999f'", ""),
        ("tree/a.txt -true -o -printf '%999999999f'", ""),
        ("tree/a.txt -printf '%.2f' -quit -print", "a."),
        ("tree/a.txt -printf '%.2f' , -print", "a.tree/a.txt\n"),
        ("-L tree/outside -type l -printf '%9f'", "  outside"),
        ("tree/outside -printf '%8.3l'", "     /et"),
        ("tree -type f -name a.txt -printf '%8.3P'", "     a.t"),
    ] {
        let result = shell.exec(&format!("find {args}")).unwrap();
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
    }
    let result = shell.exec("find /etc/passwd -printf '%10f'").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stdout.is_empty());
    assert!(result.stderr.contains("ENOENT"));
}

#[test]
fn find_printf_fields_admit_expansion_before_allocation() {
    let mut shell = fixture();
    shell.set_limits(ShellLimits {
        max_output_bytes: 10,
        ..Default::default()
    });
    let result = shell.exec("find tree/a.txt -printf '%10f'").unwrap();
    assert_eq!(result.stdout, "     a.txt");
    for script in [
        "find tree/a.txt -printf '%1000000000f'",
        "find tree/a.txt -printf '%6f%6f'",
        "find tree/a.txt -printf '%10fX'",
        "find tree/a.txt tree/a.txt -printf '%6f'",
    ] {
        let error = shell.exec(script).unwrap_err();
        assert!(error.contains("maxOutputBytes"), "{script}: {error}");
    }
    let result = shell
        .exec("find tree/a.txt -printf '%.1000000000f'")
        .unwrap();
    assert_eq!(result.stdout, "a.txt");
    shell.set_limits(ShellLimits::default());
    for format in [
        "%999999999999999999999999999999f",
        "%.999999999999999999999999999999f",
        "%10",
        "%.2",
        "%*f",
        "%10q",
    ] {
        let result = shell
            .exec(&format!("find tree/a.txt -printf '{format}' -delete"))
            .unwrap();
        assert_eq!(result.exit_code, 2, "{format}");
        assert!(result.stdout.is_empty());
    }
    assert_eq!(shell.exec("test -f tree/a.txt").unwrap().exit_code, 0);
    shell.set_limits(ShellLimits {
        max_memory_bytes: 1024,
        ..Default::default()
    });
    let error = shell
        .exec("find tree/a.txt -printf '%1000000f'")
        .unwrap_err();
    assert!(error.contains("Memory budget exceeded"), "{error}");
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 1,
        ..Default::default()
    });
    let error = shell.exec("find tree -printf '%10f'").unwrap_err();
    assert!(error.contains("maxFileSystemOperations"), "{error}");
}
