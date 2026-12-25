use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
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
        .exec("mkdir r; printf a > r/a; printf zzzz > r/z; printf mm > r/m")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (fs, shell)
}

#[test]
fn size_sort_matches_recorded_json_order() {
    let (fs, mut shell) = shell();
    let before = fs.export_entries().unwrap();
    let result = shell
        .exec("LC_ALL=C TZ=UTC0 tree --sort=size -J r")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(!result.used_typescript_bridge);
    // Recorded tree 2.2.1 output; compare JSON to ignore report-comma whitespace.
    let expected = r#"[
      {"type":"directory","name":"r","contents":[
        {"type":"file","name":"z"},
        {"type":"file","name":"m"},
        {"type":"file","name":"a"}
      ]}
    ,
      {"type":"report","directories":1,"files":3}
    ]"#;
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&result.stdout).unwrap(),
        serde_json::from_str::<serde_json::Value>(expected).unwrap(),
    );
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn size_sort_preserves_reverse_name_ties_grouping_and_nested_order() {
    let (fs, mut shell) = shell();
    // Neighboring text outputs captured with tree 2.1.1, LC_ALL=C, TZ=UTC0.
    for (flags, expected) in [
        (
            "--sort=size",
            "r\n|-- z\n|-- m\n`-- a\n\n1 directory, 3 files\n",
        ),
        (
            "--sort size -r",
            "r\n|-- a\n|-- m\n`-- z\n\n1 directory, 3 files\n",
        ),
        (
            "--sort=name",
            "r\n|-- a\n|-- m\n`-- z\n\n1 directory, 3 files\n",
        ),
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 tree {flags} r"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(result.stdout, expected, "{flags}");
        assert!(!result.used_typescript_bridge);
    }
    let setup = shell
        .exec("printf bbbb > r/b; mkdir r/sub; printf a > r/sub/a; printf zzzz > r/sub/z")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    for (flags, expected) in [
        (
            "--filesfirst",
            "r\n|-- b\n|-- z\n|-- m\n|-- a\n`-- sub\n    |-- z\n    `-- a\n\n2 directories, 6 files\n",
        ),
        (
            "--filesfirst -r",
            "r\n|-- a\n|-- m\n|-- z\n|-- b\n`-- sub\n    |-- a\n    `-- z\n\n2 directories, 6 files\n",
        ),
        (
            "--dirsfirst",
            "r\n|-- sub\n|   |-- z\n|   `-- a\n|-- b\n|-- z\n|-- m\n`-- a\n\n2 directories, 6 files\n",
        ),
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 tree --sort=size {flags} r"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(result.stdout, expected, "{flags}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{flags}");
    }
}

#[test]
fn size_sort_uses_link_size_including_dangling_links() {
    let (fs, mut shell) = shell();
    let setup = shell
        .exec("ln -s z r/link; ln -s nonexistent r/broken")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    for flags in ["", "-l"] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 tree --sort=size {flags} r"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(
            result.stdout,
            "r\n|-- broken -> nonexistent\n|-- z\n|-- m\n|-- a\n`-- link -> z\n\n1 directory, 5 files\n",
            "{flags}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{flags}");
    }
}
