use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn scalar_comparison_delete_preserves_persisted_invoices() {
    let fixture = include_bytes!("../fixtures/sqlite-scalar-comparison.db");
    for (predicate, expected) in [
        ("id <> (SELECT max(id) FROM invoices)", "2|keep\n"),
        ("id <> (SELECT 2)", "2|keep\n"),
        ("id = (SELECT 2)", "1|old\n"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/db",
            fixture,
            &Default::default(),
        ))
        .unwrap();
        let delete = format!("DELETE FROM invoices WHERE {predicate};");
        let result = shell.exec(&format!("sqlite3 /db '{delete}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{predicate}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, "");

        let stored = shell
            .exec("sqlite3 /db 'SELECT id,item FROM invoices ORDER BY id;'")
            .unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stderr, "");
        assert_eq!(stored.stdout, expected, "{predicate}");
    }
}

#[test]
fn scalar_comparisons_select_and_update_matching_rows() {
    for (predicate, expected) in [
        ("id <> (SELECT max(id) FROM invoices)", "1\n"),
        ("id = (SELECT 2)", "2\n"),
        ("id != (SELECT 2)", "1\n"),
        ("id < (SELECT 2)", "1\n"),
        ("id <= (SELECT 2)", "1\n2\n"),
        ("id > (SELECT 1)", "2\n"),
        ("id >= (SELECT 2)", "2\n"),
        ("(SELECT 2) = id", "2\n"),
        ("((id)) = ((select 2))", "2\n"),
        ("id = (SELECT coalesce(NULL,2))", "2\n"),
        ("id = (SELECT id FROM invoices ORDER BY id DESC)", "2\n"),
        ("id <> (SELECT NULL)", ""),
        ("id = (SELECT id FROM invoices WHERE id=99)", ""),
        ("id <> (SELECT id FROM invoices WHERE id=99)", ""),
        ("id = (SELECT invoices.id)", "1\n2\n"),
        ("(id,2) = ((SELECT 2),2)", "2\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 /db",
                ExecOptions {
                    stdin: Some(format!(
                        "CREATE TABLE invoices(id INTEGER PRIMARY KEY,marked INT); \
                 INSERT INTO invoices VALUES(1,0),(2,0); \
                 SELECT id FROM invoices WHERE {predicate} ORDER BY id; \
                 UPDATE invoices SET marked=1 WHERE {predicate}; \
                 SELECT id FROM invoices WHERE marked=1 ORDER BY id;"
                    )),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{predicate}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected.repeat(2), "{predicate}");
    }
}
