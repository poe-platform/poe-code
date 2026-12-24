use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::{collections::BTreeMap, sync::Arc};

#[test]
fn sqlite_distinct_aggregates_use_argument_collation() {
    // Recorded SQLite expectations; these tests execute only the Rust engine.
    for (sql, expected) in [
        (
            "WITH t(x) AS (VALUES('a'),('A'),('b')) SELECT count(DISTINCT x COLLATE NOCASE) FROM t;",
            "2\n",
        ),
        (
            "CREATE TABLE t(x TEXT COLLATE NOCASE); INSERT INTO t VALUES('a'),('A'),('b'),(NULL); SELECT count(DISTINCT x),count(DISTINCT x COLLATE BINARY),group_concat(DISTINCT x),group_concat(x) FROM t;",
            "2|3|a,b|a,A,b\n",
        ),
        (
            "WITH t(x) AS (VALUES('a'),('A'),('ä'),('Ä'),(''),(''),(NULL)) SELECT count(DISTINCT (x COLLATE NOCASE)),group_concat(DISTINCT x COLLATE NOCASE) FROM t;",
            "4|a,ä,Ä,\n",
        ),
        (
            "CREATE TABLE t(x TEXT COLLATE RTRIM); INSERT INTO t VALUES('a'),('a '),('a  '),('b'); SELECT count(DISTINCT +x),group_concat(DISTINCT x),count(DISTINCT x COLLATE BINARY) FROM t;",
            "2|a,b|4\n",
        ),
        (
            "WITH t(x) AS (VALUES('1e0'),('1E0'),('3')) SELECT sum(DISTINCT x COLLATE NOCASE),avg(DISTINCT x COLLATE NOCASE) FROM t;",
            "4.0|2.0\n",
        ),
        (
            "WITH t(g,x) AS (VALUES(1,'a'),(1,'A'),(2,'B'),(2,'b'),(2,'c')) SELECT g,count(DISTINCT x COLLATE NOCASE),group_concat(DISTINCT x COLLATE NOCASE) FILTER (WHERE x COLLATE BINARY != 'c') FROM t GROUP BY g;",
            "1|1|a\n2|2|B\n",
        ),
        (
            "WITH t(x) AS (VALUES(NULL),(NULL)) SELECT count(DISTINCT x COLLATE NOCASE),group_concat(DISTINCT x COLLATE NOCASE),sum(DISTINCT x COLLATE NOCASE),avg(DISTINCT x COLLATE NOCASE) FROM t;",
            "0|||\n",
        ),
        (
            "WITH t(x) AS (VALUES('b'),('a'),('B'),('A')) SELECT group_concat(DISTINCT x COLLATE NOCASE) FROM t;",
            "b,a\n",
        ),
        (
            "WITH t(x) AS (VALUES('a'),('A'),(X'61'),(X'41'),(1),(1.0),('1'),(NULL)) SELECT count(DISTINCT x COLLATE NOCASE) FROM t;",
            "5\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("sqlite3 :memory: <<'SQL'\n{sql}\nSQL"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{sql}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{sql}");
        assert_eq!(result.stdout, expected, "{sql}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite3_nocase_column_matches_ascii_case() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec_with_options(
            "sqlite3 :memory: <<'INPUT'\nCREATE TABLE t(k TEXT COLLATE NOCASE); INSERT INTO t VALUES('Ada'); SELECT count(*) FROM t WHERE k='ADA';\nINPUT",
            ExecOptions {
                cwd: Some("/".into()),
                env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "1\n");
    assert_eq!(result.stderr, "");
}

#[test]
fn sqlite3_collation_comparisons_preserve_binary_and_ascii_rules() {
    for (declaration, predicate, expected) in [
        ("TEXT COLLATE NOCASE", "k='ADA'", "1\n"),
        ("TEXT COLLATE nocase", "'ADA'=k", "1\n"),
        ("TEXT COLLATE \"NOCASE\"", "(k)='ADA'", "1\n"),
        ("TEXT COLLATE NOCASE", "k!='ADA'", "0\n"),
        ("TEXT COLLATE NOCASE", "k<'B'", "1\n"),
        ("TEXT COLLATE NOCASE", "k BETWEEN 'ADA' AND 'ADA'", "1\n"),
        (
            "TEXT COLLATE NOCASE",
            "k NOT BETWEEN 'ADA' AND 'ADA'",
            "0\n",
        ),
        ("TEXT", "k='ADA'", "0\n"),
        ("TEXT COLLATE BINARY", "k='ADA'", "0\n"),
        ("TEXT DEFAULT ' COLLATE NOCASE '", "k='ADA'", "0\n"),
        ("TEXT COLLATE NOCASE", "k COLLATE BINARY='ADA'", "0\n"),
        ("TEXT", "k='ADA' COLLATE NOCASE", "1\n"),
        ("TEXT COLLATE NOCASE", "k=b", "1\n"),
        ("TEXT COLLATE NOCASE", "b=k", "0\n"),
        (
            "TEXT COLLATE NOCASE",
            "k COLLATE BINARY=b COLLATE NOCASE",
            "0\n",
        ),
        ("TEXT COLLATE NOCASE", "k='ÄDA'", "0\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!(
            "sqlite3 :memory: <<'SQL'\nCREATE TABLE t(k {declaration}, b TEXT); INSERT INTO t VALUES('Ada','ADA'); SELECT count(*) FROM t WHERE {predicate};\nSQL"
        )).unwrap();
        assert_eq!(
            result.exit_code, 0,
            "{declaration}: {predicate}: {}",
            result.stderr
        );
        assert_eq!(result.stdout, expected, "{declaration}: {predicate}");
    }
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 :memory: \"CREATE TABLE t(k TEXT COLLATE NOCASE); INSERT INTO t VALUES('ä'); SELECT count(*) FROM t WHERE k='Ä';\"").unwrap();
    assert_eq!(result.stdout, "0\n");
}

#[test]
fn sqlite3_nocase_survives_aliases_joins_schema_changes_and_reopen() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /keys.db \"CREATE TABLE t(k TEXT COLLATE NOCASE); INSERT INTO t VALUES('Ada'); CREATE TABLE other(k TEXT); INSERT INTO other VALUES('ADA');\"").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    for query in [
        "SELECT count(*) FROM t AS a WHERE a.k='ADA'",
        "SELECT count(*) FROM t AS a JOIN other AS b ON a.k=b.k",
        "ALTER TABLE t ADD COLUMN extra TEXT COLLATE NOCASE; UPDATE t SET extra='Ada'; SELECT count(*) FROM t WHERE extra='ADA'",
        "ALTER TABLE t DROP COLUMN extra; ALTER TABLE t RENAME COLUMN k TO key; SELECT count(*) FROM t WHERE key='ADA'",
        "SELECT count(*) FROM t WHERE key='ADA'",
    ] {
        let result = shell
            .exec(&format!("sqlite3 /keys.db <<'SQL'\n{query};\nSQL"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{query}: {}", result.stderr);
        assert_eq!(result.stdout, "1\n", "{query}");
    }
}

#[test]
fn sqlite3_nocase_applies_to_update_and_delete_predicates() {
    for (mutation, expected) in [
        ("UPDATE t SET k='changed' WHERE k='ADA'", "changed\n"),
        ("DELETE FROM t WHERE k='ADA'", ""),
        (
            "UPDATE t SET k='changed' FROM other AS o WHERE t.k=o.k",
            "changed\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!(
            "sqlite3 :memory: <<'SQL'\nCREATE TABLE t(k TEXT COLLATE NOCASE); INSERT INTO t VALUES('Ada'); CREATE TABLE other(k TEXT); INSERT INTO other VALUES('ADA'); {mutation}; SELECT k FROM t;\nSQL"
        )).unwrap();
        assert_eq!(result.exit_code, 0, "{mutation}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{mutation}");
    }
}

#[test]
fn sqlite3_in_list_uses_left_collation_and_persists_deletion() {
    for (declaration, predicate, selected, survivors) in [
        ("TEXT", "code COLLATE NOCASE IN ('a','b')", "1\n2\n", "3\n"),
        ("TEXT COLLATE NOCASE", "code IN ('a','b')", "1\n2\n", "3\n"),
        (
            "TEXT",
            "code COLLATE NOCASE NOT IN ('a','b')",
            "3\n",
            "1\n2\n",
        ),
        ("TEXT", "code IN ('a','b')", "2\n", "1\n3\n"),
        (
            "TEXT COLLATE NOCASE",
            "code COLLATE BINARY IN ('a','b')",
            "2\n",
            "1\n3\n",
        ),
        ("TEXT", "code IN ('a' COLLATE NOCASE,'b')", "2\n", "1\n3\n"),
        ("TEXT", "code COLLATE NOCASE IN ('ä')", "", "1\n2\n3\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell.exec(&format!("sqlite3 /codes.db <<'SQL'\nCREATE TABLE t(id INTEGER PRIMARY KEY,code {declaration}); INSERT INTO t VALUES(1,'A'),(2,'b'),(3,'Ä');\nSQL")).unwrap();
        assert_eq!(setup.exit_code, 0, "{}", setup.stderr);
        let selected_rows = shell
            .exec(&format!(
                "sqlite3 /codes.db <<'SQL'\nSELECT id FROM t WHERE {predicate} ORDER BY id;\nSQL"
            ))
            .unwrap();
        assert_eq!(selected_rows.exit_code, 0, "{}", selected_rows.stderr);
        assert_eq!(selected_rows.stdout, selected, "{declaration}: {predicate}");
        let deleted = shell
            .exec(&format!(
                "sqlite3 /codes.db <<'SQL'\nDELETE FROM t WHERE {predicate};\nSQL"
            ))
            .unwrap();
        assert_eq!(deleted.exit_code, 0, "{}", deleted.stderr);
        let reopened = shell
            .exec("sqlite3 /codes.db 'SELECT id FROM t ORDER BY id;'")
            .unwrap();
        assert_eq!(reopened.exit_code, 0, "{}", reopened.stderr);
        assert_eq!(reopened.stdout, survivors, "{declaration}: {predicate}");
    }
}
