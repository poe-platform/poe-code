use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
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
fn row_comparison_matches_sqlite_selection_and_persisted_deletion() {
    let pristine = sqlite(
        "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript('CREATE TABLE t(id INTEGER PRIMARY KEY, qty INT, fee INT); INSERT INTO t VALUES(1,6,9),(2,7,2),(3,7,3),(4,8,1),(5,7,NULL),(6,NULL,3);')\nsys.stdout.buffer.write(c.serialize())",
        &[],
    );
    for predicate in [
        "(qty,fee) >= (7,3)",
        "(qty,fee) > (7,3)",
        "(qty,fee) < (7,3)",
        "(qty,fee) <= (7,3)",
        "(qty,fee) = (7,3)",
        "(qty,fee) != (7,3)",
        "(qty,fee) <> (7,3)",
        "(qty,fee) >= (7,NULL)",
        "(qty,fee) = (NULL,2)",
        "(qty,fee) != (NULL,2)",
        "(qty,fee,id) >= (7,3,3)",
        "((qty,fee)) >= ((7,3))",
    ] {
        let reference = sqlite(
            &format!(
                "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\nprint(''.join(str(r[0])+'\\n' for r in c.execute('SELECT id FROM t WHERE {predicate} ORDER BY id')),end='')\nprint('--')\nc.execute('DELETE FROM t WHERE {predicate}')\nprint(''.join(str(r[0])+'\\n' for r in c.execute('SELECT id FROM t ORDER BY id')),end='')"
            ),
            &pristine,
        );
        let reference = String::from_utf8(reference).unwrap();
        let (selected, survivors) = reference.split_once("--\n").unwrap();
        let vfs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &vfs.fuse(),
            b"/db",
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
        let result = shell
            .exec(&format!(
                "sqlite3 /db 'SELECT id FROM t WHERE {predicate} ORDER BY id;'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, selected, "{predicate}");
        let result = shell
            .exec(&format!("sqlite3 /db 'DELETE FROM t WHERE {predicate};'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let persisted = sqlite(
            "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\nprint(''.join(str(r[0])+'\\n' for r in c.execute('SELECT id FROM t ORDER BY id')),end='')\nassert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]",
            &run_fuse_future(read_fuse_file(&vfs.fuse(), b"/db", &Default::default())).unwrap(),
        );
        assert_eq!(
            String::from_utf8(persisted).unwrap(),
            survivors,
            "{predicate}"
        );
    }
}
