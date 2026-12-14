use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn row_in_matches_sqlite_selection_and_persisted_deletion() {
    let pristine = include_bytes!("../fixtures/sqlite-row-in.db");
    // Input database and selected/surviving IDs recorded with Python SQLite 3.45.1.
    for (predicate, selected, survivors) in [
        (
            "(sku,qty) IN (SELECT sku,qty FROM receipts)",
            "2\n6\n7\n8\n",
            "1\n3\n4\n5\n",
        ),
        (
            "(sku,qty) NOT IN (SELECT sku,qty FROM receipts)",
            "1\n3\n",
            "2\n4\n5\n6\n7\n8\n",
        ),
        (
            "NOT ((sku,qty) IN (SELECT sku,qty FROM receipts))",
            "1\n3\n",
            "2\n4\n5\n6\n7\n8\n",
        ),
        (
            "(sku,qty) IN (SELECT sku,qty FROM receipts WHERE qty=0)",
            "",
            "1\n2\n3\n4\n5\n6\n7\n8\n",
        ),
        (
            "(sku,qty) NOT IN (SELECT sku,qty FROM receipts WHERE qty=0)",
            "1\n2\n3\n4\n5\n6\n7\n8\n",
            "",
        ),
        (
            "(sku,qty) IN (SELECT sku,NULL FROM receipts)",
            "",
            "1\n2\n3\n4\n5\n6\n7\n8\n",
        ),
        (
            "(sku,qty) NOT IN (SELECT sku,NULL FROM receipts)",
            "3\n",
            "1\n2\n4\n5\n6\n7\n8\n",
        ),
        (
            "(sku,qty) IN (SELECT NULL,qty FROM receipts)",
            "",
            "1\n2\n3\n4\n5\n6\n7\n8\n",
        ),
        (
            "(sku,qty) NOT IN (SELECT NULL,qty FROM receipts)",
            "1\n",
            "2\n3\n4\n5\n6\n7\n8\n",
        ),
        (
            "(sku,qty) IN (SELECT sku,qty FROM receipts WHERE qty=t.qty)",
            "2\n6\n7\n8\n",
            "1\n3\n4\n5\n",
        ),
        (
            "sku IN (SELECT sku FROM receipts)",
            "1\n2\n5\n6\n7\n8\n",
            "3\n4\n",
        ),
        (
            "sku NOT IN (SELECT sku FROM receipts)",
            "3\n",
            "1\n2\n4\n5\n6\n7\n8\n",
        ),
    ] {
        let vfs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &vfs.fuse(),
            b"/db",
            pristine,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(vfs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                cwd: Some("/".into()),
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec(&format!(
                "sqlite3 /db 'SELECT id FROM t WHERE {predicate} ORDER BY id;'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, selected, "{predicate}");
        let result = shell
            .exec(&format!("sqlite3 /db 'DELETE FROM t WHERE {predicate};'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let persisted = shell
            .exec("sqlite3 /db 'SELECT id FROM t ORDER BY id;'")
            .unwrap();
        assert_eq!(persisted.exit_code, 0, "{}", persisted.stderr);
        assert_eq!(persisted.stdout, survivors, "{predicate}");
    }
}

#[test]
fn row_in_rejects_subqueries_with_the_wrong_column_count() {
    for predicate in [
        "(sku,qty) IN (SELECT sku FROM receipts)",
        "(sku,qty) NOT IN (SELECT sku FROM receipts WHERE qty=0)",
        "sku IN (SELECT sku,qty FROM receipts)",
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell.exec(&format!(
            "sqlite3 :memory: 'CREATE TABLE t(sku,qty); INSERT INTO t VALUES(1,2); CREATE TABLE receipts(sku,qty); SELECT * FROM t WHERE {predicate};'"
        )).unwrap();
        assert_ne!(result.exit_code, 0, "{predicate}: {}", result.stdout);
    }
}
