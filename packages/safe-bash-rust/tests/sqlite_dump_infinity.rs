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
fn dump_restores_infinite_real_values() {
    let source = python(
        r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.executescript('''
CREATE TABLE readings(v REAL, label TEXT);
INSERT INTO readings VALUES(1e999,'inf'),(-1e999,'-inf'),(12.5,'12.5'),(NULL,'NULL');
''')
sys.stdout.buffer.write(c.serialize())
"#,
        &[],
    );
    let vfs = Arc::new(MemoryVfs::new());
    vfs.write_file("/source.db", &source).unwrap();
    let mut shell = Shell::new(
        vfs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            cwd: Some("/".into()),
            ..ShellOptions::default()
        },
    );
    let dump = shell.exec("sqlite3 /source.db .dump").unwrap();
    assert_eq!(dump.exit_code, 0, "{}", dump.stderr);
    python(
        r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.executescript(sys.stdin.read())
assert c.execute('SELECT typeof(v),v,label FROM readings ORDER BY rowid').fetchall() == [
    ('real',float('inf'),'inf'), ('real',float('-inf'),'-inf'),
    ('real',12.5,'12.5'), ('null',None,'NULL')
]
assert c.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
"#,
        dump.stdout.as_bytes(),
    );
}
