use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn sqlite_boolean_settings_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/boolean-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    for case in cases {
        let get = |key| {
            let Value::String(value) = case.get(key).unwrap() else {
                panic!("string")
            };
            String::from_utf16(value).unwrap()
        };
        for command in [".headers", ".bail"] {
            let query = if command == ".headers" {
                "SELECT 1 AS a;\n"
            } else {
                "SELECT * FROM absent;\nSELECT 2;\n"
            };
            let input = format!("{command} on\n{command} {}\n{query}", get("argument"));
            let (mut shell, fs) = Shell::with_memory_fs();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.sql",
                input.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let result = shell.exec("sqlite3 :memory: < /input.sql").unwrap();
            assert_eq!(
                result.exit_code,
                i32::from(command == ".bail"),
                "{input}: {result:?}"
            );
            assert_eq!(
                result.stdout,
                get(if command == ".headers" {
                    "headers"
                } else {
                    "afterError"
                }),
                "{input}"
            );
            if command == ".headers" {
                assert_eq!(result.stderr, get("warning"), "{input}");
            } else {
                assert_eq!(
                    result
                        .stderr
                        .lines()
                        .filter(|line| line.starts_with("ERROR:"))
                        .collect::<Vec<_>>()
                        .join("\n"),
                    get("warning").trim_end(),
                    "{input}"
                );
                assert!(
                    result.stderr.contains("no such table: absent"),
                    "{input}: {result:?}"
                );
            }
            assert!(!result.used_typescript_bridge);
        }
    }
}
