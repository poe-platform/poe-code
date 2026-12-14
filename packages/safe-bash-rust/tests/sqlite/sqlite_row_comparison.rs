use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn row_comparison_matches_sqlite_selection_and_persisted_deletion() {
    let pristine = include_bytes!("../fixtures/sqlite-row-comparison.db");
    // Input database and selected/surviving IDs recorded with Python SQLite 3.45.1.
    for (predicate, selected, survivors) in [
        ("(qty,fee) >= (7,3)", "3\n4\n", "1\n2\n5\n6\n"),
        ("(qty,fee) > (7,3)", "4\n", "1\n2\n3\n5\n6\n"),
        ("(qty,fee) < (7,3)", "1\n2\n", "3\n4\n5\n6\n"),
        ("(qty,fee) <= (7,3)", "1\n2\n3\n", "4\n5\n6\n"),
        ("(qty,fee) = (7,3)", "3\n", "1\n2\n4\n5\n6\n"),
        ("(qty,fee) != (7,3)", "1\n2\n4\n", "3\n5\n6\n"),
        ("(qty,fee) <> (7,3)", "1\n2\n4\n", "3\n5\n6\n"),
        ("(qty,fee) >= (7,NULL)", "4\n", "1\n2\n3\n5\n6\n"),
        ("(qty,fee) = (NULL,2)", "", "1\n2\n3\n4\n5\n6\n"),
        ("(qty,fee) != (NULL,2)", "1\n3\n4\n6\n", "2\n5\n"),
        ("(qty,fee,id) >= (7,3,3)", "3\n4\n", "1\n2\n5\n6\n"),
        ("((qty,fee)) >= ((7,3))", "3\n4\n", "1\n2\n5\n6\n"),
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
