use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

// Expected outputs were captured with Mike yq 4.54.3.
#[test]
fn yq_slice_assignments_match_native_and_survive_saving() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/yq-slice-assignment.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    let string = |value: &Value| {
        let Value::String(value) = value else {
            panic!("string")
        };
        String::from_utf16(value).unwrap()
    };
    let mut failures = Vec::new();
    for item in cases {
        let expression = string(item.get("expression").unwrap());
        let input = string(item.get("input").unwrap());
        let expected = string(item.get("stdout").unwrap());
        let (mut shell, fs) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("yq '{expression}'"),
                ExecOptions {
                    stdin: Some(input.clone()),
                    ..Default::default()
                },
            )
            .unwrap();
        if result.exit_code != 0 || !result.stderr.is_empty() || result.stdout != expected {
            failures.push(format!("{expression}: {result:?}, expected {expected:?}"));
        }
        assert!(!result.used_typescript_bridge);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/data.yaml",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let saved = shell
            .exec(&format!("yq -i '{expression}' /data.yaml"))
            .unwrap();
        assert_eq!(
            (
                saved.exit_code,
                saved.stdout.as_str(),
                saved.stderr.as_str()
            ),
            (0, "", ""),
            "{expression}"
        );
        if run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/data.yaml",
            &Default::default(),
        ))
        .unwrap()
            != expected.as_bytes()
        {
            failures.push(format!("{expression}: saved output differs"));
        }
        assert!(!saved.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn jq_slice_assignments_still_update_the_source() {
    for (expression, expected) in [
        (".[0:2] = [9]", "[9,3]\n"),
        (".[0:2] |= [9]", "[9,3]\n"),
        (".[0:2][] = 9", "[9,9,3]\n"),
        (".[0:2][0:1] = [9]", "[9,2,3]\n"),
        (".[0:0] = [9]", "[9,1,2,3]\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("jq -c '{expression}'"),
                ExecOptions {
                    stdin: Some("[1,2,3]".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{expression}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
