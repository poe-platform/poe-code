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
fn row_in_matches_sqlite_selection_and_persisted_deletion() {
    let pristine = sqlite(
        "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript('CREATE TABLE t(id INTEGER PRIMARY KEY, sku TEXT, qty INT); INSERT INTO t VALUES(1,\"A\",2),(2,\"A\",5),(3,\"B\",5),(4,NULL,5),(5,\"A\",NULL),(6,\"A|B\",7),(7,char(10),8),(8,\" A \",9); CREATE TABLE receipts(sku TEXT,qty INT); INSERT INTO receipts VALUES(\"A\",5),(\"A|B\",7),(char(10),8),(\" A \",9);')\nsys.stdout.buffer.write(c.serialize())",
        &[],
    );
    // Selected and surviving IDs recorded with Python SQLite 3.45.1.
    for (predicate, selected, survivors) in [
        (
            "(sku,qty) IN (SELECT sku,qty FROM receipts)",
            "2\n6\n7\n8\n",
            "1\n3\n4\n5\n",
        ),
        (
            "(sku,qty) NOT IN (SELECT sku,qty FROM receipts)",
            "1\n3\n",
            "2\n4\n5\n6\n7\n8\n",
        ),
        (
            "NOT ((sku,qty) IN (SELECT sku,qty FROM receipts))",
            "1\n3\n",
            "2\n4\n5\n6\n7\n8\n",
        ),
        (
            "(sku,qty) IN (SELECT sku,qty FROM receipts WHERE qty=0)",
            "",
            "1\n2\n3\n4\n5\n6\n7\n8\n",
        ),
        (
            "(sku,qty) NOT IN (SELECT sku,qty FROM receipts WHERE qty=0)",
            "1\n2\n3\n4\n5\n6\n7\n8\n",
            "",
        ),
        (
            "(sku,qty) IN (SELECT sku,NULL FROM receipts)",
            "",
            "1\n2\n3\n4\n5\n6\n7\n8\n",
        ),
        (
            "(sku,qty) NOT IN (SELECT sku,NULL FROM receipts)",
            "3\n",
            "1\n2\n4\n5\n6\n7\n8\n",
        ),
        (
            "(sku,qty) IN (SELECT NULL,qty FROM receipts)",
            "",
            "1\n2\n3\n4\n5\n6\n7\n8\n",
        ),
        (
            "(sku,qty) NOT IN (SELECT NULL,qty FROM receipts)",
            "1\n",
            "2\n3\n4\n5\n6\n7\n8\n",
        ),
        (
            "(sku,qty) IN (SELECT sku,qty FROM receipts WHERE qty=t.qty)",
            "2\n6\n7\n8\n",
            "1\n3\n4\n5\n",
        ),
        (
            "sku IN (SELECT sku FROM receipts)",
            "1\n2\n5\n6\n7\n8\n",
            "3\n4\n",
        ),
        (
            "sku NOT IN (SELECT sku FROM receipts)",
            "3\n",
            "1\n2\n4\n5\n6\n7\n8\n",
        ),
    ] {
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

#[test]
fn row_in_rejects_subqueries_with_the_wrong_column_count() {
    for predicate in [
        "(sku,qty) IN (SELECT sku FROM receipts)",
        "(sku,qty) NOT IN (SELECT sku FROM receipts WHERE qty=0)",
        "sku IN (SELECT sku,qty FROM receipts)",
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell.exec(&format!(
            "sqlite3 :memory: 'CREATE TABLE t(sku,qty); INSERT INTO t VALUES(1,2); CREATE TABLE receipts(sku,qty); SELECT * FROM t WHERE {predicate};'"
        )).unwrap();
        assert_ne!(result.exit_code, 0, "{predicate}: {}", result.stdout);
    }
}
