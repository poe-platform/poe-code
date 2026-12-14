use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn qualified_tables_bypass_shadowing_ctes() {
    for (query, expected) in [
        (
            "WITH source AS (SELECT n FROM other) SELECT main.source.n FROM main.source, source",
            "Ada\nBob\n",
        ),
        (
            "WITH source AS (SELECT n FROM other) SELECT stored.n, local.n FROM main.source AS stored JOIN source AS local ON local.n=7",
            "Ada|7\nBob|7\n",
        ),
        (
            "WITH source AS (SELECT n FROM main.source) SELECT n FROM source",
            "Ada\nBob\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec_with_options("sqlite3 /db", ExecOptions {
            stdin: Some(format!("CREATE TABLE source(n); INSERT INTO source VALUES('Ada'),('Bob'); CREATE TABLE other(n); INSERT INTO other VALUES(7); {query}; SELECT n FROM source; SELECT name FROM sqlite_master ORDER BY name;")),
            ..Default::default()
        }).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{query}"
        );
        assert_eq!(
            result.stdout,
            format!("{expected}Ada\nBob\nother\nsource\n"),
            "{query}"
        );
        let reopened = shell
            .exec(
                "sqlite3 /db 'SELECT n FROM source; SELECT name FROM sqlite_master ORDER BY name;'",
            )
            .unwrap();
        assert_eq!((reopened.exit_code, reopened.stderr.as_str()), (0, ""));
        assert_eq!(reopened.stdout, "Ada\nBob\nother\nsource\n");
    }
}

#[test]
fn qualified_cte_views_preserve_tables_and_schema_when_reopened() {
    for query in [
        "WITH source AS (SELECT n FROM other) SELECT main.source.n FROM main.source, source",
        "WITH source AS (SELECT n FROM other) SELECT main.source.n FROM source, main.source",
        "WITH source AS (SELECT n FROM other) SELECT stored.n FROM main.source AS stored JOIN source AS local ON local.n=7",
        "WITH source AS (SELECT n FROM other) SELECT n FROM (WITH source AS (SELECT n FROM main.source) SELECT n FROM source)",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec_with_options("sqlite3 /db", ExecOptions {
            stdin: Some(format!("CREATE TABLE source(n); INSERT INTO source VALUES('Ada'),('Bob'); CREATE TABLE other(n); INSERT INTO other VALUES(7); CREATE VIEW report AS {query}; SELECT * FROM report;")),
            ..Default::default()
        }).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{query}"
        );
        assert_eq!(result.stdout, "Ada\nBob\n", "{query}");
        let schema = shell.exec("sqlite3 /db '.schema'").unwrap();
        assert_eq!(
            (schema.exit_code, schema.stderr.as_str()),
            (0, ""),
            "{query}"
        );
        assert!(schema.stdout.contains(query), "{}", schema.stdout);
        let reopened = shell.exec("sqlite3 /db 'SELECT * FROM report; SELECT n FROM source; SELECT type,name FROM sqlite_master ORDER BY name;'").unwrap();
        assert_eq!(
            (reopened.exit_code, reopened.stderr.as_str()),
            (0, ""),
            "{query}"
        );
        assert_eq!(
            reopened.stdout, "Ada\nBob\nAda\nBob\ntable|other\nview|report\ntable|source\n",
            "{query}"
        );
    }
}

#[test]
fn dotted_cte_name_is_not_a_schema_qualification() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec_with_options("sqlite3 :memory:", ExecOptions {
        stdin: Some("CREATE TABLE source(n); INSERT INTO source VALUES(42); WITH \"main.source\" AS (SELECT 7 AS n) SELECT n FROM main.source; WITH \"main.source\" AS (SELECT 7 AS n) SELECT n FROM \"main.source\";".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "42\n7\n");
}

#[test]
fn comma_joins_preserve_derived_sources_and_correlated_json() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec_with_options("sqlite3 :memory:", ExecOptions {
        stdin: Some("CREATE TABLE source(n); INSERT INTO source VALUES('Ada'),('Bob'); SELECT nested.value, stored.n FROM (SELECT value FROM json_each('[1,2]')) AS nested, main.source AS stored; SELECT value FROM (SELECT j.value AS value FROM main.source, json_each('[1,2]') AS j);".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "1|Ada\n1|Bob\n2|Ada\n2|Bob\n1\n2\n1\n2\n");
}
