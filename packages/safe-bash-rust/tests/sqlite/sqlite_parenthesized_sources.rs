use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn grouped_sources_survive_table_rename_and_database_reopen() {
    for (source, column) in [
        ("(source JOIN other ON source.n=other.n)", "source.n"),
        (
            "(source JOIN other ON source.n=other.n) AS grouped",
            "grouped.n",
        ),
        ("(source) grouped", "grouped.n"),
        ("((source JOIN other ON source.n=other.n))", "source.n"),
    ] {
        let fs = Arc::new(MemoryVfs::new());
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let setup = format!(
            "CREATE TABLE source(n); INSERT INTO source VALUES(7),(8); CREATE TABLE other(n); INSERT INTO other VALUES(7); CREATE VIEW v AS SELECT {column} FROM {source}; SELECT * FROM v;"
        );
        let expected = if source == "(source) grouped" {
            "7\n8\n"
        } else {
            "7\n"
        };
        let result = shell
            .exec(&format!("sqlite3 db <<'SQL'\n{setup}\nSQL"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{source}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{source}");
        let result = shell
            .exec("sqlite3 db 'ALTER TABLE source RENAME TO renamed; SELECT * FROM v;'")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{source}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{source}");
        let mut reopened = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = reopened.exec("sqlite3 db 'SELECT * FROM v;'").unwrap();
        assert_eq!(result.exit_code, 0, "{source}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{source}");
        let result = reopened.exec("sqlite3 db '.schema v'").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(result.stdout.contains("renamed"), "{}", result.stdout);
        assert!(!result.stdout.contains("source"), "{}", result.stdout);
    }
}

#[test]
fn grouped_sources_compose_with_outer_joins_and_subqueries() {
    for (query, expected) in [
        (
            "SELECT g.n FROM (source JOIN other ON source.n=other.n) g JOIN other o ON g.n=o.n",
            "7\n",
        ),
        (
            "SELECT source.n FROM source JOIN (other JOIN third ON other.n=third.n) g ON source.n=g.n",
            "7\n",
        ),
        (
            "SELECT g.n FROM (source JOIN (other JOIN third ON other.n=third.n) ON source.n=other.n) g",
            "7\n",
        ),
        ("SELECT n FROM (SELECT n FROM source)", "7\n8\n"),
        ("SELECT column1 FROM (VALUES (7),(8))", "7\n8\n"),
        (
            "SELECT n FROM (WITH x AS (SELECT n FROM source) SELECT n FROM x)",
            "7\n8\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let sql = format!(
            "CREATE TABLE source(n); INSERT INTO source VALUES(7),(8); CREATE TABLE other(n); INSERT INTO other VALUES(7); CREATE TABLE third(n); INSERT INTO third VALUES(7); {query};"
        );
        let result = shell.exec(&format!("sqlite3 :memory: '{sql}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{query}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{query}");
    }
}

#[test]
fn table_rename_preserves_view_aliases_literals_and_unrelated_columns() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let sql = "CREATE TABLE source(n); INSERT INTO source VALUES(7); CREATE TABLE other(n,source); INSERT INTO other VALUES(9,11); CREATE VIEW v(label,value) AS SELECT 'source',s.n FROM (source) AS s; CREATE VIEW unrelated AS SELECT source.n,source.source FROM other AS source; CREATE VIEW same_alias AS SELECT source.n FROM source AS source; ALTER TABLE source RENAME TO renamed; SELECT * FROM v; SELECT * FROM unrelated; SELECT * FROM same_alias;";
    let result = shell
        .exec(&format!("sqlite3 db <<'SQL'\n{sql}\nSQL"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "source|7\n9|11\n7\n");
    let result = shell.exec("sqlite3 db '.schema v'").unwrap();
    assert!(result.stdout.contains("'source'"), "{}", result.stdout);
    assert!(result.stdout.contains("AS s"), "{}", result.stdout);
    assert!(result.stdout.contains("renamed"), "{}", result.stdout);
}

#[test]
fn table_rename_does_not_rebind_a_view_cte_with_the_same_name() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let result = shell.exec("sqlite3 db 'CREATE TABLE source(n); INSERT INTO source VALUES(7); CREATE VIEW v AS WITH source(n) AS (VALUES (13)) SELECT n FROM source; ALTER TABLE source RENAME TO renamed; SELECT * FROM v;'").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "13\n");
}
