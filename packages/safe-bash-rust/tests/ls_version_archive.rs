use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn version_sort_matches_recorded_gnu_archive_suffix_order() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    // GNU coreutils 9.4 recorded orders; the minimal archive pair also matches 9.10.
    // Reference executables are never invoked by these tests.
    for names in [
        ["file1.tar.gz", "file1.2"],
        ["file1.tar.Z", "file1.2"],
        ["file1.tar.bz2", "file1.2"],
        ["file1.~rc1", "file1.2"],
        ["file1..tar.gz", "file1..2"],
        ["file1...tar.gz", "file1...2"],
        [".file1.tar.gz", ".file1.2"],
        ["file1.2", "file1.10"],
        ["file1.2", "file1.tar.gz1_"],
        ["file1.2", "file1.tar.gz."],
        ["file1.2", "file1.é"],
        ["file1.tar.gz", "file1.zip"],
        ["file0001.tar.gz", "file1.zip"],
        ["file2.tar.gz", "file10.tar.gz"],
        [
            "file18446744073709551616.tar.gz",
            "file18446744073709551616.2",
        ],
    ] {
        let setup = shell
            .exec(&format!(
                "rm -rf tree; mkdir tree; touch tree/{} tree/{}",
                names[1], names[0]
            ))
            .unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        for flags in ["-Av", "-A --sort=version", "-Avr"] {
            let result = shell.exec(&format!("ls {flags} tree")).unwrap();
            let mut expected = names;
            if flags == "-Avr" {
                expected.reverse();
            }
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert_eq!(
                result.stdout,
                // Native listings render these UTF-8 filename bytes as octal escapes.
                expected.join("\n").replace('é', "\\303\\251") + "\n",
                "{flags}: {names:?}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn archive_version_sort_preserves_files_links_and_output_limit() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let setup = shell.exec("mkdir tree; printf x > tree/file1.tar.gz; printf x > tree/file1.2; chmod 644 tree/*; ln tree/file1.tar.gz hard; ln -s tree/file1.tar.gz link").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    let result = shell.exec("ls -v tree").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "file1.tar.gz\nfile1.2\n");
    assert!(!result.used_typescript_bridge);
    assert_eq!(fs.export_entries().unwrap(), before);
    shell.set_limits(ShellLimits {
        max_output_bytes: 1,
        ..ShellLimits::default()
    });
    assert!(
        shell
            .exec("ls -v tree")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    assert_eq!(fs.export_entries().unwrap(), before);
}
