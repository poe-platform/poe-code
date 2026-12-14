use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn case_predicate_matches_sqlite_selection_and_persisted_deletion() {
    let pristine = include_bytes!("../fixtures/sqlite-case-predicate.db");
    // Input database and selected/surviving IDs recorded with Python SQLite 3.45.1.
    for (predicate, selected, survivors) in [
        (
            "CASE WHEN adjustment IS NULL THEN 1 WHEN qty<9 THEN 1 ELSE 0 END",
            "1\n3\n",
            "2\n",
        ),
        (
            "CASE WHEN adjustment IS NULL THEN -2 WHEN qty<9 THEN 0.5 ELSE 0 END",
            "1\n3\n",
            "2\n",
        ),
        (
            "CASE WHEN adjustment IS NULL THEN 1 WHEN qty<9 THEN 1 END",
            "1\n3\n",
            "2\n",
        ),
        (
            "NOT (CASE WHEN adjustment IS NULL THEN 1 WHEN qty<9 THEN 1 END)",
            "",
            "1\n2\n3\n",
        ),
        (
            "CASE WHEN adjustment IS NULL OR qty<9 THEN 1 ELSE 0 END",
            "1\n3\n",
            "2\n",
        ),
        (
            "CASE WHEN adjustment IS NOT NULL AND qty<9 THEN 1 ELSE 0 END",
            "3\n",
            "1\n2\n",
        ),
        (
            "CASE id WHEN 1 THEN 1 WHEN 3 THEN 1 ELSE 0 END",
            "1\n3\n",
            "2\n",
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
