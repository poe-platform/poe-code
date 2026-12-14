use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

// Captured together after an uncommitted UPDATE spilled unpaid rows to the DB.
// The journal retains the committed paid rows. The recovered fixture is the same
// pair after system SQLite opened it and rolled back the interrupted transaction.
const INTERRUPTED: &[u8] = include_bytes!("../fixtures/sqlite-interrupted-invoices.db");
const JOURNAL: &[u8] = include_bytes!("../fixtures/sqlite-interrupted-invoices.db-journal");
const RECOVERED: &[u8] = include_bytes!("../fixtures/sqlite-recovered-invoices.db");

#[test]
fn sqlite_hot_journal_never_exposes_or_overwrites_uncommitted_invoices() {
    for command in [
        "sqlite3 /invoices.db 'SELECT count(*),sum(paid) FROM invoices; PRAGMA integrity_check;'",
        "sqlite3 invoices.db 'SELECT count(*),sum(paid) FROM invoices; PRAGMA integrity_check;'",
        "sqlite3 -readonly /invoices.db 'SELECT count(*),sum(paid) FROM invoices;'",
        "sqlite3 /invoices.db 'UPDATE invoices SET paid=1;'",
        "sqlite3 :memory: '.restore /invoices.db'",
        "sqlite3 :memory: '.backup /invoices.db'",
        "sql2csv --db sqlite:////invoices.db --query 'SELECT * FROM invoices'",
        "sqlite3 /target.db '.restore /invoices.db'",
        "printf 'id,paid\\n4,1\\n' | csvsql --db sqlite:////invoices.db --insert --tables invoices",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/invoices.db",
            INTERRUPTED,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/invoices.db-journal",
            JOURNAL,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/target.db",
            RECOVERED,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(command).unwrap();
        assert_ne!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, "", "{command}");
        assert!(
            result.stderr.contains("rollback journal"),
            "{command}: {result:?}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/invoices.db",
                &Default::default()
            ))
            .unwrap(),
            INTERRUPTED
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/invoices.db-journal",
                &Default::default()
            ))
            .unwrap(),
            JOURNAL
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/target.db",
                &Default::default()
            ))
            .unwrap(),
            RECOVERED
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_recovered_invoices_and_inactive_journals_are_readable() {
    let mut invalidated = JOURNAL.to_vec();
    invalidated[..28].fill(0);
    for journal in [None, Some(Vec::new()), Some(invalidated)] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/invoices.db",
            RECOVERED,
            &Default::default(),
        ))
        .unwrap();
        if let Some(bytes) = &journal {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/invoices.db-journal",
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let result = shell.exec("sqlite3 /invoices.db 'SELECT count(*),sum(paid) FROM invoices; PRAGMA integrity_check;'").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "3|3\nok\n");
        assert_eq!(result.stderr, "");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/invoices.db",
                &Default::default()
            ))
            .unwrap(),
            RECOVERED
        );
    }
}

#[test]
fn sqlite_interrupted_database_alone_contains_uncommitted_rows() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/invoices.db",
        INTERRUPTED,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("sqlite3 /invoices.db 'SELECT count(*),sum(paid) FROM invoices; PRAGMA integrity_check;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "3|0\nok\n");
}

#[test]
fn sqlite_unreadable_journal_is_not_treated_as_absent() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/invoices.db",
        INTERRUPTED,
        &Default::default(),
    ))
    .unwrap();
    shell.exec("mkdir /invoices.db-journal").unwrap();
    let result = shell
        .exec("sqlite3 /invoices.db 'SELECT * FROM invoices;'")
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("rollback journal"), "{result:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/invoices.db",
            &Default::default()
        ))
        .unwrap(),
        INTERRUPTED
    );
    assert!(
        stat_fuse_path(&fs.fuse(), b"/invoices.db-journal", &Default::default())
            .is_ok_and(|stat| stat.metadata.kind == safe_bash_rust::VfsEntryKind::Directory)
    );
}

#[test]
fn sqlite_truncated_active_journal_still_blocks_uncommitted_rows() {
    for length in [1, 8, 512] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/invoices.db",
            INTERRUPTED,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/invoices.db-journal",
            &JOURNAL[..length],
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("sqlite3 /invoices.db 'SELECT * FROM invoices;'")
            .unwrap();
        assert_ne!(result.exit_code, 0, "{length}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("rollback journal"), "{result:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/invoices.db",
                &Default::default()
            ))
            .unwrap(),
            INTERRUPTED
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/invoices.db-journal",
                &Default::default()
            ))
            .unwrap(),
            &JOURNAL[..length]
        );
    }
}
