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
fn unrelated_write_preserves_explicit_index_for_independent_sqlite_reader() {
    let pristine = python(
        "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(\"CREATE TABLE t(id INTEGER PRIMARY KEY,tag TEXT); CREATE INDEX idx ON t(tag); INSERT INTO t VALUES(1,'red'),(2,'blue'),(3,'red');\")\nsys.stdout.buffer.write(c.serialize())",
        &[],
    );
    let vfs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &vfs.fuse(),
        b"/records.db",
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
    let result = shell.exec("sqlite3 /records.db 'CREATE TABLE separate(note TEXT); INSERT INTO separate VALUES(7);'").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let bytes = run_fuse_future(read_fuse_file(
        &vfs.fuse(),
        b"/records.db",
        &Default::default(),
    ))
    .unwrap();
    python(
        "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\nassert c.execute(\"SELECT id FROM t INDEXED BY idx WHERE tag='red' ORDER BY id\").fetchall()==[(1,),(3,)]\nassert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]",
        &bytes,
    );
}

#[test]
fn unrelated_write_preserves_index_on_column_with_spaces() {
    let pristine = python(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.executescript('''
CREATE TABLE t(id INTEGER PRIMARY KEY,"region name" TEXT);
CREATE INDEX ix ON t("region name");
INSERT INTO t VALUES(1,'Boston'),(2,'Austin');
''')
sys.stdout.buffer.write(c.serialize())
"#,
        &[],
    );
    let check = r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('SELECT id FROM t INDEXED BY ix WHERE "region name"=\'Boston\'').fetchall()==[(1,)]
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
"#;
    python(check, &pristine);
    let vfs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &vfs.fuse(),
        b"/records.db",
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
    let result = shell.exec("sqlite3 /records.db 'CREATE TABLE unrelated(note TEXT); INSERT INTO unrelated VALUES(1);'").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    python(
        check,
        &run_fuse_future(read_fuse_file(
            &vfs.fuse(),
            b"/records.db",
            &Default::default(),
        ))
        .unwrap(),
    );
}

#[test]
fn index_pages_preserve_order_overflow_and_changes_after_reopening() {
    let pristine = python(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.executescript('''
CREATE TABLE t(id INTEGER PRIMARY KEY, tag TEXT COLLATE NOCASE, n, data BLOB);
CREATE INDEX tags ON t(tag DESC, n);
CREATE UNIQUE INDEX ids ON t(id DESC);
CREATE INDEX partial ON t(lower(tag)) WHERE id > 4;
CREATE INDEX blobs ON t(data);
CREATE INDEX numbers ON t(n);
CREATE TABLE empty(value TEXT);
CREATE INDEX empty_index ON empty(value);
''')
c.executemany('INSERT INTO t VALUES(?,?,?,?)', [(i*3, ('Red' if i%2 else 'blue')+str(i%30), i%9, bytes([i%256])) for i in range(1,1201)])
c.execute('INSERT INTO t VALUES(?,?,?,?)',(-7,'z'*10000,None,b'\x00'*8000))
c.execute('INSERT INTO t VALUES(?,?,?,?)',(9000,None,'3',b''))
c.commit()
sys.stdout.buffer.write(c.serialize())
"#,
        &[],
    );
    let vfs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &vfs.fuse(),
        b"/records.db",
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
    for sql in [
        "CREATE TABLE separate(note TEXT)",
        "UPDATE t SET tag='changed',n=6 WHERE id=3; DELETE FROM t WHERE id=6; INSERT INTO t VALUES(9999,'NEW',7,x'ff')",
    ] {
        let result = shell
            .exec(&format!("sqlite3 /records.db <<'SQL'\n{sql};\nSQL"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stderr, "");
    }
    python(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
check=c.execute('PRAGMA integrity_check').fetchall()
assert check==[('ok',)], check
for index,where,order in [('tags','1','tag DESC,n,id'),('ids','1','id DESC'),('partial','id>4','lower(tag),id'),('blobs','1','data,id'),('numbers','1','n,id')]:
    indexed=c.execute(f'SELECT id FROM t INDEXED BY {index} WHERE {where} ORDER BY {order}').fetchall()
    scanned=c.execute(f'SELECT id FROM t NOT INDEXED WHERE {where} ORDER BY {order}').fetchall()
    assert indexed==scanned, index
assert c.execute("SELECT id FROM t INDEXED BY tags WHERE tag='CHANGED'").fetchall()==[(3,)]
assert c.execute('SELECT * FROM empty INDEXED BY empty_index').fetchall()==[]
"#,
        &run_fuse_future(read_fuse_file(
            &vfs.fuse(),
            b"/records.db",
            &Default::default(),
        ))
        .unwrap(),
    );
}

#[test]
fn newly_created_indexes_are_readable_by_sqlite() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /records.db <<'SQL'\nCREATE TABLE t(tag TEXT,n); INSERT INTO t VALUES('red',1),('blue',2),('red',3); CREATE INDEX idx ON t(tag,n DESC); CREATE UNIQUE INDEX nums ON t(n);\nSQL").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    python(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute("SELECT rowid FROM t INDEXED BY idx WHERE tag='red' ORDER BY n DESC").fetchall()==[(3,),(1,)]
assert c.execute('SELECT n FROM t INDEXED BY nums ORDER BY n').fetchall()==[(1,),(2,),(3,)]
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
"#,
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/records.db",
            &Default::default(),
        ))
        .unwrap(),
    );
}

#[test]
fn unrelated_write_preserves_implicit_primary_key_index() {
    let pristine = python(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.executescript("CREATE TABLE t(k TEXT PRIMARY KEY,n); INSERT INTO t VALUES('a',1),('b',2);")
sys.stdout.buffer.write(c.serialize())
"#,
        &[],
    );
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/records.db",
        &pristine,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("sqlite3 /records.db 'CREATE TABLE separate(note TEXT); INSERT INTO separate VALUES(7);'").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    python(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute("SELECT n FROM t NOT INDEXED WHERE k='b'").fetchall()==[(2,)]
assert c.execute("SELECT n FROM t WHERE k='b'").fetchall()==[(2,)]
assert c.execute("SELECT n FROM t INDEXED BY sqlite_autoindex_t_1 WHERE k='b'").fetchall()==[(2,)]
assert c.execute("SELECT sql FROM sqlite_schema WHERE name='sqlite_autoindex_t_1'").fetchall()==[(None,)]
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
"#,
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/records.db",
            &Default::default(),
        ))
        .unwrap(),
    );
}

#[test]
fn implicit_indexes_preserve_constraint_order_sorting_and_reopened_changes() {
    for definition in [
        "k TEXT PRIMARY KEY DESC, n INTEGER, v TEXT UNIQUE",
        "k TEXT COLLATE NOCASE, n INTEGER, v TEXT UNIQUE, CONSTRAINT pk PRIMARY KEY(k DESC,n)",
        "k TEXT UNIQUE PRIMARY KEY, n INTEGER, v TEXT UNIQUE",
        "k TEXT PRIMARY KEY DESC UNIQUE, n INTEGER, v TEXT UNIQUE",
        "k TEXT UNIQUE, n INTEGER, v TEXT, PRIMARY KEY(k DESC)",
        "k TEXT COLLATE NOCASE UNIQUE, n INTEGER, v TEXT, PRIMARY KEY(k COLLATE BINARY DESC)",
        "k TEXT UNIQUE, n INTEGER PRIMARY KEY, v TEXT UNIQUE",
        "k TEXT UNIQUE, n INTEGER PRIMARY KEY DESC, v TEXT UNIQUE",
    ] {
        let setup = format!(
            "CREATE TABLE t({definition}); INSERT INTO t(k,n,v) VALUES('beta',2,'v2'),('Alpha',1,'v1'),(NULL,3,NULL);"
        );
        for imported in [true, false] {
            let (mut shell, fs) = Shell::with_memory_fs();
            if imported {
                let pristine = python(
                    "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(sys.stdin.read())\nsys.stdout.buffer.write(c.serialize())",
                    setup.as_bytes(),
                );
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/records.db",
                    &pristine,
                    &Default::default(),
                ))
                .unwrap();
            } else {
                let result = shell
                    .exec(&format!("sqlite3 /records.db <<'SQL'\n{setup}\nSQL"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{definition}: {}", result.stderr);
            }
            for change in [
                "CREATE TABLE separate(note TEXT); INSERT INTO separate VALUES(7);",
                "UPDATE t SET k='changed',v='new' WHERE n=2; DELETE FROM t WHERE n=1; INSERT INTO t(k,n,v) VALUES('last',4,'v4');",
            ] {
                let result = shell
                    .exec(&format!("sqlite3 /records.db <<'SQL'\n{change}\nSQL"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{definition}: {}", result.stderr);
                python(
                    r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
check=c.execute('PRAGMA integrity_check').fetchall()
assert check==[('ok',)], check
for _,name,unique,origin,partial in c.execute('PRAGMA index_list(t)').fetchall():
    assert unique==1 and origin in ('pk','u') and partial==0
    scanned=c.execute('SELECT rowid,k,n,v FROM t NOT INDEXED ORDER BY rowid').fetchall()
    indexed=c.execute(f'SELECT rowid,k,n,v FROM t INDEXED BY {name} ORDER BY rowid').fetchall()
    assert scanned==indexed, (name,scanned,indexed)
    assert c.execute('SELECT sql FROM sqlite_schema WHERE name=?',(name,)).fetchall()==[(None,)]
"#,
                    &run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/records.db",
                        &Default::default(),
                    ))
                    .unwrap(),
                );
            }
        }
    }
}

#[test]
fn without_rowid_implicit_indexes_keep_primary_key_numbering() {
    for definition in [
        "k TEXT PRIMARY KEY, n INTEGER UNIQUE, v TEXT",
        "k TEXT UNIQUE, n INTEGER PRIMARY KEY, v TEXT UNIQUE",
        "k TEXT UNIQUE PRIMARY KEY, n INTEGER, v TEXT UNIQUE",
        "k TEXT UNIQUE, n INTEGER PRIMARY KEY UNIQUE, v TEXT UNIQUE",
        "k TEXT UNIQUE, n INTEGER PRIMARY KEY DESC, v TEXT UNIQUE",
    ] {
        let pristine = python(
            "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(sys.stdin.read())\nsys.stdout.buffer.write(c.serialize())",
            format!("CREATE TABLE t({definition}) WITHOUT ROWID; INSERT INTO t VALUES('b',2,'two'),('a',1,'one');").as_bytes(),
        );
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/records.db",
            &pristine,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("sqlite3 /records.db 'CREATE TABLE separate(note);'")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{definition}: {}", result.stderr);
        python(
            r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
rows=c.execute('SELECT k,n,v FROM t ORDER BY n').fetchall()
assert rows==[('a',1,'one'),('b',2,'two')], rows
check=c.execute('PRAGMA integrity_check').fetchall()
assert check==[('ok',)], check
for _,name,_,origin,_ in c.execute('PRAGMA index_list(t)').fetchall():
    schema=c.execute('SELECT sql FROM sqlite_schema WHERE name=?',(name,)).fetchall()
    assert schema==([] if origin=='pk' else [(None,)]), (name,schema)
    assert c.execute(f'SELECT k,n,v FROM t INDEXED BY {name} ORDER BY n').fetchall()==[('a',1,'one'),('b',2,'two')]
"#,
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/records.db",
                &Default::default(),
            ))
            .unwrap(),
        );
    }
}

#[test]
fn unrelated_write_preserves_rtrim_index_matches_and_rowid_ties() {
    let pristine = python(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.executescript("CREATE TABLE s(id INTEGER PRIMARY KEY,k TEXT); INSERT INTO s VALUES(1,'x '),(2,'x'||char(9)),(3,'x'); CREATE INDEX idx ON s(k COLLATE RTRIM);")
sys.stdout.buffer.write(c.serialize())
"#,
        &[],
    );
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/records.db",
        &pristine,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("sqlite3 /records.db 'CREATE TABLE separate(note TEXT);'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    python(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
rows=c.execute("SELECT id FROM s INDEXED BY idx WHERE k='x' COLLATE RTRIM ORDER BY id").fetchall()
assert rows==[(1,),(3,)], rows
check=c.execute('PRAGMA integrity_check').fetchall()
assert check==[('ok',)], check
"#,
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/records.db",
            &Default::default(),
        ))
        .unwrap(),
    );
}

#[test]
fn rtrim_index_pages_preserve_inherited_overridden_and_composite_collations() {
    let setup = r#"
CREATE TABLE t(id INTEGER PRIMARY KEY, k TEXT COLLATE RTRIM, n INTEGER);
INSERT INTO t VALUES(1,'x ',2),(2,'x'||char(9),1),(3,'x',3),(4,'x  ',1),(5,'X',0),(6,'x'||char(160),0),(7,NULL,0);
CREATE INDEX inherited ON t(k);
CREATE INDEX descending ON t(k COLLATE "rtrim" DESC,n DESC);
CREATE INDEX binary_override ON t(k COLLATE BINARY);
CREATE INDEX expression ON t(lower(k) COLLATE RTRIM,n);
CREATE INDEX partial ON t(k COLLATE RTRIM) WHERE k='x';
CREATE TABLE w(k TEXT COLLATE RTRIM,n INTEGER,PRIMARY KEY(k DESC,n)) WITHOUT ROWID;
INSERT INTO w VALUES('x ',2),('x'||char(9),1),('x',3),('x  ',1),('X',0),('x'||char(160),0);
CREATE INDEX secondary ON w(n,k COLLATE BINARY);
CREATE TABLE u(k TEXT COLLATE RTRIM UNIQUE, UNIQUE(k COLLATE BINARY));
INSERT INTO u VALUES('x '),('x'||char(9)),('y');
"#;
    for imported in [true, false] {
        let (mut shell, fs) = Shell::with_memory_fs();
        if imported {
            let pristine = python(
                "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(sys.stdin.read())\nsys.stdout.buffer.write(c.serialize())",
                setup.as_bytes(),
            );
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/records.db",
                &pristine,
                &Default::default(),
            ))
            .unwrap();
        } else {
            let result = shell
                .exec(&format!("sqlite3 /records.db <<'SQL'\n{setup}\nSQL"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
        }
        for change in [
            "CREATE TABLE separate(note TEXT);",
            "UPDATE t SET n=4 WHERE id=1; INSERT INTO separate VALUES('saved');",
        ] {
            let result = shell
                .exec(&format!("sqlite3 /records.db <<'SQL'\n{change}\nSQL"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            python(
                r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
check=c.execute('PRAGMA integrity_check').fetchall()
assert check==[('ok',)], check
for index,predicate,order in [
    ('inherited', "k='x'", 'k,id'),
    ('descending', "k='x'", 'k DESC,n DESC,id'),
    ('binary_override', "k='x' COLLATE BINARY", 'k COLLATE BINARY,id'),
    ('expression', "lower(k)='x' COLLATE RTRIM", 'lower(k) COLLATE RTRIM,n,id'),
    ('partial', "k='x'", 'k,id'),
]:
    indexed=c.execute(f'SELECT id FROM t INDEXED BY {index} WHERE {predicate} ORDER BY {order}').fetchall()
    scanned=c.execute(f'SELECT id FROM t NOT INDEXED WHERE {predicate} ORDER BY {order}').fetchall()
    assert indexed==scanned, (index,indexed,scanned)
assert c.execute("SELECT n FROM w WHERE k='x' ORDER BY n").fetchall()==[(1,),(2,),(3,)]
assert c.execute("SELECT n FROM w INDEXED BY secondary WHERE k='x' ORDER BY n").fetchall()==[(1,),(2,),(3,)]
assert len(c.execute('PRAGMA index_list(u)').fetchall())==2
"#,
                &run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/records.db",
                    &Default::default(),
                ))
                .unwrap(),
            );
        }
    }
}

#[test]
fn rtrim_unique_indexes_use_the_same_equality_after_reopening() {
    for schema in [
        "CREATE TABLE t(k TEXT COLLATE RTRIM UNIQUE)",
        "CREATE TABLE t(k TEXT); CREATE UNIQUE INDEX idx ON t(k COLLATE RTRIM)",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec(&format!(
                "sqlite3 /records.db <<'SQL'\n{schema}; INSERT INTO t VALUES('x '),('x'||char(9));\nSQL"
            ))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{}", setup.stderr);
        let duplicate = shell
            .exec("sqlite3 /records.db \"INSERT INTO t VALUES('x');\"")
            .unwrap();
        assert_eq!(duplicate.exit_code, 19, "{duplicate:?}");
        let rows = shell
            .exec("sqlite3 /records.db \"SELECT count(*) FROM t; SELECT count(*) FROM t WHERE k='x' COLLATE RTRIM; SELECT count(*) FROM t WHERE k='x' COLLATE BINARY;\"")
            .unwrap();
        assert_eq!(rows.exit_code, 0, "{}", rows.stderr);
        assert_eq!(rows.stdout, "2\n1\n0\n");
    }
}

#[test]
fn rtrim_delete_persists_the_same_survivors_as_native_sqlite() {
    let pristine = python(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.executescript("CREATE TABLE t(id INTEGER PRIMARY KEY,code TEXT); INSERT INTO t VALUES(1,'P '),(2,'P'),(3,'Q');")
sys.stdout.buffer.write(c.serialize())
"#,
        &[],
    );
    let vfs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &vfs.fuse(),
        b"/records.db",
        &pristine,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(vfs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
        },
    );
    let selected = shell
        .exec(
            "sqlite3 /records.db \"SELECT id FROM t WHERE code COLLATE RTRIM = 'P' ORDER BY id;\"",
        )
        .unwrap();
    assert_eq!(selected.exit_code, 0, "{}", selected.stderr);
    assert_eq!(selected.stdout, "1\n2\n");
    assert_eq!(selected.stderr, "");
    let deleted = shell
        .exec("sqlite3 /records.db \"DELETE FROM t WHERE code COLLATE RTRIM = 'P';\"")
        .unwrap();
    assert_eq!(deleted.exit_code, 0, "{}", deleted.stderr);
    assert_eq!(deleted.stdout, "");
    assert_eq!(deleted.stderr, "");
    let expected = python(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
c.execute("DELETE FROM t WHERE code COLLATE RTRIM = 'P'")
print(c.execute('SELECT id FROM t ORDER BY id').fetchall())
"#,
        &pristine,
    );
    let actual = python(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
print(c.execute('SELECT id FROM t ORDER BY id').fetchall())
"#,
        &run_fuse_future(read_fuse_file(
            &vfs.fuse(),
            b"/records.db",
            &Default::default(),
        ))
        .unwrap(),
    );
    assert_eq!(expected, b"[(3,)]\n");
    assert_eq!(actual, expected);
}

#[test]
fn nocase_in_delete_persists_survivors_for_independent_sqlite_reader() {
    let pristine = python(
        "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(\"CREATE TABLE t(id INTEGER PRIMARY KEY,code TEXT); INSERT INTO t VALUES(1,'A'),(2,'b'),(3,'C');\")\nsys.stdout.buffer.write(c.serialize())",
        &[],
    );
    let vfs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &vfs.fuse(),
        b"/records.db",
        &pristine,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(vfs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            cwd: Some("/".into()),
            ..Default::default()
        },
    );
    let selected = shell.exec("sqlite3 /records.db \"SELECT id,code FROM t; SELECT id FROM t WHERE code COLLATE NOCASE IN ('a','b') ORDER BY id;\"").unwrap();
    assert_eq!(selected.stdout, "1|A\n2|b\n3|C\n1\n2\n", "{selected:?}");
    let result = shell
        .exec("sqlite3 /records.db \"DELETE FROM t WHERE code COLLATE NOCASE IN ('a','b');\"")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let check = "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\nrows=c.execute('SELECT id FROM t ORDER BY id').fetchall()\nassert rows==[(3,)],rows\nassert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]";
    python(
        check,
        &run_fuse_future(read_fuse_file(
            &vfs.fuse(),
            b"/records.db",
            &Default::default(),
        ))
        .unwrap(),
    );
    let reference = python(
        "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\nc.execute(\"DELETE FROM t WHERE code COLLATE NOCASE IN ('a','b')\")\nc.commit()\nsys.stdout.buffer.write(c.serialize())",
        &pristine,
    );
    python(check, &reference);
}

#[test]
fn unrelated_write_preserves_encoding_and_binary_index_order() {
    // Pristine query output recorded with Python SQLite 3.45.1.
    for (encoding, expected) in [
        (
            "UTF-8",
            "[('UTF-8',)]\n[(3,), (1,), (4,)]\n[(3,), (1,), (4,)]\n[(3,), (1,), (4,)]\n[('A',), ('B',), ('Ā',), ('😀',)]\n",
        ),
        (
            "UTF-16le",
            "[('UTF-16le',)]\n[(3,)]\n[(3,)]\n[(3,)]\n[('Ā',), ('😀',), ('A',), ('B',)]\n",
        ),
        (
            "UTF-16be",
            "[('UTF-16be',)]\n[(3,), (1,), (4,)]\n[(3,), (1,), (4,)]\n[(3,), (1,), (4,)]\n[('A',), ('B',), ('Ā',), ('😀',)]\n",
        ),
    ] {
        let pristine = python(
            &format!(
                r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.executescript("""
PRAGMA encoding='{encoding}';
CREATE TABLE invoices(id INTEGER PRIMARY KEY,code TEXT);
INSERT INTO invoices VALUES(1,char(256)),(2,'A'),(3,'B'),(4,'😀');
CREATE INDEX by_code ON invoices(code);
CREATE INDEX descending_code ON invoices(code DESC);
CREATE INDEX nocase_code ON invoices(code COLLATE NOCASE);
CREATE TABLE names(code TEXT PRIMARY KEY) WITHOUT ROWID;
INSERT INTO names SELECT code FROM invoices;
""")
sys.stdout.buffer.write(c.serialize())
"#
            ),
            &[],
        );
        let query = r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
print(c.execute('PRAGMA encoding').fetchall())
for index in ['by_code', 'descending_code', 'nocase_code']:
    print(c.execute("SELECT id FROM invoices INDEXED BY "+index+" WHERE code > 'A' ORDER BY code").fetchall())
print(c.execute('SELECT code FROM names ORDER BY code').fetchall())
"#;
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            &pristine,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("sqlite3 /ledger.db 'CREATE TABLE unrelated(note TEXT); INSERT INTO unrelated VALUES(1);'").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(
            python(
                query,
                &run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/ledger.db",
                    &Default::default()
                ))
                .unwrap()
            ),
            expected.as_bytes(),
            "{encoding}"
        );
    }
}

#[test]
fn schema_comments_do_not_change_index_records_or_table_storage() {
    let sql = "CREATE TABLE t(n INTEGER PRIMARY KEY /* WITHOUT ROWID AUTOINCREMENT */, tag TEXT, UNIQUE(tag /* , ) */)); CREATE UNIQUE INDEX idx ON t(n /* index */) WHERE /* predicate */ n > 0; INSERT INTO t VALUES(7,'red'),(9,'blue');";
    let vfs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(vfs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            cwd: Some("/".into()),
            ..ShellOptions::default()
        },
    );
    let result = shell
        .exec(&format!("sqlite3 /comments.db <<'SQL'\n{sql}\nSQL"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    python(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
assert c.execute('SELECT n FROM t INDEXED BY idx WHERE n>0 ORDER BY n').fetchall()==[(7,),(9,)]
assert c.execute("SELECT n FROM t WHERE tag='blue'").fetchall()==[(9,)]
assert c.execute("SELECT name FROM sqlite_schema WHERE name='sqlite_sequence'").fetchall()==[]
"#,
        &run_fuse_future(read_fuse_file(
            &vfs.fuse(),
            b"/comments.db",
            &Default::default(),
        ))
        .unwrap(),
    );
}
