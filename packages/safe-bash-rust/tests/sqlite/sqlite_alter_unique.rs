use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::Arc;

fn python(script: &str, input: &[u8]) -> Vec<u8> {
    let mut child = Command::new("python3")
        .args(["-c", script])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    output.stdout
}

#[test]
fn alter_preserves_unique_constraints_in_independent_sqlite() {
    for (definition, index) in [
        ("code INT UNIQUE, spare TEXT", ""),
        ("code INT UNIQUE ON CONFLICT IGNORE, spare TEXT", ""),
        ("code INT, spare TEXT, UNIQUE(code)", ""),
        (
            "code INT, spare TEXT",
            "CREATE UNIQUE INDEX code ON invoice(code);",
        ),
        (
            "code INT, spare TEXT",
            "CREATE UNIQUE INDEX code ON invoice(abs(code)) WHERE code > 0;",
        ),
    ] {
        for (migration, column) in [
            ("ALTER TABLE invoice RENAME COLUMN code TO number", "number"),
            ("ALTER TABLE invoice DROP COLUMN spare", "code"),
        ] {
            let pristine = python(
                &format!(
                    "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript('CREATE TABLE invoice({definition});{index}INSERT INTO invoice(code) VALUES(70);')\nsys.stdout.buffer.write(c.serialize())"
                ),
                &[],
            );
            let vfs = Arc::new(MemoryVfs::new());
            run_fuse_future(write_fuse_file(
                &vfs.fuse(),
                b"/ledger.db",
                &pristine,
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
                "{definition}: {migration}: {}",
                result.stderr
            );
            assert_eq!(result.stdout, "1\n", "{definition}: {migration}");
            python(
                &format!(
                    "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\nassert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]\nc.execute('INSERT OR IGNORE INTO invoice({column}) VALUES(70)')\nassert c.execute('SELECT count(*) FROM invoice').fetchone()==(1,)\n"
                ),
                &run_fuse_future(read_fuse_file(
                    &vfs.fuse(),
                    b"/ledger.db",
                    &Default::default(),
                ))
                .unwrap(),
            );
            let result = shell.exec(&format!("sqlite3 /ledger.db 'INSERT OR IGNORE INTO invoice({column}) VALUES(70); SELECT count(*) FROM invoice;'")).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(result.stdout, "1\n");
        }
    }
}
