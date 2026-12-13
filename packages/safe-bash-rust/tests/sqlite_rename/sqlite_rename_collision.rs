use safe_bash_checksum_engine::sha256_bytes;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn rejected_table_rename_preserves_both_tables_for_independent_sqlite_reader() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell.exec_with_options(
        r#"sqlite3 db 'CREATE TABLE old(n); CREATE TABLE new(n); INSERT INTO old VALUES(14); INSERT INTO new VALUES(99);' || exit $?
sqlite3 db 'ALTER TABLE old RENAME TO new;'
printf "write=%s\n" "$?"
sqlite3 db "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('old','new') ORDER BY name; SELECT n FROM new; SELECT n FROM old;"
"#,
        ExecOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            ..Default::default()
        },
    ).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.stdout, "write=1\nnew\nold\n99\n14\n");
    assert_eq!(
        result.stderr,
        "Error: in prepare, there is already another table or index with this name: new\n"
    );

    // SQLite 3.45.1 (Python 3.12.3) validated these 12,288 bytes in three fresh executions:
    // SELECT name FROM sqlite_master WHERE name IN ('old','new') ORDER BY name => [('new',), ('old',)]
    // SELECT n FROM new => [(99,)]; SELECT n FROM old => [(14,)]
    // PRAGMA integrity_check => [('ok',)]
    let database =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap();
    assert_eq!(
        sha256_bytes(&database),
        [
            0x67, 0x35, 0xe2, 0x6b, 0x0d, 0x67, 0x72, 0xb1, 0x5e, 0xae, 0x1c, 0x7b, 0x45, 0x6c,
            0x98, 0x0d, 0x2f, 0x84, 0xc6, 0x88, 0xa1, 0xa4, 0x3f, 0x4f, 0x63, 0x69, 0x6f, 0x17,
            0xf8, 0x33, 0xc9, 0xa9,
        ],
        "database bytes recorded after independent SQLite readback"
    );
}

#[test]
fn table_rename_rejects_case_insensitive_table_view_and_index_collisions() {
    for object in [
        "CREATE TABLE New(n); INSERT INTO New VALUES(99);",
        "CREATE VIEW New AS SELECT 99 AS n;",
        "CREATE INDEX New ON old(n);",
    ] {
        for reopen in [false, true] {
            let (mut shell, _) = Shell::with_memory_fs();
            let setup = format!("CREATE TABLE old(n); INSERT INTO old VALUES(14); {object}");
            if reopen {
                let result = shell.exec(&format!("sqlite3 /db '{setup}'")).unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
            }
            let result = shell
                .exec(&format!(
                    "sqlite3 /db '{} ALTER TABLE old RENAME TO \"new\";'",
                    if reopen { "" } else { &setup },
                ))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{object}, reopen={reopen}: {result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(
                result.stderr,
                "Error: in prepare, there is already another table or index with this name: new\n"
            );
            let stored = shell.exec("sqlite3 /db 'SELECT name FROM sqlite_master ORDER BY name; SELECT n FROM old;'").unwrap();
            assert_eq!(stored.exit_code, 0, "{stored:?}");
            assert_eq!(stored.stdout, "New\nold\n14\n");
            if !object.starts_with("CREATE INDEX") {
                let destination = shell.exec("sqlite3 /db 'SELECT n FROM New;'").unwrap();
                assert_eq!(destination.exit_code, 0, "{destination:?}");
                assert_eq!(destination.stdout, "99\n");
            }
        }
    }
}

#[test]
fn table_rename_rejects_its_own_name() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell
        .exec("sqlite3 /db 'CREATE TABLE old(n); INSERT INTO old VALUES(14);'")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    for name in ["old", "OLD"] {
        let result = shell
            .exec(&format!("sqlite3 /db 'ALTER TABLE old RENAME TO {name};'"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
    }
    let stored = shell
        .exec("sqlite3 /db 'SELECT name FROM sqlite_master; SELECT n FROM old;'")
        .unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stdout, "old\n14\n");
}

#[test]
fn table_rename_to_unused_name_preserves_rows() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db 'CREATE TABLE old(n); INSERT INTO old VALUES(14); ALTER TABLE OLD RENAME TO New;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    let stored = shell
        .exec("sqlite3 /db 'SELECT name FROM sqlite_master; SELECT n FROM New;'")
        .unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stdout, "New\n14\n");
}

#[test]
fn temporary_table_rename_collision_reports_the_visible_name() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 :memory: 'CREATE TEMP TABLE old(n); CREATE TEMP TABLE new(n); ALTER TABLE old RENAME TO new;'").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(
        result.stderr,
        "Error: in prepare, there is already another table or index with this name: new\n"
    );
}

#[test]
fn temporary_table_rename_can_use_a_permanent_table_name() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 :memory: 'CREATE TABLE new(n); INSERT INTO new VALUES(99); CREATE TEMP TABLE old(n); INSERT INTO old VALUES(14); ALTER TABLE old RENAME TO new; SELECT n FROM temp.new; SELECT n FROM main.new;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "14\n99\n");
}
