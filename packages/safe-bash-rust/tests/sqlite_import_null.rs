use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn sqlite_import_pads_missing_fields_with_null_and_preserves_empty_text() {
    let fixture = Command::new("python3")
        .args([
            "-c",
            "import sqlite3,sys; db=sqlite3.connect(':memory:'); db.execute('CREATE TABLE postings(code TEXT,amount TEXT,note TEXT)'); sys.stdout.buffer.write(db.serialize())",
        ])
        .output()
        .unwrap();
    assert!(fixture.status.success());

    for existing in [true, false] {
        let (mut shell, fs) = Shell::with_memory_fs();
        if existing {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/ledger.db",
                &fixture.stdout,
                &Default::default(),
            ))
            .unwrap();
        }
        let header = if existing { "" } else { "code,amount,note\n" };
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/entries.csv",
            format!("{header}A\nB,\nC,\"\",\nD,25,reported\n").as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let imported = shell
            .exec("sqlite3 /ledger.db '.import --csv /entries.csv postings'")
            .unwrap();
        assert_eq!(imported.exit_code, 0, "{imported:?}");
        assert!(!imported.used_typescript_bridge);

        // Check the saved database with SQLite independently of the shell's SQL evaluator.
        let mut reader = Command::new("python3")
            .args([
                "-c",
                r#"
import sqlite3, sys
db = sqlite3.connect(':memory:')
db.deserialize(sys.stdin.buffer.read())
rows = db.execute('SELECT code, amount, note FROM postings ORDER BY code').fetchall()
assert rows == [('A', None, None), ('B', '', None), ('C', '', ''), ('D', '25', 'reported')], rows
report = db.execute('SELECT code, amount IS NULL, count(amount) FROM postings GROUP BY code ORDER BY code').fetchall()
assert report == [('A', 1, 0), ('B', 0, 1), ('C', 0, 1), ('D', 0, 1)], report
assert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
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
            "existing={existing}: {}",
            String::from_utf8_lossy(&checked.stderr)
        );

        let report = shell
            .exec("sqlite3 /ledger.db 'SELECT code,count(amount) FROM postings GROUP BY code ORDER BY code;'")
            .unwrap();
        assert_eq!(report.exit_code, 0, "{report:?}");
        assert_eq!(report.stdout, "A|0\nB|1\nC|1\nD|1\n");
        assert_eq!(report.stderr, "");
    }
}
