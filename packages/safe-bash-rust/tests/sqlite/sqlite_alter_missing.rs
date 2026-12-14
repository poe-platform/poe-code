use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

fn assert_failed_migration(alter: &str, diagnostic: &str) {
    let fixture = include_bytes!("../fixtures/sqlite-alter-missing.db");
    for (begin, commit) in [
        ("BEGIN", "COMMIT"),
        ("SAVEPOINT migration", "RELEASE migration"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            fixture,
            &Default::default(),
        ))
        .unwrap();
        let schema = shell.exec("sqlite3 /ledger.db .schema").unwrap().stdout;
        let result = shell
            .exec(&format!(
                "sqlite3 /ledger.db '{begin}; DELETE FROM ledger; {alter}; {commit}; SELECT 99;'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{alter}: {result:?}");
        assert_eq!(result.stdout, "", "statements after {alter} must not run");
        assert!(result.stderr.contains(diagnostic), "{alter}: {result:?}");
        assert!(!result.used_typescript_bridge);
        let reopened = shell
            .exec("sqlite3 /ledger.db 'SELECT id FROM ledger;'")
            .unwrap();
        assert_eq!(reopened.exit_code, 0, "{reopened:?}");
        assert_eq!(reopened.stdout, "7\n");
        assert_eq!(
            shell.exec("sqlite3 /ledger.db .schema").unwrap().stdout,
            schema
        );
    }
}

#[test]
fn missing_drop_column_rolls_back_migration() {
    for alter in [
        "ALTER TABLE ledger DROP COLUMN retired",
        "ALTER TABLE LEDGER DROP retired",
    ] {
        assert_failed_migration(alter, "no such column: \"retired\"");
    }
}

#[test]
fn missing_rename_column_rolls_back_migration() {
    assert_failed_migration(
        "ALTER TABLE ledger RENAME COLUMN retired TO archived",
        "no such column: \"retired\"",
    );
}

#[test]
fn missing_alter_table_rolls_back_migration() {
    for alter in [
        "ALTER TABLE missing DROP COLUMN retired",
        "ALTER TABLE missing RENAME COLUMN retired TO archived",
        "ALTER TABLE missing RENAME TO archived",
        "ALTER TABLE missing ADD COLUMN retired INTEGER",
    ] {
        assert_failed_migration(alter, "no such table: missing");
    }
}
