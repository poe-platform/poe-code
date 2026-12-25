use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use serde_json::{Value, json};
use std::sync::Arc;

fn shell() -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(&format!(
            "mkdir r; printf a > r/a; printf '{}' > r/b",
            "b".repeat(1234)
        ))
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    shell
}

fn tree(shell: &mut Shell, args: &str) -> String {
    let result = shell
        .exec(&format!("LC_ALL=C TZ=UTC0 tree {args}"))
        .unwrap();
    assert!(!result.used_typescript_bridge, "{args}");
    assert_eq!(
        (result.exit_code, result.stderr.as_str()),
        (0, ""),
        "{args}"
    );
    result.stdout
}

// Recorded tree 2.2.1 reproduction. Directory sizes depend on the filesystem;
// compare the selected file records and retain numeric directory metadata.
#[test]
fn json_exact_byte_sizes_match_recorded_output() {
    let mut shell = shell();
    for args in ["-Js --noreport r", "-s -Ji --noreport r"] {
        let output: Value = serde_json::from_str(&tree(&mut shell, args)).unwrap();
        assert_eq!(output.as_array().unwrap().len(), 1);
        assert!(output[0]["size"].is_u64());
        assert_eq!(
            output[0]["contents"],
            json!([
                {"type": "file", "name": "a", "size": 1},
                {"type": "file", "name": "b", "size": 1234}
            ])
        );
    }
}

// Neighboring controls recorded with tree 2.1.1; no host comparator runs in CI.
#[test]
fn symlinks_keep_their_own_byte_sizes_when_followed() {
    let mut shell = shell();
    let setup = shell
        .exec("ln -s b r/link; ln -s missing r/broken")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    for args in ["-Jsi --noreport r", "-Jsli --noreport r"] {
        let output: Value = serde_json::from_str(&tree(&mut shell, args)).unwrap();
        assert_eq!(
            output[0]["contents"],
            json!([
                {"type": "file", "name": "a", "size": 1},
                {"type": "file", "name": "b", "size": 1234},
                {"type": "link", "name": "broken", "target": "missing", "size": 7},
                {"type": "link", "name": "link", "target": "b", "size": 1}
            ])
        );
    }
}

#[test]
fn filtering_nested_sizes_and_reports_preserve_json_fields() {
    let mut shell = shell();
    let setup = shell
        .exec(r"mkdir r/sub; printf '\303\251' > r/sub/c; touch r/empty")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let output: Value = serde_json::from_str(&tree(&mut shell, "-Jsi -I b r")).unwrap();
    assert_eq!(
        output[0]["contents"][0],
        json!({"type": "file", "name": "a", "size": 1})
    );
    assert_eq!(
        output[0]["contents"][1],
        json!({"type": "file", "name": "empty", "size": 0})
    );
    assert_eq!(
        output[0]["contents"][2]["contents"],
        json!([
            {"type": "file", "name": "c", "size": 2}
        ])
    );
    assert_eq!(
        output[1],
        json!({"type": "report", "directories": 2, "files": 3})
    );

    let plain: Value = serde_json::from_str(&tree(&mut shell, "-Ji -L 1 -P a r")).unwrap();
    assert!(plain[0].get("size").is_none());
    assert_eq!(
        plain[0]["contents"],
        json!([
            {"type": "file", "name": "a"}, {"type": "directory", "name": "sub"}
        ])
    );
}

#[test]
fn sizes_combine_with_permissions_and_text_and_xml_formats() {
    let mut shell = shell();
    let setup = shell.exec("chmod 0755 r; chmod 0644 r/a r/b").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let output: Value = serde_json::from_str(&tree(&mut shell, "-Jpsi --noreport r")).unwrap();
    assert_eq!(
        output[0]["contents"][1],
        json!({
            "type": "file", "name": "b", "mode": "0644", "prot": "-rw-r--r--", "size": 1234
        })
    );
    assert_eq!(
        tree(&mut shell, "-si --noreport r")
            .lines()
            .skip(1)
            .collect::<Vec<_>>(),
        ["[          1]  a", "[       1234]  b"]
    );
    assert_eq!(
        tree(&mut shell, "-spi --noreport r")
            .lines()
            .skip(1)
            .collect::<Vec<_>>(),
        ["[-rw-r--r--           1]  a", "[-rw-r--r--        1234]  b"]
    );
    assert_eq!(
        tree(&mut shell, "-Xsi --noreport r")
            .lines()
            .nth(1)
            .unwrap(),
        concat!(
            "<file name=\"a\" size=\"1\"></file>",
            "<file name=\"b\" size=\"1234\"></file></directory></tree>"
        )
    );
}
