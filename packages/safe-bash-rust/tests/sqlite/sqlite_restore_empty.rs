use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn restoring_empty_database_replaces_schema_and_metadata() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/empty.db",
        b"",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            cwd: Some("/".into()),
            ..ShellOptions::default()
        },
    );
    let setup = shell.exec("sqlite3 /db 'CREATE TABLE queued(id INTEGER); INSERT INTO queued VALUES(7); CREATE VIEW pending AS SELECT * FROM queued; CREATE INDEX queued_id ON queued(id); CREATE TRIGGER enqueue AFTER INSERT ON queued BEGIN SELECT 1; END; PRAGMA user_version=42; PRAGMA application_id=123;'").unwrap();
    assert_eq!(setup.exit_code, 0, "{}", setup.stderr);
    let query = "SELECT count(*) FROM sqlite_schema; PRAGMA user_version; PRAGMA application_id; PRAGMA integrity_check;";
    let restored = shell
        .exec(&format!("sqlite3 /db '.restore /empty.db\n{query}'"))
        .unwrap();
    assert_eq!(restored.exit_code, 0, "{}", restored.stderr);
    assert_eq!(restored.stdout, "0\n0\n0\nok\n");
    let reopened = shell.exec(&format!("sqlite3 /db '{query}'")).unwrap();
    assert_eq!(reopened.exit_code, 0, "{}", reopened.stderr);
    assert_eq!(reopened.stdout, "0\n0\n0\nok\n");
}
