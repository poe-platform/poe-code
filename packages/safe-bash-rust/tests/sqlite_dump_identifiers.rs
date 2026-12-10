use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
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
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/source.db",
            &source,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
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
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/archive.sql",
                &Default::default(),
            ))
            .unwrap(),
        );
        assert_eq!(restored, b"7\nok\n", "{identifier}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/source.db",
                &Default::default()
            ))
            .unwrap(),
            source
        );
    }
}
