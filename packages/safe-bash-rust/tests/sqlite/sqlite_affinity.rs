use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn sqlite3_numeric_affinity_converts_integral_reals() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 :memory: <<'SQL'\nPRAGMA encoding='UTF-8'; CREATE TABLE t(r REAL,n NUMERIC,u); INSERT INTO t VALUES(2.0,2.0,2.0); SELECT typeof(r),quote(r),typeof(n),quote(n),typeof(u),quote(u),typeof(r/3) FROM t;\nSQL").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "real|2.0|integer|2|real|2.0|real\n");
    assert_eq!(result.stderr, "");
}

#[test]
fn sqlite3_numeric_affinity_preserves_fractions_and_integer_boundaries() {
    // Expected storage classes and exact integers match native SQLite.
    for declaration in ["NUMERIC", "INTEGER"] {
        for (value, storage_class, integer) in [
            ("2.0", "integer", Some("2")),
            ("-2.0", "integer", Some("-2")),
            ("-0.0", "integer", Some("0")),
            ("3e5", "integer", Some("300000")),
            ("2.5", "real", None),
            ("-2.5", "real", None),
            ("9007199254740993", "integer", Some("9007199254740993")),
            (
                "9223372036854775807",
                "integer",
                Some("9223372036854775807"),
            ),
            (
                "-9223372036854775808",
                "integer",
                Some("-9223372036854775808"),
            ),
            (
                "9223372036854774784.0",
                "integer",
                Some("9223372036854774784"),
            ),
            (
                "-9223372036854774784.0",
                "integer",
                Some("-9223372036854774784"),
            ),
            ("9223372036854775807.0", "real", None),
            ("-9223372036854775808.0", "real", None),
            ("9223372036854777856.0", "real", None),
            ("-9223372036854777856.0", "real", None),
            ("1e999", "real", None),
        ] {
            for input in [value.to_string(), format!("'{value}'")] {
                let (mut shell, _) = Shell::with_memory_fs();
                let projection = if integer.is_some() {
                    "n"
                } else {
                    "n = original"
                };
                let result = shell.exec(&format!(
                    "sqlite3 :memory: <<'SQL'\nCREATE TABLE t(n {declaration},original); INSERT INTO t VALUES({input},{value}); SELECT typeof(n),{projection} FROM t;\nSQL"
                )).unwrap();
                assert_eq!(
                    result.exit_code, 0,
                    "{declaration}: {input}: {}",
                    result.stderr
                );
                assert_eq!(
                    result.stdout,
                    format!("{storage_class}|{}\n", integer.unwrap_or("1")),
                    "{declaration}: {input}"
                );
                assert_eq!(result.stderr, "");
            }
        }
    }
}

#[test]
fn sqlite3_numeric_affinity_applies_to_updates_and_insert_select() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 :memory: <<'SQL'\nCREATE TABLE t(n NUMERIC,i INTEGER,r REAL,u); INSERT INTO t SELECT 2.0,2.0,2.0,2.0; SELECT typeof(n),n,typeof(i),i,typeof(r),typeof(u) FROM t; UPDATE t SET n=3.0,i=3.0,r=3.0,u=3.0; SELECT typeof(n),n,typeof(i),i,typeof(r),typeof(u) FROM t;\nSQL").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        result.stdout,
        "integer|2|integer|2|real|real\ninteger|3|integer|3|real|real\n"
    );
    assert_eq!(result.stderr, "");
}

#[test]
fn sqlite3_text_affinity_keeps_distinct_keys() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec_with_options(
        "sqlite3 :memory: <<'INPUT'\nCREATE TABLE t(k TEXT); INSERT INTO t VALUES('01'),('1'); SELECT count(*) FROM t WHERE k=1;\nINPUT",
        ExecOptions {
            cwd: Some("/".into()),
            env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
            ..Default::default()
        },
    ).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "1\n");
}

#[test]
fn sqlite3_comparisons_follow_column_affinity() {
    for (declaration, predicate, expected) in [
        ("TEXT", "k = 1", "1\n"),
        ("TEXT", "1 = k", "1\n"),
        ("VARCHAR(10)", "k = '1'", "1\n"),
        ("CLOB", "k != 1", "1\n"),
        ("TEXT", "k < 1", "1\n"),
        ("TEXT", "k BETWEEN 1 AND 1", "1\n"),
        ("TEXT", "k NOT BETWEEN 1 AND 1", "1\n"),
        ("INTEGER", "k = '1'", "2\n"),
        ("REAL", "1 = k", "2\n"),
        ("NUMERIC", "k = 1", "2\n"),
        ("FLOATING POINT", "k = 1", "2\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!(
            "sqlite3 :memory: <<'SQL'\nCREATE TABLE t(k {declaration}); INSERT INTO t VALUES('01'),('1'); SELECT count(*) FROM t WHERE {predicate};\nSQL"
        )).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, expected, "{declaration}: {predicate}");
    }
}

#[test]
fn sqlite3_affinity_survives_aliases_joins_and_persistence() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /keys.db <<'SQL'\nCREATE TABLE t(k TEXT); INSERT INTO t VALUES('01'),('1'); CREATE TABLE other(k INTEGER); INSERT INTO other VALUES(1);\nSQL").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    for (query, expected) in [
        ("SELECT count(*) FROM t AS a WHERE a.k=1", "1\n"),
        ("SELECT count(*) FROM t AS a JOIN t AS b ON a.k=b.k", "2\n"),
        (
            "SELECT count(*) FROM t AS a JOIN other AS b ON a.k=b.k",
            "2\n",
        ),
        ("SELECT count(*) FROM other WHERE k='01'", "1\n"),
        (
            "ALTER TABLE t ADD COLUMN extra TEXT; ALTER TABLE t DROP COLUMN extra; ALTER TABLE t RENAME COLUMN k TO key; SELECT count(*) FROM t WHERE key=1",
            "1\n",
        ),
        ("SELECT count(*) FROM t WHERE key=1", "1\n"),
    ] {
        let result = shell
            .exec(&format!("sqlite3 /keys.db <<'SQL'\n{query};\nSQL"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, expected, "{query}");
    }
}

#[test]
fn sqlite3_mutations_only_match_the_requested_text_key() {
    for mutation in [
        "UPDATE t SET k='changed' WHERE k=1",
        "DELETE FROM t WHERE k=1",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!(
            "sqlite3 :memory: <<'SQL'\nCREATE TABLE t(k TEXT); INSERT INTO t VALUES('01'),('1'); {mutation}; SELECT k FROM t WHERE k='01';\nSQL"
        )).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, "01\n", "{mutation}");
    }
}
