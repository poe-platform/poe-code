use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn sqlite_char_preserves_text_bytes_and_storage_class() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/char-bytes-cases.json"),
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
        let (mut shell, _) = Shell::with_memory_fs();
        let expression = get("expression");
        let hex = get("hex");
        let expected = format!("text|{hex}|blob|{hex}\n");
        let query = "SELECT typeof(v),hex(v),typeof(CAST(v AS BLOB)),hex(CAST(v AS BLOB)) FROM t;";
        for sql in [
            format!(
                "SELECT typeof({expression}),hex({expression}),typeof(CAST({expression} AS BLOB)),hex(CAST({expression} AS BLOB));"
            ),
            format!("CREATE TABLE t(v TEXT); INSERT INTO t VALUES({expression}); {query}"),
            query.into(),
        ] {
            let result = shell
                .exec(&format!("sqlite3 /char.db <<'SQL'\n{sql}\nSQL"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}: {result:?}", get("name"));
            assert_eq!(result.stdout, expected, "{}: {sql}", get("name"));
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}
