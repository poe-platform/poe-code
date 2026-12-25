use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn assert_version_order(names: &[&str]) {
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
            "mkdir /items; cd /items; touch {}; printf x > {}; chmod 640 {}; ln {} /hardlink; ln -s /items/{} /symlink",
            names.join(" "), names[0], names[0], names[0], names[0]
        ))
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    for flags in ["-v", "-vr", "--sort=version"] {
        let result = shell.exec(&format!("ls {flags} /items")).unwrap();
        let mut expected = names.to_vec();
        if flags == "-vr" {
            expected.reverse();
        }
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(result.stdout, expected.join("\n") + "\n", "{flags}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn version_sort_uses_lexical_ties_for_equal_numbers() {
    // Recorded GNU coreutils 9.10 output, LC_ALL=C.
    assert_version_order(&["file02", "file2"]);
}

#[test]
fn version_sort_compares_remaining_suffixes_after_padded_numbers() {
    assert_version_order(&["file0002", "file2a", "file002b"]);
}

#[test]
fn version_sort_places_tilde_prerelease_before_unsuffixed_name() {
    // Recorded GNU coreutils 9.10 output for ls -v and its reverse.
    assert_version_order(&["file1~rc", "file1"]);
}

#[test]
fn version_sort_orders_tilde_before_end_digits_and_other_suffixes() {
    assert_version_order(&[
        "file1~~",
        "file1~",
        "file1~rc1",
        "file1~rc2",
        "file1~rc10",
        "file1",
        "file1a~",
        "file1a",
        "file2~rc",
        "file2",
        "file10",
    ]);
    assert_version_order(&["file~", "file~1", "file", "file1"]);
}

#[test]
fn version_sort_preserves_files_links_and_output_limits() {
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
            "mkdir /tree; printf x > /tree/file1; printf x > /tree/file1~rc; \
         chmod 644 /tree/file1 /tree/file1~rc; \
         ln /tree/file1 /hardlink; ln -s tree/file1 /symlink",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    for (command, expected) in [
        ("ls -v tree", "file1~rc\nfile1\n"),
        ("ls -vr tree", "file1\nfile1~rc\n"),
        ("ls tree", "file1\nfile1~rc\n"),
        (
            "ls -v tree/file1 tree/file1~rc",
            "tree/file1~rc\ntree/file1\n",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{command}"
        );
        assert_eq!(result.stdout, expected, "{command}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: 4,
        ..Default::default()
    });
    assert!(
        shell
            .exec("ls -v tree")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn version_sort_orders_runs_above_u64_max() {
    assert_version_order(&[
        "file2.txt",
        "file18446744073709551615.txt",
        "file18446744073709551616.txt",
        "file18446744073709551617.txt",
        "file100000000000000000000.txt",
        "file1000000000000000000000.txt",
        "file340282366920938463463374607431768211456.txt",
        "file1000000000000000000000000000000000000000.txt",
    ]);
}

#[test]
fn version_sort_retains_small_and_u64_max_controls() {
    assert_version_order(&[
        "file2.txt",
        "file9.txt",
        "file10.txt",
        "file18446744073709551614.txt",
        "file18446744073709551615.txt",
    ]);
}

#[test]
fn version_sort_uses_lexical_ties_after_comparing_all_runs_and_suffixes() {
    assert_version_order(&[
        "file0",
        "file00",
        "file000",
        "file002",
        "file02",
        "file2",
        "file0002.a",
        "file2.z",
        "file9",
        "file10",
    ]);
}

#[test]
fn version_sort_compares_later_runs_after_equal_large_numbers() {
    assert_version_order(&[
        "release00018446744073709551616-part2.txt",
        "release18446744073709551616-part2.txt",
        "release18446744073709551616-part10.txt",
        "release18446744073709551616-part18446744073709551616.txt",
        "release18446744073709551616-part18446744073709551617.txt",
        "release18446744073709551616-part100000000000000000000.txt",
    ]);
}
