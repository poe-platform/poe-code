use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn sqlite_schema_emits_native_patterns_and_creation_order() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/schema-cases.json"),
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
            .exec(&format!("sqlite3 :memory: <<'SQL'\n{}SQL", get("input")))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}: {result:?}", get("name"));
        assert_eq!(result.stdout, get("stdout"), "{}", get("name"));
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_schema_keeps_order_after_reopen_and_further_ddl() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 db 'CREATE TABLE zebra(n UNIQUE); INSERT INTO zebra VALUES(7); CREATE INDEX idx ON zebra(n); CREATE TABLE ab(n);'\nsqlite3 db <<'SQL'\nCREATE TABLE newest(n);\n.schema\nSQL").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        result.stdout,
        "CREATE TABLE zebra(n UNIQUE);\nCREATE INDEX idx ON zebra(n);\nCREATE TABLE ab(n);\nCREATE TABLE newest(n);\n"
    );
    assert_eq!(result.stderr, "");
}

#[test]
fn sqlite_schema_preserves_quoted_owners_after_reopen() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec(r#"sqlite3 quoted <<'SQL'
CREATE TABLE "a""b"(n);
CREATE INDEX idx ON "a""b"(n);
CREATE VIEW v AS SELECT n FROM "a""b";
CREATE TABLE "a b"(n);
CREATE TABLE audit(n);
CREATE TRIGGER tr AFTER INSERT ON "a b" BEGIN INSERT INTO audit VALUES(NEW.n); END;
SQL
sqlite3 quoted <<'SQL'
SELECT count(*) FROM "a""b";
SELECT count(*) FROM "main"."a""b" AS "x y";
SELECT count(*) FROM v;
INSERT INTO "a b" VALUES(9);
SELECT * FROM audit;
.schema idx
.schema a*
SQL"#).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "0\n0\n0\n9\nCREATE TABLE IF NOT EXISTS \"a\"\"b\"(n);\nCREATE INDEX idx ON \"a\"\"b\"(n);\nCREATE TABLE IF NOT EXISTS \"a b\"(n);\nCREATE TABLE audit(n);\nCREATE TRIGGER tr AFTER INSERT ON \"a b\" BEGIN INSERT INTO audit VALUES(NEW.n); END;\n");
}

#[test]
fn sqlite_temporary_schema_replays_only_into_temp() {
    let (mut shell, _) = Shell::with_memory_fs();
    let schema = shell.exec("sqlite3 :memory: <<'SQL'\nCREATE TEMP TABLE scratch(v); CREATE INDEX ix ON scratch(v); CREATE TEMP TRIGGER tr AFTER INSERT ON scratch BEGIN SELECT 1; END;\n.schema\nSQL").unwrap();
    assert_eq!(schema.exit_code, 0, "{schema:?}");
    let result = shell.exec(&format!("sqlite3 :memory: <<'SQL'\n{}SELECT count(*) FROM sqlite_master; SELECT type,name FROM sqlite_temp_master ORDER BY type,name;\nSQL", schema.stdout)).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "0\nindex|ix\ntable|scratch\ntrigger|tr\n");
}

#[test]
fn sqlite_temporary_trigger_on_main_table_replays_into_temp() {
    let (mut shell, _) = Shell::with_memory_fs();
    let schema = shell.exec("sqlite3 :memory: <<'SQL'\nCREATE TABLE permanent(v); CREATE TEMP TRIGGER tr AFTER INSERT ON permanent BEGIN SELECT 1; END;\n.schema\nSQL").unwrap();
    assert_eq!(schema.exit_code, 0, "{schema:?}");
    let result = shell
        .exec(&format!(
            "sqlite3 :memory: <<'SQL'\n{}SELECT type,name FROM sqlite_temp_master;\nSQL",
            schema.stdout
        ))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "trigger|tr\n");
}
