use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, SafeBashFs, Shell};

#[test]
fn sqlite_insert_decodes_identifiers_and_reopens_binary_databases() {
    let Value::Array(cases) = json::parse(
        include_bytes!("fixtures/sqlite-insert-identifiers.json"),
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
        let (mut shell, fs) = Shell::with_memory_fs();
        for (input, stdout) in [
            (get("setup"), String::new()),
            (get("reopen"), get("stdout")),
        ] {
            let result = shell
                .exec_with_options(
                    "sqlite3 /db",
                    ExecOptions {
                        stdin: Some(input),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}: {result:?}", get("name"));
            assert_eq!(result.stderr, "", "{}", get("name"));
            assert_eq!(result.stdout, stdout, "{}", get("name"));
            assert!(!result.used_typescript_bridge);
            assert!(
                fs.read_file("/db")
                    .unwrap()
                    .starts_with(b"SQLite format 3\0")
            );
        }
    }
}
