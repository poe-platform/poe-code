use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

// Native SQLite fixture: invoice 1 is checkpointed; committed invoice 2 is in the WAL.
const DATABASE: &[u8] = include_bytes!("../fixtures/sqlite-wal.db");
const WAL: &[u8] = include_bytes!("../fixtures/sqlite-wal.db-wal");

#[test]
fn wal_reads_and_writes_fail_without_changing_either_file() {
    for command in [
        "sqlite3 invoices.db 'SELECT id,state FROM invoices ORDER BY id;'",
        "sqlite3 -readonly invoices.db 'SELECT id,state FROM invoices ORDER BY id;'",
        "sqlite3 invoices.db \"INSERT INTO invoices VALUES(3,'draft');\"",
        "sqlite3 invoices.db '.dump'",
        "ln -s invoices.db alias.db; sqlite3 alias.db 'SELECT id FROM invoices;'",
        "sql2csv --db sqlite:///invoices.db --query 'SELECT id,state FROM invoices'",
        "printf 'id,state\n3,draft\n' | csvsql --db sqlite:///invoices.db --insert --no-create --tables invoices",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/invoices.db",
            DATABASE,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/invoices.db-wal",
            WAL,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(command).unwrap();
        assert_ne!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, "", "{command}");
        assert!(
            result.stderr.contains("unsupported WAL"),
            "{command}: {result:?}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/invoices.db",
                &Default::default()
            ))
            .unwrap(),
            DATABASE,
            "{command}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/invoices.db-wal",
                &Default::default()
            ))
            .unwrap(),
            WAL,
            "{command}"
        );
    }
}

#[test]
fn restore_from_wal_database_preserves_the_destination() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/invoices.db",
        DATABASE,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/invoices.db-wal",
        WAL,
        &Default::default(),
    ))
    .unwrap();
    let setup = shell
        .exec("sqlite3 target.db 'CREATE TABLE keep(n); INSERT INTO keep VALUES(7);'")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let original = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/target.db",
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("sqlite3 target.db '.restore invoices.db'")
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.contains("unsupported WAL"), "{result:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/target.db",
            &Default::default()
        ))
        .unwrap(),
        original
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/invoices.db",
            &Default::default()
        ))
        .unwrap(),
        DATABASE
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/invoices.db-wal",
            &Default::default()
        ))
        .unwrap(),
        WAL
    );
}

#[test]
fn backup_does_not_overwrite_a_wal_database() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/invoices.db",
        DATABASE,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/invoices.db-wal",
        WAL,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("sqlite3 :memory: '.backup invoices.db'")
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.contains("unsupported WAL"), "{result:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/invoices.db",
            &Default::default()
        ))
        .unwrap(),
        DATABASE
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/invoices.db-wal",
            &Default::default()
        ))
        .unwrap(),
        WAL
    );
}

#[test]
fn wal_header_is_rejected_even_without_the_sidecar() {
    for (write_version, read_version) in [(2, 2), (2, 1), (1, 2)] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let mut bytes = DATABASE.to_vec();
        bytes[18] = write_version;
        bytes[19] = read_version;
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/invoices.db",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("sqlite3 invoices.db 'SELECT id FROM invoices;'")
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("unsupported WAL"), "{result:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/invoices.db",
                &Default::default()
            ))
            .unwrap(),
            bytes
        );
    }
}

#[test]
fn rollback_journal_databases_still_support_backup_and_restore() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec(
            "sqlite3 main.db 'CREATE TABLE invoices(id,state); INSERT INTO invoices VALUES(1,2);'",
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let result = shell.exec("sqlite3 main.db '.backup backup.db'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let result = shell
        .exec("sqlite3 restored.db '.restore backup.db'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let result = shell
        .exec("sqlite3 restored.db 'SELECT id,state FROM invoices;'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "1|2\n");
}
