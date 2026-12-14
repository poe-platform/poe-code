use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn between_null_matches_sqlite_selection_and_persisted_deletion() {
    let pristine = include_bytes!("../fixtures/sqlite-between-null.db");
    // Input database and selected/surviving IDs recorded with Python SQLite 3.45.1.
    for (predicate, selected, survivors) in [
        ("fee NOT BETWEEN 2 AND 8", "2\n4\n", "1\n3\n"),
        ("fee BETWEEN 2 AND 8", "3\n", "1\n2\n4\n"),
        ("fee NOT BETWEEN NULL AND 8", "4\n", "1\n2\n3\n"),
        ("fee BETWEEN NULL AND 8", "", "1\n2\n3\n4\n"),
        ("fee NOT BETWEEN 2 AND NULL", "2\n", "1\n3\n4\n"),
        ("fee BETWEEN 2 AND NULL", "", "1\n2\n3\n4\n"),
        ("fee NOT BETWEEN NULL AND NULL", "", "1\n2\n3\n4\n"),
        ("fee BETWEEN NULL AND NULL", "", "1\n2\n3\n4\n"),
        ("NOT (fee BETWEEN 2 AND 8)", "2\n4\n", "1\n3\n"),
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
