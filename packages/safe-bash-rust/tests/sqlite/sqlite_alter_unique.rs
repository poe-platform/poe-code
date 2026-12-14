use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn alter_preserves_unique_constraints_after_reopening() {
    for (case, pristine) in [
        (
            "inline UNIQUE",
            include_bytes!("../fixtures/sqlite-alter-unique-inline.db"),
        ),
        (
            "UNIQUE ON CONFLICT IGNORE",
            include_bytes!("../fixtures/sqlite-alter-unique-ignore.db"),
        ),
        (
            "table UNIQUE",
            include_bytes!("../fixtures/sqlite-alter-unique-table.db"),
        ),
        (
            "unique index",
            include_bytes!("../fixtures/sqlite-alter-unique-index.db"),
        ),
        (
            "partial expression index",
            include_bytes!("../fixtures/sqlite-alter-unique-partial-expression.db"),
        ),
    ] {
        for (migration, column) in [
            ("ALTER TABLE invoice RENAME COLUMN code TO number", "number"),
            ("ALTER TABLE invoice DROP COLUMN spare", "code"),
        ] {
            let vfs = Arc::new(MemoryVfs::new());
            run_fuse_future(write_fuse_file(
                &vfs.fuse(),
                b"/ledger.db",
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
            let result = shell.exec(&format!("sqlite3 /ledger.db '{migration}; INSERT OR IGNORE INTO invoice({column}) VALUES(70); SELECT count(*) FROM invoice;'")).unwrap();
            assert_eq!(
                result.exit_code, 0,
                "{case}: {migration}: {}",
                result.stderr
            );
            assert_eq!(result.stdout, "1\n", "{case}: {migration}");
            let result = shell.exec(&format!("sqlite3 /ledger.db 'INSERT OR IGNORE INTO invoice({column}) VALUES(70); SELECT count(*) FROM invoice;'")).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(result.stdout, "1\n");
        }
    }
}
