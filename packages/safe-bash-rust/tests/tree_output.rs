use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC0".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    let setup = shell
        .exec(
            "mkdir -p r/empty r/sub; printf a > r/a.txt; printf bbbb > r/b.js; \
             printf zz > r/z.txt; printf cc > r/sub/c.txt",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    shell
}

// Inventory recorded with tree 2.2.1. Whitespace may differ; maintained tests
// execute only the native Rust implementation and read the destination bytes.
const INVENTORY: &str = r#"[
  {"type":"directory","name":"r","contents":[
    {"type":"file","name":"a.txt"},
    {"type":"file","name":"b.js"},
    {"type":"directory","name":"empty"},
    {"type":"directory","name":"sub","contents":[
      {"type":"file","name":"c.txt"}
    ]},
    {"type":"file","name":"z.txt"}
  ]},
  {"type":"report","directories":3,"files":4}
]
"#;

#[test]
fn json_inventory_is_written_to_destination_with_empty_stdout() {
    for args in ["-J -o result.json r", "-Joresult.json r"] {
        let mut shell = shell();
        let result = shell.exec(&format!("tree {args}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{args}"
        );
        assert_eq!(result.stdout, "", "{args}");
        assert!(!result.used_typescript_bridge);
        let file = shell.exec("cat result.json").unwrap();
        assert_eq!((file.exit_code, file.stderr.as_str()), (0, ""));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&file.stdout).unwrap(),
            serde_json::from_str::<serde_json::Value>(INVENTORY).unwrap(),
        );
        let stdout = shell.exec("tree -J r").unwrap();
        assert_eq!((stdout.exit_code, stdout.stderr.as_str()), (0, ""));
        assert_eq!(file.stdout, stdout.stdout);
        assert!(file.stdout.ends_with('\n'));
    }
}

#[test]
fn output_preserves_formats_and_overwrites_relative_destination() {
    for (flags, expected) in [
        ("", "empty\n\n0 directories, 0 files\n"),
        (
            "-Ji --noreport",
            "[{\"type\":\"directory\",\"name\":\"empty\"}]\n",
        ),
        (
            "-Xi --noreport",
            "<?xml version=\"1.0\"?><tree><directory name=\"empty\">\n</directory></tree>\n",
        ),
    ] {
        let mut shell = shell();
        assert_eq!(
            shell
                .exec("cd r; printf 'old trailing contents' >../result")
                .unwrap()
                .exit_code,
            0
        );
        let result = shell
            .exec(&format!("tree {flags} -o ../result empty"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
        let file = shell.exec("cat ../result").unwrap();
        assert_eq!((file.exit_code, file.stderr.as_str()), (0, ""));
        assert_eq!(file.stdout, expected);
    }
}

#[test]
fn last_output_destination_wins_and_dash_is_a_filename() {
    let mut shell = shell();
    let result = shell
        .exec("tree -Ji --noreport -o unused -o - r/empty")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "");
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("test ! -e unused").unwrap().exit_code, 0);
    assert_eq!(
        shell.exec("cat ./-").unwrap().stdout,
        "[{\"type\":\"directory\",\"name\":\"r/empty\"}]\n"
    );
}

#[test]
fn output_file_preserves_raw_branch_bytes() {
    let mut shell = shell();
    let expected = b"r\n\xc3\xc4\xc4 empty\n\xc0\xc4\xc4 sub\n";
    shell.set_limits(ShellLimits {
        max_output_bytes: expected.len(),
        ..Default::default()
    });
    let result = shell.exec("tree -Sd --noreport -o result r").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "");
    assert!(!result.used_typescript_bridge);
    let file = shell.exec("cat result").unwrap();
    assert_eq!((file.exit_code, file.stderr.as_str()), (0, ""));
    assert_eq!(
        safe_bash_rust::vfs::stream_string_to_bytes(&file.stdout),
        expected
    );
}

#[test]
fn invalid_arguments_do_not_truncate_destination() {
    let mut shell = shell();
    assert_eq!(shell.exec("printf keep >result").unwrap().exit_code, 0);
    for (args, code) in [
        ("-o", 2),
        ("-o result --unsupported", 2),
        ("-o result -L 0", 1),
        ("-o result -L+2 r", 1),
    ] {
        let result = shell.exec(&format!("tree {args}")).unwrap();
        assert_eq!(result.exit_code, code, "{args}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.starts_with("tree:"));
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat result").unwrap().stdout, "keep");
    }
}

#[test]
fn unwritable_destination_fails_without_printing_inventory() {
    for destination in ["missing/result.json", "r/empty", "''"] {
        let mut shell = shell();
        let result = shell.exec(&format!("tree -J -o {destination} r")).unwrap();
        assert_eq!(result.exit_code, 1, "{destination}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.starts_with("tree:"));
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn traversal_failure_keeps_status_and_diagnostic_while_writing_document() {
    let mut shell = shell();
    let baseline = shell.exec("tree -J missing r/empty").unwrap();
    assert_eq!(baseline.exit_code, 1);
    let result = shell
        .exec("tree -J -o result.json missing r/empty")
        .unwrap();
    assert_eq!(result.exit_code, baseline.exit_code);
    assert_eq!(result.stderr, baseline.stderr);
    assert_eq!(result.stdout, "");
    assert!(!result.used_typescript_bridge);
    let file = shell.exec("cat result.json").unwrap();
    assert_eq!(file.exit_code, 0);
    assert_eq!(file.stdout, baseline.stdout);
    serde_json::from_str::<serde_json::Value>(&file.stdout).unwrap();
}

#[test]
fn output_budget_is_checked_before_truncating_destination() {
    let mut shell = shell();
    assert_eq!(shell.exec("printf keep >result.json").unwrap().exit_code, 0);
    shell.set_limits(ShellLimits {
        max_output_bytes: 64,
        ..Default::default()
    });
    let error = shell.exec("tree -J -o result.json r").unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
    shell.set_limits(ShellLimits::default());
    assert_eq!(shell.exec("cat result.json").unwrap().stdout, "keep");
}
