// Native SQLite inputs and expected query rows recorded with SQLite 3.45.1.
use safe_bash_checksum_engine::sha256_bytes;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn unrelated_write_preserves_explicit_index_and_rows() {
    let pristine = include_bytes!("../fixtures/sqlite-index-explicit.db");
    let vfs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &vfs.fuse(),
        b"/records.db",
        pristine,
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
    let reopened = shell.exec("sqlite3 /records.db <<'SQL'\nSELECT id FROM t INDEXED BY idx WHERE tag='red' ORDER BY id; SELECT sql FROM sqlite_schema WHERE name='idx';\nSQL").unwrap();
    assert_eq!(reopened.exit_code, 0, "{reopened:?}");
    assert_eq!(reopened.stdout, "1\n3\nCREATE INDEX idx ON t(tag)\n");
}

#[test]
fn unrelated_write_preserves_index_on_column_with_spaces() {
    let pristine = include_bytes!("../fixtures/sqlite-index-spaces.db");
    let vfs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &vfs.fuse(),
        b"/records.db",
        pristine,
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
    let reopened = shell.exec("sqlite3 /records.db <<'SQL'\nSELECT id FROM t INDEXED BY ix WHERE \"region name\"='Boston'; SELECT sql FROM sqlite_schema WHERE name='ix';\nSQL").unwrap();
    assert_eq!(reopened.exit_code, 0, "{reopened:?}");
    assert_eq!(
        reopened.stdout,
        "1\nCREATE INDEX ix ON t(\"region name\")\n"
    );
}

#[test]
fn indexed_tables_preserve_overflow_and_changes_after_reopening() {
    let pristine = include_bytes!("../fixtures/sqlite-index-overflow.db");
    let vfs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &vfs.fuse(),
        b"/records.db",
        pristine,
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
    let reopened = shell.exec("sqlite3 /records.db <<'SQL'\nSELECT id,quote(tag),quote(n),quote(data) FROM t ORDER BY id; SELECT name FROM sqlite_schema WHERE type='index' ORDER BY name;\nSQL").unwrap();
    assert_eq!(reopened.exit_code, 0, "{reopened:?}");
    // Full typed rows and index names recorded with SQLite 3.45.1.
    assert_eq!(
        sha256_bytes(reopened.stdout.as_bytes()),
        [
            0x39, 0xdf, 0x0f, 0xae, 0x83, 0xff, 0x56, 0xfc, 0xc1, 0x1d, 0x27, 0xb3, 0x96, 0x48,
            0x72, 0xd9, 0xe8, 0xd9, 0xa0, 0xa6, 0x88, 0x98, 0xb1, 0x49, 0xb5, 0xf6, 0x83, 0xb2,
            0x8c, 0x4e, 0xc4, 0x1b
        ]
    );
    let reopened = shell.exec("sqlite3 /records.db <<'SQL'\nSELECT count(*) FROM t; SELECT id,typeof(tag),length(tag),quote(n),typeof(data),length(data) FROM t WHERE id IN (-7,9000) ORDER BY id; SELECT id,quote(tag),quote(n),quote(data) FROM t WHERE id IN (3,6,9999) ORDER BY id; SELECT id FROM t INDEXED BY tags WHERE tag='CHANGED'; SELECT count(*) FROM empty INDEXED BY empty_index;\nSQL").unwrap();
    assert_eq!(reopened.exit_code, 0, "{reopened:?}");
    assert_eq!(
        reopened.stdout,
        "1202\n-7|text|10000|NULL|blob|8000\n9000|null||'3'|blob|0\n3|'changed'|6|X'01'\n9999|'NEW'|7|X'FF'\n3\n0\n"
    );
}

#[test]
fn newly_created_indexes_survive_reopening() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /records.db <<'SQL'\nCREATE TABLE t(tag TEXT,n); INSERT INTO t VALUES('red',1),('blue',2),('red',3); CREATE INDEX idx ON t(tag,n DESC); CREATE UNIQUE INDEX nums ON t(n);\nSQL").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let reopened = shell.exec("sqlite3 /records.db <<'SQL'\nSELECT rowid FROM t INDEXED BY idx WHERE tag='red' ORDER BY n DESC; SELECT n FROM t INDEXED BY nums ORDER BY n; SELECT name FROM sqlite_schema WHERE type='index' ORDER BY name;\nSQL").unwrap();
    assert_eq!(reopened.exit_code, 0, "{reopened:?}");
    assert_eq!(reopened.stdout, "3\n1\n1\n2\n3\nidx\nnums\n");
}

#[test]
fn unrelated_write_preserves_implicit_primary_key_index() {
    let pristine = include_bytes!("../fixtures/sqlite-index-implicit-primary.db");
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/records.db",
        pristine,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("sqlite3 /records.db 'CREATE TABLE separate(note TEXT); INSERT INTO separate VALUES(7);'").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let reopened = shell.exec("sqlite3 /records.db <<'SQL'\nSELECT n FROM t NOT INDEXED WHERE k='b'; SELECT n FROM t WHERE k='b'; SELECT n FROM t INDEXED BY sqlite_autoindex_t_1 WHERE k='b'; SELECT name,sql FROM sqlite_schema WHERE name='sqlite_autoindex_t_1';\nSQL").unwrap();
    assert_eq!(reopened.exit_code, 0, "{reopened:?}");
    assert_eq!(reopened.stdout, "2\n2\n2\nsqlite_autoindex_t_1|\n");
}

#[test]
fn implicit_index_catalog_preserves_constraint_order_after_reopening() {
    for (definition, pristine, expected) in [
        (
            "k TEXT PRIMARY KEY DESC, n INTEGER, v TEXT UNIQUE",
            &include_bytes!("../fixtures/sqlite-index-implicit-1.db")[..],
            [
                "1|'beta'|2|'v2'\n2|'Alpha'|1|'v1'\n3|NULL|3|NULL\nsqlite_autoindex_t_1\nsqlite_autoindex_t_2\n",
                "1|'changed'|2|'new'\n3|NULL|3|NULL\n4|'last'|4|'v4'\nsqlite_autoindex_t_1\nsqlite_autoindex_t_2\n",
            ],
        ),
        (
            "k TEXT COLLATE NOCASE, n INTEGER, v TEXT UNIQUE, CONSTRAINT pk PRIMARY KEY(k DESC,n)",
            &include_bytes!("../fixtures/sqlite-index-implicit-2.db")[..],
            [
                "1|'beta'|2|'v2'\n2|'Alpha'|1|'v1'\n3|NULL|3|NULL\nsqlite_autoindex_t_1\nsqlite_autoindex_t_2\n",
                "1|'changed'|2|'new'\n3|NULL|3|NULL\n4|'last'|4|'v4'\nsqlite_autoindex_t_1\nsqlite_autoindex_t_2\n",
            ],
        ),
        (
            "k TEXT UNIQUE PRIMARY KEY, n INTEGER, v TEXT UNIQUE",
            &include_bytes!("../fixtures/sqlite-index-implicit-3.db")[..],
            [
                "1|'beta'|2|'v2'\n2|'Alpha'|1|'v1'\n3|NULL|3|NULL\nsqlite_autoindex_t_1\nsqlite_autoindex_t_2\n",
                "1|'changed'|2|'new'\n3|NULL|3|NULL\n4|'last'|4|'v4'\nsqlite_autoindex_t_1\nsqlite_autoindex_t_2\n",
            ],
        ),
        (
            "k TEXT PRIMARY KEY DESC UNIQUE, n INTEGER, v TEXT UNIQUE",
            &include_bytes!("../fixtures/sqlite-index-implicit-4.db")[..],
            [
                "1|'beta'|2|'v2'\n2|'Alpha'|1|'v1'\n3|NULL|3|NULL\nsqlite_autoindex_t_1\nsqlite_autoindex_t_2\n",
                "1|'changed'|2|'new'\n3|NULL|3|NULL\n4|'last'|4|'v4'\nsqlite_autoindex_t_1\nsqlite_autoindex_t_2\n",
            ],
        ),
        (
            "k TEXT UNIQUE, n INTEGER, v TEXT, PRIMARY KEY(k DESC)",
            &include_bytes!("../fixtures/sqlite-index-implicit-5.db")[..],
            [
                "1|'beta'|2|'v2'\n2|'Alpha'|1|'v1'\n3|NULL|3|NULL\nsqlite_autoindex_t_1\n",
                "1|'changed'|2|'new'\n3|NULL|3|NULL\n4|'last'|4|'v4'\nsqlite_autoindex_t_1\n",
            ],
        ),
        (
            "k TEXT COLLATE NOCASE UNIQUE, n INTEGER, v TEXT, PRIMARY KEY(k COLLATE BINARY DESC)",
            &include_bytes!("../fixtures/sqlite-index-implicit-6.db")[..],
            [
                "1|'beta'|2|'v2'\n2|'Alpha'|1|'v1'\n3|NULL|3|NULL\nsqlite_autoindex_t_1\nsqlite_autoindex_t_2\n",
                "1|'changed'|2|'new'\n3|NULL|3|NULL\n4|'last'|4|'v4'\nsqlite_autoindex_t_1\nsqlite_autoindex_t_2\n",
            ],
        ),
        (
            "k TEXT UNIQUE, n INTEGER PRIMARY KEY, v TEXT UNIQUE",
            &include_bytes!("../fixtures/sqlite-index-implicit-7.db")[..],
            [
                "1|'Alpha'|1|'v1'\n2|'beta'|2|'v2'\n3|NULL|3|NULL\nsqlite_autoindex_t_1\nsqlite_autoindex_t_2\n",
                "2|'changed'|2|'new'\n3|NULL|3|NULL\n4|'last'|4|'v4'\nsqlite_autoindex_t_1\nsqlite_autoindex_t_2\n",
            ],
        ),
        (
            "k TEXT UNIQUE, n INTEGER PRIMARY KEY DESC, v TEXT UNIQUE",
            &include_bytes!("../fixtures/sqlite-index-implicit-8.db")[..],
            [
                "1|'beta'|2|'v2'\n2|'Alpha'|1|'v1'\n3|NULL|3|NULL\nsqlite_autoindex_t_1\nsqlite_autoindex_t_2\nsqlite_autoindex_t_3\n",
                "1|'changed'|2|'new'\n3|NULL|3|NULL\n4|'last'|4|'v4'\nsqlite_autoindex_t_1\nsqlite_autoindex_t_2\nsqlite_autoindex_t_3\n",
            ],
        ),
    ] {
        let setup = format!(
            "CREATE TABLE t({definition}); INSERT INTO t(k,n,v) VALUES('beta',2,'v2'),('Alpha',1,'v1'),(NULL,3,NULL);"
        );
        for imported in [true, false] {
            let (mut shell, fs) = Shell::with_memory_fs();
            if imported {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/records.db",
                    pristine,
                    &Default::default(),
                ))
                .unwrap();
            } else {
                let result = shell
                    .exec(&format!("sqlite3 /records.db <<'SQL'\n{setup}\nSQL"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{definition}: {}", result.stderr);
            }
            for (change, expected) in [
                "CREATE TABLE separate(note TEXT); INSERT INTO separate VALUES(7);",
                "UPDATE t SET k='changed',v='new' WHERE n=2; DELETE FROM t WHERE n=1; INSERT INTO t(k,n,v) VALUES('last',4,'v4');",
            ].into_iter().zip(expected) {
                let result = shell
                    .exec(&format!("sqlite3 /records.db <<'SQL'\n{change}\nSQL"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{definition}: {}", result.stderr);
                let reopened = shell.exec("sqlite3 /records.db <<'SQL'\nSELECT rowid,quote(k),quote(n),quote(v) FROM t ORDER BY rowid; SELECT name FROM sqlite_schema WHERE type='index' AND tbl_name='t' ORDER BY name;\nSQL").unwrap();
                assert_eq!(reopened.exit_code, 0, "{reopened:?}");
                assert_eq!(reopened.stdout, expected);
            }
        }
    }
}

#[test]
fn without_rowid_implicit_indexes_keep_primary_key_numbering() {
    for (definition, pristine, expected) in [
        (
            "k TEXT PRIMARY KEY, n INTEGER UNIQUE, v TEXT",
            &include_bytes!("../fixtures/sqlite-index-without-rowid-1.db")[..],
            "'a'|1|'one'\n'b'|2|'two'\nsqlite_autoindex_t_2\n",
        ),
        (
            "k TEXT UNIQUE, n INTEGER PRIMARY KEY, v TEXT UNIQUE",
            &include_bytes!("../fixtures/sqlite-index-without-rowid-2.db")[..],
            "'a'|1|'one'\n'b'|2|'two'\nsqlite_autoindex_t_1\nsqlite_autoindex_t_2\n",
        ),
        (
            "k TEXT UNIQUE PRIMARY KEY, n INTEGER, v TEXT UNIQUE",
            &include_bytes!("../fixtures/sqlite-index-without-rowid-3.db")[..],
            "'a'|1|'one'\n'b'|2|'two'\nsqlite_autoindex_t_2\n",
        ),
        (
            "k TEXT UNIQUE, n INTEGER PRIMARY KEY UNIQUE, v TEXT UNIQUE",
            &include_bytes!("../fixtures/sqlite-index-without-rowid-4.db")[..],
            "'a'|1|'one'\n'b'|2|'two'\nsqlite_autoindex_t_1\nsqlite_autoindex_t_3\n",
        ),
        (
            "k TEXT UNIQUE, n INTEGER PRIMARY KEY DESC, v TEXT UNIQUE",
            &include_bytes!("../fixtures/sqlite-index-without-rowid-5.db")[..],
            "'a'|1|'one'\n'b'|2|'two'\nsqlite_autoindex_t_1\nsqlite_autoindex_t_3\n",
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/records.db",
            pristine,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("sqlite3 /records.db 'CREATE TABLE separate(note);'")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{definition}: {}", result.stderr);
        let reopened = shell.exec("sqlite3 /records.db <<'SQL'\nSELECT quote(k),n,quote(v) FROM t ORDER BY n; SELECT name FROM sqlite_schema WHERE type='index' AND tbl_name='t' ORDER BY name;\nSQL").unwrap();
        assert_eq!(reopened.exit_code, 0, "{reopened:?}");
        assert_eq!(reopened.stdout, expected);
    }
}

#[test]
fn unrelated_write_preserves_rtrim_index_matches_and_rowid_ties() {
    let pristine = include_bytes!("../fixtures/sqlite-index-rtrim.db");
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/records.db",
        pristine,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("sqlite3 /records.db 'CREATE TABLE separate(note TEXT);'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let reopened = shell.exec("sqlite3 /records.db <<'SQL'\nSELECT id FROM s INDEXED BY idx WHERE k='x' COLLATE RTRIM ORDER BY id; SELECT sql FROM sqlite_schema WHERE name='idx';\nSQL").unwrap();
    assert_eq!(reopened.exit_code, 0, "{reopened:?}");
    assert_eq!(
        reopened.stdout,
        "1\n3\nCREATE INDEX idx ON s(k COLLATE RTRIM)\n"
    );
}

#[test]
fn rtrim_predicates_survive_import_and_reopened_changes() {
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
            let pristine = include_bytes!("../fixtures/sqlite-index-rtrim-composite.db");
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/records.db",
                pristine,
                &Default::default(),
            ))
            .unwrap();
        } else {
            let result = shell
                .exec(&format!("sqlite3 /records.db <<'SQL'\n{setup}\nSQL"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
        }
        for (change, expected) in [
            "CREATE TABLE separate(note TEXT);",
            "UPDATE t SET n=4 WHERE id=1; INSERT INTO separate VALUES('saved');",
        ].into_iter().zip(["1\n3\n4\n3\n1\n4\n3\n5\n4\n1\n3\n1\n3\n4\n1\n2\n3\n1\n2\n3\nsqlite_autoindex_u_1\nsqlite_autoindex_u_2\n", "1\n3\n4\n1\n3\n4\n3\n5\n4\n3\n1\n1\n3\n4\n1\n2\n3\n1\n2\n3\nsqlite_autoindex_u_1\nsqlite_autoindex_u_2\n"]) {
            let result = shell
                .exec(&format!("sqlite3 /records.db <<'SQL'\n{change}\nSQL"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let reopened = shell.exec("sqlite3 /records.db <<'SQL'\nSELECT id FROM t INDEXED BY inherited WHERE k='x' ORDER BY id; SELECT id FROM t INDEXED BY descending WHERE k='x' ORDER BY n DESC,id; SELECT id FROM t INDEXED BY binary_override WHERE k='x' COLLATE BINARY ORDER BY id; SELECT id FROM t INDEXED BY expression WHERE lower(k)='x' COLLATE RTRIM ORDER BY n,id; SELECT id FROM t INDEXED BY partial WHERE k='x' ORDER BY id; SELECT n FROM w WHERE k='x' ORDER BY n; SELECT n FROM w INDEXED BY secondary WHERE k='x' ORDER BY n; SELECT name FROM sqlite_schema WHERE type='index' AND tbl_name='u' ORDER BY name;\nSQL").unwrap();
            assert_eq!(reopened.exit_code, 0, "{reopened:?}");
            assert_eq!(reopened.stdout, expected);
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
fn rtrim_delete_persists_survivors() {
    let pristine = include_bytes!("../fixtures/sqlite-index-rtrim-delete.db");
    let vfs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &vfs.fuse(),
        b"/records.db",
        pristine,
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
    let reopened = shell
        .exec("sqlite3 /records.db <<'SQL'\nSELECT id FROM t ORDER BY id;\nSQL")
        .unwrap();
    assert_eq!(reopened.exit_code, 0, "{reopened:?}");
    assert_eq!(reopened.stdout, "3\n");
}

#[test]
fn nocase_in_delete_persists_survivors() {
    let pristine = include_bytes!("../fixtures/sqlite-index-nocase-delete.db");
    let vfs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &vfs.fuse(),
        b"/records.db",
        pristine,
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
    let reopened = shell
        .exec("sqlite3 /records.db <<'SQL'\nSELECT id FROM t ORDER BY id;\nSQL")
        .unwrap();
    assert_eq!(reopened.exit_code, 0, "{reopened:?}");
    assert_eq!(reopened.stdout, "3\n");
}

#[test]
fn unrelated_write_preserves_encoding_and_indexed_values() {
    for (encoding, pristine) in [
        (
            "UTF-8",
            &include_bytes!("../fixtures/sqlite-index-encoded-utf-8.db")[..],
        ),
        (
            "UTF-16le",
            &include_bytes!("../fixtures/sqlite-index-encoded-utf-16le.db")[..],
        ),
        (
            "UTF-16be",
            &include_bytes!("../fixtures/sqlite-index-encoded-utf-16be.db")[..],
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            pristine,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("sqlite3 /ledger.db 'CREATE TABLE unrelated(note TEXT); INSERT INTO unrelated VALUES(1);'").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        let reopened = shell.exec("sqlite3 /ledger.db <<'SQL'\nSELECT id,quote(code) FROM invoices ORDER BY id; SELECT quote(code) FROM names ORDER BY unicode(code); SELECT name FROM sqlite_schema WHERE type='index' ORDER BY name;\nSQL").unwrap();
        assert_eq!(reopened.exit_code, 0, "{reopened:?}");
        assert_eq!(
            reopened.stdout,
            "1|'Ā'\n2|'A'\n3|'B'\n4|'😀'\n'A'\n'B'\n'Ā'\n'😀'\nby_code\ndescending_code\nnocase_code\n"
        );
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(&bytes[56..60], &pristine[56..60], "{encoding}");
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
    let reopened = shell.exec("sqlite3 /comments.db <<'SQL'\nSELECT n FROM t INDEXED BY idx WHERE n>0 ORDER BY n; SELECT n FROM t WHERE tag='blue'; SELECT name FROM sqlite_schema WHERE name='sqlite_sequence';\nSQL").unwrap();
    assert_eq!(reopened.exit_code, 0, "{reopened:?}");
    assert_eq!(reopened.stdout, "7\n9\n9\n");
}
