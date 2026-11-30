use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{SafeBashFs, Shell};

#[test]
fn zgrep_preserves_pattern_source_order_before_information() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-zgrep/src/pattern-information-cases.json"),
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
    let (mut shell, fs) = Shell::with_memory_fs();
    fs.mkdir_all("/dir").unwrap();
    fs.write_file("/patterns", b"[\n").unwrap();
    fs.write_file("/--help", b"[\n").unwrap();
    fs.write_file("/input", b"--help\n[\n").unwrap();
    for item in cases {
        let Value::Array(args) = item.get("args").unwrap() else {
            panic!("args")
        };
        let command = format!(
            "zgrep {} < /input",
            args.iter()
                .map(|arg| format!("'{}'", string(arg)))
                .collect::<Vec<_>>()
                .join(" ")
        );
        let result = shell.exec(&command).unwrap();
        let Value::Number(code) = item.get("exitCode").unwrap() else {
            panic!("code")
        };
        assert_eq!(
            result.exit_code.to_string(),
            code.to_string(),
            "{command}: {result:?}"
        );
        let expected = string(item.get("expected").unwrap());
        if expected == "missing" || expected == "directory" {
            assert_eq!(result.stdout, "", "{command}");
            assert!(
                result.stderr.contains(if expected == "missing" {
                    "ENOENT"
                } else {
                    "EISDIR"
                }),
                "{command}: {result:?}"
            );
        } else {
            assert_eq!(result.stderr, "", "{command}");
            if expected == "help" {
                assert!(result.stdout.starts_with("Usage:"), "{command}: {result:?}");
            } else {
                assert_eq!(
                    result.stdout,
                    if expected == "version" {
                        "zgrep (safe-bash)\n"
                    } else {
                        "--help\n"
                    },
                    "{command}"
                );
            }
        }
        assert!(!result.used_typescript_bridge);
    }
}
