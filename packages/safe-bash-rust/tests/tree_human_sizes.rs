use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use serde_json::{Value, json};
use std::sync::Arc;

fn shell() -> (MemoryVfs, Shell) {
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
        .exec("export LC_ALL=C TZ=UTC0; mkdir r; printf a > r/a; truncate -s 1234 r/b; chmod 755 r; chmod 644 r/a r/b")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (fs, shell)
}

fn tree(shell: &mut Shell, flags: &str) -> String {
    let result = shell.exec(&format!("tree {flags} r")).unwrap();
    assert_eq!(
        (result.exit_code, result.stderr.as_str()),
        (0, ""),
        "{flags}"
    );
    assert!(!result.used_typescript_bridge);
    result.stdout
}

#[test]
fn json_human_sizes_match_recorded_tree_221_file_projection() {
    let (fs, mut shell) = shell();
    let before = fs.export_entries().unwrap();
    // Recorded tree 2.2.1 cases metadata-53/54. Directory sizes depend on
    // the filesystem and are excluded from the audit's comparison.
    for (flags, size) in [
        ("-Jh --noreport", "1.2K"),
        ("-J --si --noreport", "1.2k"),
        ("-h -Ji --noreport", "1.2K"),
        ("-Jsh --noreport", "1.2K"),
        ("-Jhs --noreport", "1.2K"),
        ("--si -Jhi --noreport", "1.2k"),
        ("-Jh --si --noreport", "1.2k"),
        ("--si -Js --noreport", "1.2k"),
    ] {
        let output: Value = serde_json::from_str(&tree(&mut shell, flags)).unwrap();
        assert!(output[0]["size"].is_string());
        assert_eq!(
            output[0]["contents"],
            json!([
                {"type": "file", "name": "a", "size": "1"},
                {"type": "file", "name": "b", "size": size}
            ]),
            "{flags}"
        );
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn human_sizes_preserve_plain_json_permissions_and_reports() {
    let (_, mut shell) = shell();
    let plain: Value = serde_json::from_str(&tree(&mut shell, "-Ji")).unwrap();
    assert_eq!(
        plain,
        json!([
            {"type": "directory", "name": "r", "contents": [
                {"type": "file", "name": "a"}, {"type": "file", "name": "b"}
            ]},
            {"type": "report", "directories": 1, "files": 2}
        ])
    );
    let sizes: Value = serde_json::from_str(&tree(&mut shell, "-Jphi")).unwrap();
    assert_eq!(sizes[1], plain[1]);
    assert_eq!(
        sizes[0]["contents"],
        json!([
            {"type": "file", "name": "a", "mode": "0644", "prot": "-rw-r--r--", "size": "1"},
            {"type": "file", "name": "b", "mode": "0644", "prot": "-rw-r--r--", "size": "1.2K"}
        ])
    );
}

#[test]
fn human_sizes_keep_link_sizes_and_recursive_files() {
    let (fs, mut shell) = shell();
    let setup = shell
        .exec("mkdir r/sub; truncate -s 1024 r/sub/c; ln -s b r/link; ln -s missing r/broken")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    for flags in ["-Jhi --noreport", "-Jlhi --noreport"] {
        let output: Value = serde_json::from_str(&tree(&mut shell, flags)).unwrap();
        assert_eq!(
            output[0]["contents"][2],
            json!({"type": "link", "name": "broken", "target": "missing", "size": "7"})
        );
        assert_eq!(
            output[0]["contents"][3],
            json!({"type": "link", "name": "link", "target": "b", "size": "1"})
        );
        assert_eq!(
            output[0]["contents"][4]["contents"],
            json!([{"type": "file", "name": "c", "size": "1.0K"}])
        );
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn human_size_units_and_rounding_match_recorded_native_output() {
    let (_, mut shell) = shell();
    // Neighboring controls captured with tree 2.1.1, LC_ALL=C, TZ=UTC0.
    for (bytes, binary, decimal) in [
        (0, "0", "0"),
        (999, "999", "999"),
        (1000, "1000", "1.0k"),
        (1023, "1023", "1.0k"),
        (1024, "1.0K", "1.0k"),
        (1280, "1.2K", "1.3k"),
        (10239, "10.0K", "10k"),
        (10240, "10K", "10k"),
        (10500, "10K", "10k"),
        (10752, "10K", "11k"),
        (11500, "11K", "12k"),
        (11776, "12K", "12k"),
        (999999, "977K", "1000k"),
        (1000000, "977K", "1.0M"),
        (1048575, "1024K", "1.0M"),
        (1048576, "1.0M", "1.0M"),
    ] {
        let setup = shell.exec(&format!("truncate -s {bytes} r/b")).unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        for (flags, size) in [
            ("-Jhi --noreport", binary),
            ("-Ji --si --noreport", decimal),
        ] {
            let output: Value = serde_json::from_str(&tree(&mut shell, flags)).unwrap();
            assert_eq!(output[0]["contents"][1]["size"], size, "{bytes} {flags}");
        }
    }
}

#[test]
fn human_size_flags_format_text_and_keep_xml_sizes_in_bytes() {
    let (_, mut shell) = shell();
    for (flags, size) in [("-h", "1.2K"), ("--si", "1.2k")] {
        let text = tree(&mut shell, &format!("{flags} --noreport"));
        // Root directory size is filesystem-specific.
        assert_eq!(
            text.lines().skip(1).collect::<Vec<_>>(),
            ["|-- [   1]  a", &format!("`-- [{size}]  b")]
        );
        let permissions = tree(&mut shell, &format!("-p {flags} --noreport"));
        assert_eq!(
            permissions.lines().skip(1).collect::<Vec<_>>(),
            [
                "|-- [-rw-r--r--    1]  a",
                &format!("`-- [-rw-r--r-- {size}]  b")
            ]
        );
        let xml = tree(&mut shell, &format!("-Xi {flags} --noreport"));
        assert!(
            xml.contains(
                "<file name=\"a\" size=\"1\"></file><file name=\"b\" size=\"1234\"></file>"
            ),
            "{xml}"
        );
    }
}
