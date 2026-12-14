use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn sqlite_unhex_nul_boundary_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/unhex-nul-cases.json"),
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
        let expected = get("stdout");
        for (input, output) in [
            (get("input"), expected.clone()),
            (
                "SELECT typeof(value),hex(value) FROM decoded;\n".into(),
                format!("{}\n", expected.lines().last().unwrap()),
            ),
        ] {
            let result = shell
                .exec(&format!("sqlite3 /unhex.db <<'SQL'\n{input}SQL"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}: {result:?}", get("name"));
            assert_eq!(result.stdout, output, "{}", get("name"));
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}
