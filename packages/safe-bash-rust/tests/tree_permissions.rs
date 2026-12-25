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
        .exec("mkdir r; printf a > r/a; printf b > r/b; chmod 0755 r; chmod 0644 r/a r/b")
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

// tree 2.2.1's controlled reproduction, compared as JSON to ignore whitespace.
#[test]
fn json_permissions_match_recorded_metadata() {
    let mut shell = shell();
    let expected = json!([{
        "type": "directory", "name": "r", "mode": "0755", "prot": "drwxr-xr-x",
        "contents": [
            {"type": "file", "name": "a", "mode": "0644", "prot": "-rw-r--r--"},
            {"type": "file", "name": "b", "mode": "0644", "prot": "-rw-r--r--"}
        ]
    }]);
    for args in ["-Jp --noreport r", "-p -Ji --noreport r"] {
        assert_eq!(
            serde_json::from_str::<Value>(&tree(&mut shell, args)).unwrap(),
            expected
        );
    }
}

// Neighboring controls recorded with tree 2.1.1; CI needs no host comparator.
#[test]
fn permissions_retain_special_bits_and_symlink_modes_when_following() {
    let mut shell = shell();
    let setup = shell
        .exec(
            "chmod 4750 r/a; chmod 2640 r/b; mkdir r/sub; chmod 1700 r/sub; \
         ln -s a r/link; ln -s missing r/broken",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let expected = json!([
        {"type": "file", "name": "a", "mode": "4750", "prot": "-rwsr-x---"},
        {"type": "file", "name": "b", "mode": "2640", "prot": "-rw-r-S---"},
        {"type": "link", "name": "broken", "target": "missing", "mode": "0777", "prot": "lrwxrwxrwx"},
        {"type": "link", "name": "link", "target": "a", "mode": "0777", "prot": "lrwxrwxrwx"},
        {"type": "directory", "name": "sub", "mode": "1700", "prot": "drwx-----T"}
    ]);
    for args in ["-Jpi --noreport r", "-Jpli --noreport r"] {
        let output: Value = serde_json::from_str(&tree(&mut shell, args)).unwrap();
        assert_eq!(output[0]["contents"], expected);
    }
}

#[test]
fn json_without_permissions_and_reports_keep_their_fields() {
    let mut shell = shell();
    let output: Value = serde_json::from_str(&tree(&mut shell, "-Ji r")).unwrap();
    assert_eq!(
        output,
        json!([
            {"type": "directory", "name": "r", "contents": [
                {"type": "file", "name": "a"}, {"type": "file", "name": "b"}
            ]},
            {"type": "report", "directories": 1, "files": 2}
        ])
    );
    let permissions: Value = serde_json::from_str(&tree(&mut shell, "-Jpi r")).unwrap();
    assert_eq!(permissions[1], output[1]);
}

#[test]
fn permissions_work_with_text_and_xml() {
    let mut shell = shell();
    assert_eq!(
        tree(&mut shell, "-p --noreport r"),
        concat!(
            "[drwxr-xr-x]  r\n",
            "|-- [-rw-r--r--]  a\n",
            "`-- [-rw-r--r--]  b\n",
        )
    );
    assert_eq!(
        tree(&mut shell, "-Xpi --noreport r"),
        concat!(
            "<?xml version=\"1.0\"?><tree><directory name=\"r\" mode=\"0755\" prot=\"drwxr-xr-x\">\n",
            "<file name=\"a\" mode=\"0644\" prot=\"-rw-r--r--\"></file>",
            "<file name=\"b\" mode=\"0644\" prot=\"-rw-r--r--\"></file>",
            "</directory></tree>\n",
        )
    );
}
