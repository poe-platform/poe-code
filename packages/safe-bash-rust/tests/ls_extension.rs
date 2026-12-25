use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn assert_extension_order(names: &[&str]) {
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
        .exec(&format!(
            "mkdir /tree; cd /tree; touch {}; printf x > {}; chmod 640 {}; ln {} /hardlink; ln -s /tree/{} /symlink",
            names.join(" "), names[0], names[0], names[0], names[0]
        ))
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    for flags in ["-AX", "-AXr", "-A --sort=extension"] {
        let mut expected = names.to_vec();
        if flags == "-AXr" {
            expected.reverse();
        }
        for operands in ["/tree".to_string(), names.join(" ")] {
            let result = shell.exec(&format!("ls {flags} {operands}")).unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert_eq!(
                result.stdout,
                expected.join("\n") + "\n",
                "{flags} {operands}"
            );
            assert!(!result.used_typescript_bridge);
            assert_eq!(fs.export_entries().unwrap(), before);
        }
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: 4,
        ..Default::default()
    });
    assert!(
        shell
            .exec("ls -AX /tree")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    assert_eq!(fs.export_entries().unwrap(), before);
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 0,
        ..Default::default()
    });
    assert!(
        shell
            .exec("ls -AX /tree")
            .unwrap_err()
            .contains("maxFileSystemOperations")
    );
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn extension_sort_distinguishes_trailing_dot_from_no_extension() {
    // Recorded GNU coreutils 9.10 output, LC_ALL=C, and its reverse.
    assert_extension_order(&["file1", "a."]);
}

#[test]
fn extension_sort_retains_mixed_extensions_and_name_ties() {
    assert_extension_order(&["plain", "a.a", "b.a", "multi.part.a", "z.b"]);
}

#[test]
fn extension_sort_includes_leading_and_trailing_dots() {
    // Recorded GNU coreutils 9.7 extension-sort control shared with the TS command.
    assert_extension_order(&["plain", "a.", "a.a", "b.a", "multi.part.a", "z.b", ".z"]);
}
