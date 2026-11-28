use safe_bash_rust::{SafeBashFs, Shell};

// Native SQLite captured after uncommitted dirty pages spilled. The journal
// restores three committed paid invoices; the main file alone says none are paid.
const DATABASE: &[u8] = include_bytes!("fixtures/sqlite-hot-invoices.db");
const JOURNAL: &[u8] = include_bytes!("fixtures/sqlite-hot-invoices.db-journal");

#[test]
fn hot_journal_blocks_reads_writes_and_copy_operations() {
    for command in [
        "sqlite3 invoices.db 'SELECT count(*),sum(paid) FROM invoices; PRAGMA integrity_check;'",
        "sqlite3 -readonly invoices.db 'SELECT paid FROM invoices;'",
        "sqlite3 invoices.db 'UPDATE invoices SET paid=1;'",
        "sqlite3 invoices.db '.dump'",
        "ln -s invoices.db alias.db; sqlite3 alias.db 'SELECT paid FROM invoices;'",
        "sqlite3 target.db '.restore invoices.db'",
        "sqlite3 target.db '.backup invoices.db'",
        "sql2csv --db sqlite:///invoices.db --query 'SELECT paid FROM invoices'",
        "printf 'paid\n1\n' | csvsql --db sqlite:///invoices.db --insert --no-create --tables invoices",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        fs.write_file("/invoices.db", DATABASE).unwrap();
        fs.write_file("/invoices.db-journal", JOURNAL).unwrap();
        let setup = shell
            .exec("sqlite3 target.db 'CREATE TABLE keep(n); INSERT INTO keep VALUES(7);'")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let target = fs.read_file("/target.db").unwrap();
        let result = shell.exec(command).unwrap();
        assert_ne!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, "", "{command}");
        assert!(
            result.stderr.contains("rollback journal"),
            "{command}: {result:?}"
        );
        assert_eq!(fs.read_file("/invoices.db").unwrap(), DATABASE, "{command}");
        assert_eq!(
            fs.read_file("/invoices.db-journal").unwrap(),
            JOURNAL,
            "{command}"
        );
        assert_eq!(fs.read_file("/target.db").unwrap(), target, "{command}");
    }
}

#[test]
fn empty_and_invalidated_journals_allow_normal_use() {
    let mut invalidated = JOURNAL.to_vec();
    invalidated[..28].fill(0);
    for journal in [vec![], invalidated] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 invoices.db 'CREATE TABLE invoices(paid); INSERT INTO invoices VALUES(1),(1),(1);'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        fs.write_file("/invoices.db-journal", &journal).unwrap();
        let result = shell
            .exec("sqlite3 invoices.db 'SELECT count(*),sum(paid) FROM invoices;'")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "3|3\n");
    }
}

#[test]
fn unreadable_or_incomplete_journal_fails_closed() {
    for command in [
        "mkdir invoices.db-journal",
        "printf x > invoices.db-journal",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        fs.write_file("/invoices.db", DATABASE).unwrap();
        assert_eq!(shell.exec(command).unwrap().exit_code, 0);
        let result = shell
            .exec("sqlite3 invoices.db 'SELECT paid FROM invoices;'")
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("rollback journal"), "{result:?}");
        assert_eq!(fs.read_file("/invoices.db").unwrap(), DATABASE);
    }
}
