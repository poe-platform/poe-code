use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use std::io::Write;
use std::process::{Command, Stdio};

fn assert_failed_migration(alter: &str, diagnostic: &str) {
    let fixture = Command::new("python3")
        .args([
            "-c",
            r#"
import sqlite3, sys
db = sqlite3.connect(':memory:')
db.executescript('CREATE TABLE ledger(id INTEGER); INSERT INTO ledger VALUES(7);')
sys.stdout.buffer.write(db.serialize())
"#,
        ])
        .output()
        .unwrap();
    assert!(
        fixture.status.success(),
        "{}",
        String::from_utf8_lossy(&fixture.stderr)
    );
    for (begin, commit) in [
        ("BEGIN", "COMMIT"),
        ("SAVEPOINT migration", "RELEASE migration"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            &fixture.stdout,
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

        let mut reader = Command::new("python3")
            .args([
                "-c",
                r#"
import sqlite3, sys
db = sqlite3.connect(':memory:')
db.deserialize(sys.stdin.buffer.read())
assert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
assert db.execute('SELECT id FROM ledger').fetchall() == [(7,)]
"#,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        reader
            .stdin
            .take()
            .unwrap()
            .write_all(
                &run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/ledger.db",
                    &Default::default(),
                ))
                .unwrap(),
            )
            .unwrap();
        let checked = reader.wait_with_output().unwrap();
        assert!(
            checked.status.success(),
            "{}",
            String::from_utf8_lossy(&checked.stderr)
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
