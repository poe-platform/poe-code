use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn dump_restores_generated_columns() {
    let source: &[u8] = include_bytes!("../fixtures/sqlite-dump-recordings/generated-columns.db");
    let vfs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &vfs.fuse(),
        b"/db",
        source,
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
    let dump = shell.exec("sqlite3 /db .dump").unwrap();
    assert_eq!(dump.exit_code, 0, "{}", dump.stderr);
    assert_eq!(
        dump.stdout,
        include_str!("../fixtures/sqlite-dump-recordings/generated-columns.sql")
    );
}

#[test]
fn dump_restores_null_values() {
    let source: &[u8] = include_bytes!("../fixtures/sqlite-dump-recordings/null-values.db");
    let vfs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &vfs.fuse(),
        b"/db",
        source,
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
    let dump = shell.exec("sqlite3 /db .dump").unwrap();
    assert_eq!(dump.exit_code, 0, "{}", dump.stderr);
    assert_eq!(
        dump.stdout,
        include_str!("../fixtures/sqlite-dump-recordings/null-values.sql")
    );
}

#[test]
fn dump_preserves_table_constraints() {
    for populated in [false, true] {
        let source: &[u8] = if populated {
            include_bytes!("../fixtures/sqlite-dump-recordings/constraints-populated.db")
        } else {
            include_bytes!("../fixtures/sqlite-dump-recordings/constraints-empty.db")
        };
        let vfs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &vfs.fuse(),
            b"/db",
            source,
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
        let dump = shell.exec("sqlite3 /db .dump").unwrap();
        assert_eq!(dump.exit_code, 0, "{}", dump.stderr);
        assert_eq!(
            dump.stdout,
            if populated {
                include_str!("../fixtures/sqlite-dump-recordings/constraints-populated.sql")
            } else {
                include_str!("../fixtures/sqlite-dump-recordings/constraints-empty.sql")
            }
        );
    }
}

#[test]
fn dump_restores_schema_objects_after_data() {
    for populated in [false, true] {
        let source: &[u8] = if populated {
            include_bytes!("../fixtures/sqlite-dump-recordings/schema-objects-populated.db")
        } else {
            include_bytes!("../fixtures/sqlite-dump-recordings/schema-objects-empty.db")
        };
        let vfs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &vfs.fuse(),
            b"/db",
            source,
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
        let dump = shell.exec("sqlite3 /db .dump").unwrap();
        assert_eq!(dump.exit_code, 0, "{}", dump.stderr);
        assert_eq!(
            dump.stdout,
            if populated {
                include_str!("../fixtures/sqlite-dump-recordings/schema-objects-populated.sql")
            } else {
                include_str!("../fixtures/sqlite-dump-recordings/schema-objects-empty.sql")
            }
        );
    }
}

#[test]
fn persistent_invoice_dump_matches_recorded_sql() {
    let source: &[u8] = include_bytes!("../fixtures/sqlite-dump-recordings/persistent-invoice.db");
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/db",
        source,
        &Default::default(),
    ))
    .unwrap();
    let dump = shell.exec("sqlite3 /db .dump").unwrap();
    assert_eq!(dump.exit_code, 0, "{dump:?}");
    assert_eq!(dump.stderr, "");
    assert!(!dump.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
        source
    );
    assert_eq!(
        dump.stdout,
        include_str!("../fixtures/sqlite-dump-recordings/persistent-invoice.sql")
    );
}

#[test]
fn dump_preserves_declared_table_constraints_and_options() {
    let schema = "CREATE TABLE invoices(id INTEGER PRIMARY KEY, code TEXT COLLATE NOCASE NOT NULL UNIQUE, amount INTEGER DEFAULT 7 CHECK(amount > 0), FOREIGN KEY(id) REFERENCES accounts(id)) WITHOUT ROWID";
    for persistent in [false, true] {
        let (mut shell, _) = Shell::with_memory_fs();
        let database = if persistent { "/db" } else { ":memory:" };
        let setup = format!(
            "CREATE TABLE accounts(id INTEGER PRIMARY KEY); INSERT INTO accounts VALUES(1),(2),(3); {schema}; INSERT INTO invoices VALUES(1,'paid-7',7);\n"
        );
        let result = shell
            .exec_with_options(
                &format!("sqlite3 {database}"),
                ExecOptions {
                    stdin: Some(if persistent { setup } else { setup + ".dump" }),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        let dump = if persistent {
            shell.exec("sqlite3 /db .dump").unwrap()
        } else {
            result
        };
        assert_eq!(dump.exit_code, 0, "{dump:?}");
        assert_eq!(dump.stderr, "");
        assert!(dump.stdout.contains(schema), "{}", dump.stdout);
        assert_eq!(
            dump.stdout,
            if persistent {
                include_str!(
                    "../fixtures/sqlite-dump-recordings/declared-constraints-persistent.sql"
                )
            } else {
                include_str!("../fixtures/sqlite-dump-recordings/declared-constraints-memory.sql")
            }
        );
    }
}
