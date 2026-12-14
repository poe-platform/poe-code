use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn sqlite_trigger_catalog_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/trigger-catalog-cases.json"),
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
        let result = shell
            .exec(&format!("sqlite3 db <<'SQL'\n{}SQL", get("input")))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}: {result:?}", get("name"));
        assert_eq!(result.stdout, get("stdout"), "{}", get("name"));
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let result = shell.exec("sqlite3 db <<'SQL'\nSELECT name,tbl_name,rootpage,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name; SELECT count(*) FROM sqlite_temp_schema WHERE type='trigger';\nSQL").unwrap();
        assert_eq!(result.exit_code, 0, "{}: {result:?}", get("name"));
        assert_eq!(result.stdout, get("reopened"), "{}", get("name"));
        assert_eq!(result.stderr, "");
    }
}

#[test]
fn sqlite_trigger_catalog_stays_current_after_reopening_and_ddl() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 db 'CREATE TABLE t(n); CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END;'\nsqlite3 db <<'SQL'\nBEGIN; DROP TRIGGER tr; ROLLBACK; ALTER TABLE t RENAME TO renamed; SELECT name,tbl_name FROM sqlite_schema WHERE type='trigger'; DROP TRIGGER tr; CREATE TRIGGER replacement AFTER INSERT ON renamed BEGIN SELECT 2; END; SELECT name,tbl_name FROM sqlite_master WHERE type='trigger';\nSQL\nsqlite3 db \"SELECT name,tbl_name FROM sqlite_schema WHERE type='trigger';\"").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "tr|renamed\nreplacement|renamed\nreplacement|renamed\n");
    assert_eq!(result.stderr, "");
}
