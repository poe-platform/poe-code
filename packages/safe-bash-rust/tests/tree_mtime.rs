use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn mtime_sort_matches_recorded_tree_output_and_neighboring_orders() {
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
        .exec(
            "export LC_ALL=C TZ=UTC0; mkdir r; printf a > r/a; printf zzzz > r/z; printf mm > r/m; \
             chmod 644 r/a r/z r/m; chmod 755 r; \
             touch -d @1000000030 r/a; touch -d @1000000010 r/z; touch -d @1000000020 r/m",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Recorded tree 2.2.1 output for the controlled whole-second fixture.
    // Compare JSON values because report separator whitespace differs.
    let recorded = r#"[
  {"type":"directory","name":"r","contents":[
    {"type":"file","name":"z"},
    {"type":"file","name":"m"},
    {"type":"file","name":"a"}
  ]}
,
  {"type":"report","directories":1,"files":3}
]
"#;
    for flags in ["--sort=mtime", "--sort mtime", "-t"] {
        let result = shell.exec(&format!("tree {flags} -J r")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&result.stdout).unwrap(),
            serde_json::from_str::<serde_json::Value>(recorded).unwrap(),
            "{flags}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
    for (flags, expected) in [
        ("--sort=mtime", "r\n|-- z\n|-- m\n`-- a\n"),
        ("--sort=mtime -r", "r\n|-- a\n|-- m\n`-- z\n"),
        ("", "r\n|-- a\n|-- m\n`-- z\n"),
        ("-t --sort=name", "r\n|-- a\n|-- m\n`-- z\n"),
        ("--sort=name -t", "r\n|-- z\n|-- m\n`-- a\n"),
        ("-t -U -r", "r\n|-- a\n|-- m\n`-- z\n"),
    ] {
        let result = shell.exec(&format!("tree {flags} --noreport r")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, expected, "{flags}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn mtime_sort_preserves_name_ties_directory_groups_and_recursive_order() {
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
        .exec(
            "export LC_ALL=C TZ=UTC0; mkdir -p r/sub; touch r/a r/z r/sub/a r/sub/z; \
             touch -d @1000000010 r/a r/z r/sub/z; \
             touch -d @1000000030 r/sub/a; touch -d @1000000020 r/sub",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    for (flags, expected) in [
        ("", "r\n|-- a\n|-- z\n`-- sub\n    |-- z\n    `-- a\n"),
        ("-r", "r\n|-- sub\n|   |-- a\n|   `-- z\n|-- z\n`-- a\n"),
        (
            "--dirsfirst",
            "r\n|-- sub\n|   |-- z\n|   `-- a\n|-- a\n`-- z\n",
        ),
        (
            "--filesfirst -r",
            "r\n|-- z\n|-- a\n`-- sub\n    |-- a\n    `-- z\n",
        ),
        (
            "--prune",
            "r\n|-- a\n|-- z\n`-- sub\n    |-- z\n    `-- a\n",
        ),
    ] {
        let result = shell
            .exec(&format!("tree --sort=mtime {flags} --noreport r"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, expected, "{flags}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}
