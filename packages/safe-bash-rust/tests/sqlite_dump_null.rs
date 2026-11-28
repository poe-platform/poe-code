use safe_bash_rust::{BackendMode, MemoryVfs, SafeBashFs, Shell, ShellOptions};
use std::collections::BTreeMap;
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::Arc;

fn sqlite(script: &str, input: &[u8]) -> Vec<u8> {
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
fn sqlite_dump_null_restores_in_system_sqlite() {
    for (paid, expected) in [("NULL", "1|1\nok\n"), ("0", "1|0\nok\n")] {
        let source = sqlite(
            "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(sys.stdin.read())\nsys.stdout.buffer.write(c.serialize())",
            format!("CREATE TABLE invoices(id INTEGER,paid INTEGER); INSERT INTO invoices VALUES(1,{paid});").as_bytes(),
        );
        let fs = Arc::new(MemoryVfs::new());
        fs.write_file("/db", &source).unwrap();
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                cwd: Some("/".into()),
                env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
            },
        );
        let dump = shell.exec("sqlite3 db .dump > dump.sql").unwrap();
        assert_eq!(dump.exit_code, 0, "{}", dump.stderr);
        assert_eq!(dump.stderr, "");
        let restored = sqlite(
            "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(sys.stdin.read())\nprint('|'.join(map(str,c.execute('SELECT count(*),sum(paid IS NULL) FROM invoices').fetchone())))\nprint(c.execute('PRAGMA integrity_check').fetchone()[0])",
            &fs.read_file("/dump.sql").unwrap(),
        );
        assert_eq!(String::from_utf8(restored).unwrap(), expected, "{paid}");
        assert_eq!(fs.read_file("/db").unwrap(), source);
    }
}

#[test]
fn sqlite_dump_keeps_null_distinct_from_text_numbers_and_blobs() {
    let mut shell = Shell::new(Arc::new(MemoryVfs::new()), ShellOptions::default());
    let dump = shell.exec(
        "sqlite3 :memory: <<'SQL'\nCREATE TABLE t(n,zero,empty,word,quoted,blob);\nINSERT INTO t VALUES(NULL,0,'','NULL','it''s',X'00FF');\n.dump\nSQL",
    ).unwrap();
    assert_eq!(dump.exit_code, 0, "{}", dump.stderr);
    assert_eq!(dump.stderr, "");
    assert!(!dump.stdout.contains('\0'));
    sqlite(
        "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(sys.stdin.read())\nassert c.execute('SELECT * FROM t').fetchall()==[(None,0,'','NULL',\"it's\",bytes([0,255]))]\nassert c.execute('PRAGMA integrity_check').fetchone()==('ok',)",
        dump.stdout.as_bytes(),
    );
}

#[test]
fn sqlite_dump_quoted_table_names_restore_in_system_sqlite() {
    for identifier in [
        r#""May invoices""#,
        r#""select""#,
        r#""May ""invoices""""#,
        r#""invoices""#,
    ] {
        let source = sqlite(
            "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(sys.stdin.read())\nsys.stdout.buffer.write(c.serialize())",
            format!("CREATE TABLE {identifier}(id INTEGER); INSERT INTO {identifier} VALUES(7);")
                .as_bytes(),
        );
        let fs = Arc::new(MemoryVfs::new());
        fs.write_file("/source.db", &source).unwrap();
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                cwd: Some("/".into()),
                env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
            },
        );
        let dump = shell.exec("sqlite3 source.db .dump > archive.sql").unwrap();
        assert_eq!(dump.exit_code, 0, "{identifier}: {}", dump.stderr);
        assert_eq!(dump.stderr, "");
        assert!(!dump.used_typescript_bridge);
        let restored = sqlite(
            &format!(
                "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(sys.stdin.read())\nprint(c.execute('SELECT id FROM {identifier}').fetchone()[0])\nprint(c.execute('PRAGMA integrity_check').fetchone()[0])"
            ),
            &fs.read_file("/archive.sql").unwrap(),
        );
        assert_eq!(restored, b"7\nok\n", "{identifier}");
        assert_eq!(fs.read_file("/source.db").unwrap(), source);
    }
}
