use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn exact_integer_delete_preserves_adjacent_persisted_invoice() {
    let fixture = include_bytes!("../fixtures/sqlite-integer-comparison.db");
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/queue.db",
        fixture,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("sqlite3 /queue.db 'DELETE FROM invoices WHERE id=9007199254740993;'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    let stored = shell
        .exec("sqlite3 /queue.db 'SELECT id,item FROM invoices;'")
        .unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stderr, "");
    assert_eq!(stored.stdout, "9007199254740992|keep\n");
}

#[test]
fn integer_predicates_and_joins_distinguish_adjacent_ids() {
    for (low, high) in [
        (100_i64, 101_i64),
        (9007199254740992, 9007199254740993),
        (-9007199254740993, -9007199254740992),
        (i64::MAX - 1, i64::MAX),
        (i64::MIN, i64::MIN + 1),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec(&format!("sqlite3 /db 'CREATE TABLE invoices(id INTEGER PRIMARY KEY); INSERT INTO invoices VALUES({low}),({high});'")).unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        for predicate in [
            format!("id={high}"),
            format!("id!={low}"),
            format!("id>{low}"),
            format!("id>={high}"),
            format!("id<{high}"),
            format!("id<={low}"),
            format!("id BETWEEN {high} AND {high}"),
            format!("id IN ({high})"),
        ] {
            let result = shell
                .exec(&format!(
                    "sqlite3 /db 'SELECT count(*) FROM invoices WHERE {predicate};'"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "1\n", "{low}, {high}: {predicate}");
        }
        let joined = shell
            .exec("sqlite3 /db 'SELECT count(*) FROM invoices a JOIN invoices b ON a.id=b.id;'")
            .unwrap();
        assert_eq!(joined.exit_code, 0, "{joined:?}");
        assert_eq!(joined.stdout, "2\n", "{low}, {high}");
    }
}
