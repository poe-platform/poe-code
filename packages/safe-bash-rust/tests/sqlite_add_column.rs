use safe_bash_rust::{BackendMode, MemoryVfs, SafeBashFs, Shell, ShellOptions};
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
fn added_quoted_column_survives_independent_sqlite_readback() {
    let pristine = python(
        "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript('CREATE TABLE invoice(id INTEGER); INSERT INTO invoice VALUES(1);')\nsys.stdout.buffer.write(c.serialize())",
        b"",
    );
    for identifier in [
        "\"tax amount\"",
        "`tax amount`",
        "[tax amount]",
        "'tax amount'",
    ] {
        for keyword in ["COLUMN ", ""] {
            let fs = Arc::new(MemoryVfs::new());
            fs.write_file("/ledger.db", &pristine).unwrap();
            let mut shell = Shell::new(
                fs.clone(),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    cwd: Some("/".into()),
                    env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                },
            );
            let result = shell.exec(&format!(
                "sqlite3 ledger.db <<'SQL'\nALTER TABLE invoice ADD {keyword}{identifier} INT DEFAULT 7;\nSQL"
            )).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stderr, "");
            assert_eq!(
                python(
                    "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\nassert [r[1] for r in c.execute('PRAGMA table_info(invoice)')]==['id','tax amount']\nc.execute('INSERT INTO invoice(id,\"tax amount\") VALUES(2,17)')\nassert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]\nprint(c.execute('SELECT id,\"tax amount\" FROM invoice ORDER BY id').fetchall())",
                    &fs.read_file("/ledger.db").unwrap(),
                ),
                b"[(1, 7), (2, 17)]\n",
                "{identifier} {keyword}"
            );
        }
    }
}
