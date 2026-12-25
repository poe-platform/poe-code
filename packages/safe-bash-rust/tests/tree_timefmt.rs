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
        .exec(&format!(
            "export LC_ALL=C TZ=UTC0; mkdir r; printf a > r/a; printf '{}' > r/b; \
             chmod 755 r; chmod 644 r/a r/b",
            "b".repeat(2048)
        ))
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (fs, shell)
}

fn tree(shell: &mut Shell, args: &str) -> String {
    let result = shell.exec(&format!("tree {args}")).unwrap();
    assert!(!result.used_typescript_bridge, "{args}");
    assert_eq!(
        (result.exit_code, result.stderr.as_str()),
        (0, ""),
        "{args}"
    );
    result.stdout
}

#[test]
fn constant_timefmt_matches_recorded_json_output() {
    let (fs, mut shell) = shell();
    let before = fs.export_entries().unwrap();
    // Recorded tree 2.2.1 output; normalize only JSON whitespace.
    let recorded = r#"[
  {"type":"directory","name":"r","time":"constant","contents":[
    {"type":"file","name":"a","time":"constant"},
    {"type":"file","name":"b","time":"constant"}
  ]}

]
"#;
    for args in [
        "-J --timefmt=constant --noreport r",
        "-Ji --timefmt constant --noreport r",
        "-J --timefmt=first --timefmt constant --noreport r",
    ] {
        assert_eq!(
            serde_json::from_str::<Value>(&tree(&mut shell, args)).unwrap(),
            serde_json::from_str::<Value>(recorded).unwrap(),
            "{args}"
        );
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn timefmt_preserves_selection_recursion_and_reports() {
    let (_, mut shell) = shell();
    let setup = shell
        .exec("mkdir r/sub; touch r/sub/a; ln -s a r/link")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let output: Value =
        serde_json::from_str(&tree(&mut shell, "-Ji --timefmt=selected -I b r")).unwrap();
    assert_eq!(
        output,
        json!([
            {"type": "directory", "name": "r", "time": "selected", "contents": [
                {"type": "file", "name": "a", "time": "selected"},
                {"type": "link", "name": "link", "target": "a", "time": "selected"},
                {"type": "directory", "name": "sub", "time": "selected", "contents": [
                    {"type": "file", "name": "a", "time": "selected"}
                ]}
            ]},
            {"type": "report", "directories": 2, "files": 3}
        ])
    );
}

#[test]
fn constant_timefmt_works_with_text_xml_and_permissions() {
    let (_, mut shell) = shell();
    // Text and XML controls recorded with tree 2.1.1.
    assert_eq!(
        tree(&mut shell, "--timefmt=constant --noreport r"),
        "[constant]  r\n|-- [constant]  a\n`-- [constant]  b\n"
    );
    assert_eq!(
        tree(&mut shell, "-p --timefmt=constant --noreport r"),
        concat!(
            "[drwxr-xr-x constant]  r\n",
            "|-- [-rw-r--r-- constant]  a\n",
            "`-- [-rw-r--r-- constant]  b\n",
        )
    );
    assert_eq!(
        tree(&mut shell, "-Xi --timefmt=constant --noreport r"),
        concat!(
            "<?xml version=\"1.0\"?><tree><directory name=\"r\" time=\"constant\">\n",
            "<file name=\"a\" time=\"constant\"></file>",
            "<file name=\"b\" time=\"constant\"></file>",
            "</directory></tree>\n",
        )
    );
}

#[test]
fn constant_timefmt_escapes_structured_output() {
    let (_, mut shell) = shell();
    let output: Value = serde_json::from_str(&tree(
        &mut shell,
        "-Ji --timefmt='a \"quoted\" <&> date' --noreport r",
    ))
    .unwrap();
    assert_eq!(output[0]["time"], "a \"quoted\" <&> date");
    let xml = tree(
        &mut shell,
        "-Xi --timefmt='a \"quoted\" <&> date' --noreport r",
    );
    assert_eq!(
        xml.matches("time=\"a &quot;quoted&quot; &lt;&amp;&gt; date\"")
            .count(),
        3
    );
}

#[test]
fn empty_separate_timefmt_is_a_literal_empty_field() {
    let (_, mut shell) = shell();
    assert_eq!(
        tree(&mut shell, "--timefmt '' --noreport r"),
        "[]  r\n|-- []  a\n`-- []  b\n"
    );
    let output: Value =
        serde_json::from_str(&tree(&mut shell, "-Ji --timefmt '' --noreport r")).unwrap();
    assert_eq!(output[0]["time"], "");
    assert_eq!(output[0]["contents"][0]["time"], "");
}

#[test]
fn missing_empty_and_timestamp_directive_formats_fail_explicitly() {
    let (fs, mut shell) = shell();
    let before = fs.export_entries().unwrap();
    for (args, code, stderr) in [
        ("--timefmt", 1, "tree: Missing argument to --timefmt\n"),
        ("--timefmt=", 1, "tree: Missing argument to --timefmt=\n"),
        (
            "--timefmt=%Y r",
            2,
            "tree: --timefmt supports only literal formats without '%'\n",
        ),
    ] {
        let result = shell.exec(&format!("tree {args}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (code, stderr),
            "{args}"
        );
        assert!(result.stdout.is_empty());
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn no_timefmt_keeps_original_output() {
    let (_, mut shell) = shell();
    assert_eq!(tree(&mut shell, "--noreport r"), "r\n|-- a\n`-- b\n");
    assert_eq!(
        serde_json::from_str::<Value>(&tree(&mut shell, "-Ji r")).unwrap(),
        json!([
            {"type": "directory", "name": "r", "contents": [
                {"type": "file", "name": "a"}, {"type": "file", "name": "b"}
            ]},
            {"type": "report", "directories": 1, "files": 2}
        ])
    );
}
